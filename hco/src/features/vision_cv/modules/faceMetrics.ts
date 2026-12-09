/**
 * Métricas de rostro a partir de FaceLandmarker (478 puntos + blendshapes):
 *  - ojos: eyeBlinkLeft/Right (0 abierto … 1 cerrado);
 *  - boca: jawOpen;
 *  - orientación de cabeza como ÍNDICES robustos (independientes de cómo esté montada la cámara
 *    gracias a la calibración de línea base):
 *      giro (yaw)      = desplazamiento horizontal de la nariz respecto al centro de los ojos / distancia entre ojos;
 *      cabeceo (pitch) = (nariz − ojos) / (mentón − ojos) en vertical; al bajar la cabeza aumenta.
 */
import type { FaceResult, Landmark } from '../core/types';

const NOSE = 1;
const EYE_R = 33;
const EYE_L = 263;
const CHIN = 152;

export interface FaceMetrics {
  eyesClosed: number; // promedio de parpadeo 0–1
  jawOpen: number;
  yaw: number;
  pitch: number;
}

const P = (l: Landmark, W: number, H: number) => [l.x * W, l.y * H] as const;

export function faceMetrics(f: FaceResult, W: number, H: number): FaceMetrics | null {
  const lm = f.landmarks;
  if (lm.length < 300) return null;
  const n = P(lm[NOSE], W, H);
  const r = P(lm[EYE_R], W, H);
  const l = P(lm[EYE_L], W, H);
  const c = P(lm[CHIN], W, H);
  const eyeMid = [(r[0] + l[0]) / 2, (r[1] + l[1]) / 2];
  const eyeDist = Math.hypot(l[0] - r[0], l[1] - r[1]);
  const eyeToChin = c[1] - eyeMid[1];
  if (eyeDist < 4 || eyeToChin < 4) return null;
  const b = f.blendshapes;
  return {
    eyesClosed: ((b.eyeBlinkLeft ?? 0) + (b.eyeBlinkRight ?? 0)) / 2,
    jawOpen: b.jawOpen ?? 0,
    yaw: (n[0] - eyeMid[0]) / eyeDist,
    pitch: (n[1] - eyeMid[1]) / eyeToChin,
  };
}

/** Línea base (mediana) de la postura neutra del operador. */
export class FaceBaseline {
  private samples: { yaw: number; pitch: number }[] = [];
  private value: { yaw: number; pitch: number } | null = null;
  constructor(private needed = 25) {}

  get ready() {
    return !!this.value;
  }

  get progress() {
    return this.value ? 1 : this.samples.length / this.needed;
  }

  get current() {
    return this.value;
  }

  /** Solo se aprende con ojos abiertos y boca cerrada (postura atenta). */
  feed(m: FaceMetrics) {
    if (this.value || m.eyesClosed > 0.4 || m.jawOpen > 0.3) return;
    this.samples.push({ yaw: m.yaw, pitch: m.pitch });
    if (this.samples.length >= this.needed) {
      const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
      this.value = { yaw: med(this.samples.map((s) => s.yaw)), pitch: med(this.samples.map((s) => s.pitch)) };
    }
  }

  reset() {
    this.samples = [];
    this.value = null;
  }
}
