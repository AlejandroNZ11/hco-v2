/**
 * Cliente del Web Worker de detección (onnxruntime-web + YOLOX) del motor anterior.
 * El worker se reutiliza tal cual: carga varios modelos y detecta sobre un letterbox RGBA.
 */
import type { Detection } from '../core/types';
import { labelsOf, type DetectorEntry } from './catalog';

interface Pending {
  resolve: (v: WorkerReply) => void;
  reject: (e: Error) => void;
}

interface WorkerReply {
  tipo: string;
  id: number;
  disponibles?: Record<string, boolean>;
  errores?: Record<string, string>;
  hilos?: number;
  dets?: { box: [number, number, number, number]; score: number; clase: number }[];
  ms?: number;
  mensaje?: string;
}

export class OnnxDetectorClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private loaded = new Map<string, { labels: string[]; inputSize: number } | null>();
  private letterboxes = new Map<number, HTMLCanvasElement>();
  threads = 1;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('../../vision_ia/motor/detector.worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<WorkerReply>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.tipo === 'error') p.reject(new Error(e.data.mensaje || 'Error del detector'));
      else p.resolve(e.data);
    };
    w.onerror = (e) => {
      const err = new Error(`El detector se detuvo: ${e.message || 'error del worker'}`);
      this.pending.forEach((p) => p.reject(err));
      this.pending.clear();
      this.worker = null;
      this.loaded.clear();
    };
    this.worker = w;
    return w;
  }

  private send(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<WorkerReply> {
    const w = this.ensureWorker();
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      w.postMessage({ ...msg, id }, transfer);
    });
  }

  /** Carga (una vez) los modelos pedidos. Devuelve cuáles quedaron disponibles. */
  async load(entries: Record<string, DetectorEntry | undefined>): Promise<Record<string, string | null>> {
    const faltan = Object.keys(entries).filter((k) => !this.loaded.has(k));
    const errores: Record<string, string | null> = {};
    if (!faltan.length) return errores;
    const modelos: Record<string, { url: string; tamano: number } | null> = {};
    faltan.forEach((k) => {
      const e = entries[k];
      modelos[k] = e?.url ? { url: e.url, tamano: e.tamano || 416 } : null;
    });
    const r = await this.send({ tipo: 'cargar', modelos });
    this.threads = r.hilos || 1;
    faltan.forEach((k) => {
      const e = entries[k];
      const ok = !!r.disponibles?.[k];
      this.loaded.set(k, ok ? { labels: labelsOf(e), inputSize: e?.tamano || 416 } : null);
      errores[k] = ok ? null : r.errores?.[k] || (e?.url ? 'no se pudo cargar' : 'sin URL configurada');
    });
    return errores;
  }

  info(key: string) {
    return this.loaded.get(key) ?? null;
  }

  private letterbox(frame: HTMLCanvasElement, size: number) {
    let c = this.letterboxes.get(size);
    if (!c) {
      c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      this.letterboxes.set(size, c);
    }
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    const r = Math.min(size / frame.width, size / frame.height);
    ctx.fillStyle = 'rgb(114,114,114)';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(frame, 0, 0, Math.round(frame.width * r), Math.round(frame.height * r));
    return { pixels: ctx.getImageData(0, 0, size, size).data, scale: r };
  }

  async detect(key: string, frame: HTMLCanvasElement, minScore: number): Promise<{ dets: Detection[]; ms: number }> {
    const m = this.loaded.get(key);
    if (!m) return { dets: [], ms: 0 };
    const { pixels, scale } = this.letterbox(frame, m.inputSize);
    const r = await this.send(
      { tipo: 'detectar', modelo: key, pixeles: pixels, escala: scale, ancho: frame.width, alto: frame.height, umbral: minScore },
      [pixels.buffer],
    );
    const dets: Detection[] = (r.dets || []).map((d) => ({
      box: d.box,
      score: d.score,
      classId: d.clase,
      label: m.labels[d.clase] ?? String(d.clase),
      model: key,
    }));
    return { dets, ms: r.ms || 0 };
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.pending.forEach((p) => p.reject(new Error('detenido')));
    this.pending.clear();
    this.loaded.clear();
  }
}
