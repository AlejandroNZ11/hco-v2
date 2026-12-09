/**
 * Muestreo controlado de frames. Decide cada cuánto se analiza un cuadro según:
 *  - FPS objetivo de la configuración;
 *  - cuánto tarda realmente la inferencia (si el equipo no da abasto, baja el ritmo en vez de
 *    encolar trabajo y saturar CPU/GPU);
 *  - si el equipo está enchufado cargando (calor de carga + cómputo → se limita);
 *  - presión de CPU reportada por el navegador y batería baja.
 * Además escala el frame en un <canvas> al tamaño de análisis antes de inferir.
 */
import type { DeviceCondition } from './camera';

export interface SamplerConfig {
  fps_objetivo: number;
  fps_min: number;
  fps_cargando: number;
  reducir_al_cargar: boolean;
}

export class FrameSampler {
  private cfg: SamplerConfig;
  private cond: DeviceCondition = { charging: null, battery: null, pressure: null };
  private emaMs = 0;
  private last = -Infinity;
  private reasonText: string | null = null;
  private fps: number;

  constructor(cfg: SamplerConfig) {
    this.cfg = cfg;
    this.fps = cfg.fps_objetivo;
  }

  configure(cfg: SamplerConfig) {
    this.cfg = cfg;
    this.recompute();
  }

  setCondition(c: DeviceCondition) {
    this.cond = c;
    this.recompute();
  }

  /** Informa cuánto tardó el análisis del último frame (ms). */
  report(ms: number) {
    this.emaMs = this.emaMs ? this.emaMs * 0.8 + ms * 0.2 : ms;
    this.recompute();
  }

  private recompute() {
    const { fps_objetivo, fps_min, fps_cargando, reducir_al_cargar } = this.cfg;
    let fps = fps_objetivo;
    let reason: string | null = null;
    if (reducir_al_cargar && this.cond.charging && fps > fps_cargando) {
      fps = fps_cargando;
      reason = 'cargando: ritmo reducido para no calentar el equipo';
    }
    if (this.cond.pressure === 'serious' && fps > fps_objetivo / 2) {
      fps = fps_objetivo / 2;
      reason = 'CPU exigida: ritmo reducido';
    } else if (this.cond.pressure === 'critical') {
      fps = fps_min;
      reason = 'CPU al límite: ritmo mínimo';
    }
    if (this.cond.charging === false && this.cond.battery !== null && this.cond.battery <= 15 && fps > fps_min * 2) {
      fps = Math.max(fps_min, fps / 2);
      reason = 'batería baja: ritmo reducido';
    }
    // Presupuesto: no pedir más frames de los que el equipo procesa (con 25 % de holgura)
    if (this.emaMs > 0) {
      const sostenible = 1000 / (this.emaMs * 1.25);
      if (sostenible < fps) {
        fps = sostenible;
        reason = reason ?? `equipo lento (${Math.round(this.emaMs)} ms/frame)`;
      }
    }
    this.fps = Math.max(fps_min, Math.min(fps_objetivo, fps));
    this.reasonText = reason;
  }

  /** ¿Toca analizar un frame ahora? */
  due(now: number): boolean {
    if (document.visibilityState !== 'visible') return false;
    return now - this.last >= 1000 / this.fps;
  }

  mark(now: number) {
    this.last = now;
  }

  get effectiveFps() {
    return Math.round(this.fps * 10) / 10;
  }

  get avgMs() {
    return Math.round(this.emaMs);
  }

  get reason() {
    return this.reasonText;
  }
}

/** Copia el frame del video a un canvas, escalado para que su lado mayor sea `maxSide`. */
export function captureFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement, maxSide: number): boolean {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) return false;
  const k = Math.min(1, maxSide / Math.max(vw, vh));
  const w = Math.round(vw * k);
  const h = Math.round(vh * k);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(video, 0, 0, w, h);
  return true;
}

export function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d')?.drawImage(src, 0, 0);
  return c;
}
