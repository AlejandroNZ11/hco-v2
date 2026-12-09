/**
 * Motores de inferencia intercambiables con el MISMO contrato (InferenceOutput):
 *  - LocalBackend: onnxruntime-web (worker) + MediaPipe, todo en el dispositivo.
 *  - RemoteBackend: envía el frame JPEG a un backend Python/FastAPI y recibe el mismo JSON.
 * Los módulos no saben cuál se usa: cambiar a servidor no toca reglas, UI ni datos.
 */
import type {
  Detection,
  InferenceBackend,
  InferenceCapabilities,
  InferenceOutput,
  InferenceRequest,
} from '../core/types';
import { supabase } from '../core/legacy';
import { loadCatalog, type ModelCatalog } from './catalog';
import { MediaPipeHub } from './mediapipe';
import { OnnxDetectorClient } from './onnxDetector';

export class LocalBackend implements InferenceBackend {
  readonly kind = 'local' as const;
  private catalog: ModelCatalog | null = null;
  private onnx = new OnnxDetectorClient();
  private mp: MediaPipeHub | null = null;
  private warnings: string[] = [];

  async prepare(req: InferenceRequest): Promise<InferenceCapabilities> {
    this.catalog ??= await loadCatalog();
    this.mp ??= new MediaPipeHub(this.catalog);
    const caps: InferenceCapabilities = { detectors: {}, pose: false, face: false, hands: false, warnings: [], threads: 1 };
    if (req.detectors?.length) {
      const entries = Object.fromEntries(req.detectors.map((k) => [k, this.catalog!.detectores[k]]));
      const errs = await this.onnx.load(entries);
      Object.entries(errs).forEach(([k, e]) => {
        if (e && k === 'general') this.warnings.push(`Modelo general no disponible: ${e}`);
      });
      req.detectors.forEach((k) => {
        caps.detectors[k] = this.onnx.info(k);
      });
      caps.threads = this.onnx.threads;
    }
    const tasks: ('pose' | 'face' | 'hands')[] = [];
    if (req.pose) tasks.push('pose');
    if (req.face) tasks.push('face');
    if (req.hands) tasks.push('hands');
    const ok = await Promise.all(tasks.map((t) => this.mp!.ensure(t)));
    tasks.forEach((t, i) => {
      caps[t] = ok[i];
      if (!ok[i]) this.warnings.push(`MediaPipe ${t} no disponible: ${this.mp!.errors[t] ?? 'error desconocido'}`);
    });
    caps.pose ||= this.mp.has('pose');
    caps.face ||= this.mp.has('face');
    caps.hands ||= this.mp.has('hands');
    caps.warnings = [...new Set(this.warnings)];
    return caps;
  }

  async infer(frame: HTMLCanvasElement, now: number, req: InferenceRequest): Promise<InferenceOutput> {
    const t0 = performance.now();
    const detections: Record<string, Detection[]> = {};
    for (const k of req.detectors ?? []) {
      detections[k] = (await this.onnx.detect(k, frame, req.minScore ?? 0.35)).dets;
    }
    const out: InferenceOutput = { detections, ms: 0 };
    if (req.pose) out.poses = this.mp?.detectPose(frame, now) ?? [];
    if (req.face) out.faces = this.mp?.detectFaces(frame, now) ?? [];
    if (req.hands) out.hands = this.mp?.detectHands(frame, now) ?? [];
    out.ms = Math.round(performance.now() - t0);
    return out;
  }

  dispose() {
    this.onnx.dispose();
    this.mp?.dispose();
    this.mp = null;
  }
}

/**
 * Cliente del backend Python/FastAPI (futuro). Contrato:
 *   POST {VITE_VISION_API_URL}/v1/capabilities   body: InferenceRequest   → InferenceCapabilities
 *   POST {VITE_VISION_API_URL}/v1/infer          multipart: frame (image/jpeg), request (JSON)
 *                                                → InferenceOutput (mismas claves que el local)
 * Autenticación: Authorization: Bearer <token de Supabase> (el backend valida el JWT).
 * Si el servidor no responde, el motor cae automáticamente al LocalBackend (ver FallbackBackend).
 */
export class RemoteBackend implements InferenceBackend {
  readonly kind = 'remote' as const;
  private readonly base: string;
  private readonly timeoutMs: number;
  private encodeCanvas: HTMLCanvasElement | null = null;

  constructor(base: string, timeoutMs = 4000) {
    this.base = base.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  private async headers(): Promise<Record<string, string>> {
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token ? { Authorization: `Bearer ${data.session.access_token}` } : {};
  }

  private async post(path: string, body: BodyInit, json = false) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.base}${path}`, {
        method: 'POST',
        body,
        signal: ctrl.signal,
        headers: { ...(await this.headers()), ...(json ? { 'Content-Type': 'application/json' } : {}) },
      });
      if (!res.ok) throw new Error(`Servidor de visión: HTTP ${res.status}`);
      return res.json();
    } finally {
      clearTimeout(t);
    }
  }

  async prepare(req: InferenceRequest): Promise<InferenceCapabilities> {
    return (await this.post('/v1/capabilities', JSON.stringify(req), true)) as InferenceCapabilities;
  }

  async infer(frame: HTMLCanvasElement, _now: number, req: InferenceRequest): Promise<InferenceOutput> {
    // Se envía a 960 px como máximo (menos datos móviles; el servidor reescala igual)
    const k = Math.min(1, 960 / Math.max(frame.width, frame.height));
    let src = frame;
    if (k < 1) {
      this.encodeCanvas ??= document.createElement('canvas');
      this.encodeCanvas.width = Math.round(frame.width * k);
      this.encodeCanvas.height = Math.round(frame.height * k);
      this.encodeCanvas.getContext('2d')?.drawImage(frame, 0, 0, this.encodeCanvas.width, this.encodeCanvas.height);
      src = this.encodeCanvas;
    }
    const blob = await new Promise<Blob | null>((r) => src.toBlob(r, 'image/jpeg', 0.8));
    if (!blob) throw new Error('No se pudo codificar el frame');
    const form = new FormData();
    form.append('frame', blob, 'frame.jpg');
    form.append('request', JSON.stringify(req));
    return (await this.post('/v1/infer', form)) as InferenceOutput;
  }

  dispose() {
    this.encodeCanvas = null;
  }
}

/** Usa el remoto y, ante fallas repetidas, cae al local sin detener la operación. */
export class FallbackBackend implements InferenceBackend {
  private failures = 0;
  private useLocal = false;
  private retryAt = 0;
  private lastReq: InferenceRequest = {};

  constructor(private remote: RemoteBackend, private local: LocalBackend) {}

  get kind() {
    return this.useLocal ? ('local' as const) : ('remote' as const);
  }

  async prepare(req: InferenceRequest) {
    this.lastReq = req;
    try {
      const caps = await this.remote.prepare(req);
      this.useLocal = false;
      return caps;
    } catch (err) {
      this.useLocal = true;
      this.retryAt = Date.now() + 60_000;
      const caps = await this.local.prepare(req);
      caps.warnings.push(`Servidor de visión no disponible (${(err as Error).message}); se usa la IA del dispositivo.`);
      return caps;
    }
  }

  async infer(frame: HTMLCanvasElement, now: number, req: InferenceRequest) {
    if (this.useLocal && Date.now() > this.retryAt) {
      this.useLocal = false;
      this.failures = 0;
    }
    if (!this.useLocal) {
      try {
        const out = await this.remote.infer(frame, now, req);
        this.failures = 0;
        return out;
      } catch {
        this.failures += 1;
        if (this.failures >= 3) {
          this.useLocal = true;
          this.retryAt = Date.now() + 60_000;
          await this.local.prepare(this.lastReq);
        }
      }
    }
    return this.local.infer(frame, now, req);
  }

  dispose() {
    this.remote.dispose();
    this.local.dispose();
  }
}

export const REMOTE_URL = ((import.meta.env.VITE_VISION_API_URL as string | undefined) || '').trim();

export function createBackend(motor: 'local' | 'remoto'): InferenceBackend {
  const local = new LocalBackend();
  if (motor === 'remoto' && REMOTE_URL) return new FallbackBackend(new RemoteBackend(REMOTE_URL), local);
  return local;
}
