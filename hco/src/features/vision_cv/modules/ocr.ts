/**
 * Módulo 7 — Lector de códigos de barras, lotes y textos (OCR). NUEVO e independiente de
 * "Toma de Lotes" (para comparar ambos): guarda tiempos y confianza en cada lectura.
 *
 * Pipeline (asíncrono: la cámara no se traba mientras Tesseract trabaja):
 *   frame estable → recorte ROI → ZXing (@zxing/browser) sobre la imagen original
 *   → OpenCV: gris + x2 + CLAHE + umbral adaptativo → ZXing otra vez si falló + Tesseract.js
 *   → interpretación GS1 (01 GTIN, 10 lote, 17 vencimiento, 21 serie) y texto (LOTE/VENC/FAB).
 * Modo auto: confirma cuando la MISMA lectura se repite `confirmar_lecturas` veces; no repite
 * la misma lectura antes de `cooldown_lectura_s`. Modo manual: botón "Leer ahora".
 */
import type { BrowserMultiFormatReader } from '@zxing/browser';
import type { Worker as TesseractWorker } from 'tesseract.js';
import type { ModuleConfigs } from '../config/schema';
import type { Annotation, EventCandidate, NormBox, VisionModuleDef } from '../core/types';
import { cloneCanvas } from '../engine/sampler';
import { shortHash } from '../geometry/geometry';
import { enhanceForOcr, loadOpenCV, type CV } from '../inference/opencv';
import { interpret, type ParsedLabel } from './ocrParse';
import { round } from './shared';

type Cfg = ModuleConfigs['ocr'];

interface ReadResult {
  codes: { text: string; format: string }[];
  text: string;
  ocrConfidence: number;
  parsed: ParsedLabel;
  msZxing: number;
  msOcr: number;
  msTotal: number;
  enhanced: boolean;
  source: HTMLCanvasElement;
  manual: boolean;
}

/** Luminancia 24×24 para medir si la imagen está quieta (sin OpenCV, muy barato). */
function thumbLuma(src: HTMLCanvasElement, c: HTMLCanvasElement): Float32Array {
  c.width = 24;
  c.height = 24;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, 24, 24);
  const d = ctx.getImageData(0, 0, 24, 24).data;
  const out = new Float32Array(576);
  for (let i = 0; i < 576; i += 1) out[i] = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) / 255;
  return out;
}

function cropTo(src: HTMLCanvasElement, roi: NormBox | null): HTMLCanvasElement {
  if (!roi) return cloneCanvas(src);
  const x = roi[0] * src.width;
  const y = roi[1] * src.height;
  const w = Math.max(16, (roi[2] - roi[0]) * src.width);
  const h = Math.max(16, (roi[3] - roi[1]) * src.height);
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(h);
  c.getContext('2d')?.drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
  return c;
}

export const ocrModule: VisionModuleDef<Cfg> = {
  id: 'ocr',
  title: 'Códigos, lotes y textos (OCR)',
  short: 'OCR',
  description: 'Barras/QR/DataMatrix + OCR de lote y vencimiento con mejora de imagen.',
  requirements: { opencv: true, ocr: true },
  geometry: ['roi'],
  async create({ config, camera }) {
    const warnings: string[] = [];
    const [{ BrowserMultiFormatReader: Reader }, zxlib] = await Promise.all([import('@zxing/browser'), import('@zxing/library')]);
    const hints = new Map();
    hints.set(zxlib.DecodeHintType.TRY_HARDER, true);
    const reader: BrowserMultiFormatReader = new Reader(hints);
    let cv: CV | null = null;
    if (config.mejorar_imagen) {
      try {
        cv = await loadOpenCV();
      } catch (err) {
        warnings.push(`OpenCV no disponible (${(err as Error).message}): OCR sin mejora de imagen.`);
      }
    }
    let tess: TesseractWorker | null = null;
    let tessLoading: Promise<TesseractWorker | null> | null = null;
    const getTess = () =>
      (tessLoading ??= (async () => {
        try {
          const T = await import('tesseract.js');
          const w = await T.createWorker(config.idioma.split('+'), 1);
          await w.setParameters({
            tessedit_pageseg_mode: T.PSM.SPARSE_TEXT,
            preserve_interword_spaces: '1',
          });
          tess = w;
          return w;
        } catch (err) {
          warnings.push(`OCR no disponible (${(err as Error).message}). Con internet se descarga el idioma la primera vez.`);
          tessLoading = null;
          return null;
        }
      })());
    void getTess();

    const roi = camera.geometria.roi ?? null;
    const thumbCanvas = document.createElement('canvas');
    let prevLuma: Float32Array | null = null;
    let motion = 1;
    let lastJob = 0;
    let running = false;
    let manualRequested = false;
    let ready: ReadResult | null = null;
    let last: ReadResult | null = null;
    let reads = 0;
    let disposed = false;

    const decode = (c: HTMLCanvasElement): { text: string; format: string } | null => {
      try {
        const r = reader.decodeFromCanvas(c);
        return { text: r.getText(), format: zxlib.BarcodeFormat[r.getBarcodeFormat()] ?? String(r.getBarcodeFormat()) };
      } catch {
        return null; // NotFoundException: no hay código en la imagen
      }
    };

    const runJob = async (frame: HTMLCanvasElement, manual: boolean) => {
      running = true;
      const t0 = performance.now();
      try {
        const source = cloneCanvas(frame);
        const crop = cropTo(source, roi);
        const codes: { text: string; format: string }[] = [];
        const tz = performance.now();
        const raw = decode(crop);
        if (raw) codes.push(raw);
        let enhanced: HTMLCanvasElement | null = null;
        if (cv) {
          try {
            enhanced = enhanceForOcr(cv, crop, null);
          } catch (err) {
            console.warn('[ocr] mejora de imagen falló', err);
          }
        }
        if (!codes.length && enhanced) {
          const e = decode(enhanced);
          if (e) codes.push(e);
        }
        const msZxing = performance.now() - tz;
        let text = '';
        let conf = 0;
        let msOcr = 0;
        const worker = tess ?? (await getTess());
        if (worker && !disposed) {
          const to = performance.now();
          const r = await worker.recognize(enhanced ?? crop);
          text = r.data.text ?? '';
          conf = (r.data.confidence ?? 0) / 100;
          msOcr = performance.now() - to;
        }
        if (disposed) return;
        ready = {
          codes,
          text: text.trim(),
          ocrConfidence: conf,
          parsed: interpret(codes, text),
          msZxing,
          msOcr,
          msTotal: performance.now() - t0,
          enhanced: !!enhanced,
          source,
          manual,
        };
      } catch (err) {
        console.warn('[ocr] lectura falló', err);
      } finally {
        running = false;
      }
    };

    return {
      warnings,
      request: () => ({}),
      process({ canvas, now }) {
        const annotations: Annotation[] = [];
        if (roi) annotations.push({ kind: 'box', box: roi, tone: 'info', label: 'zona de lectura' });
        const luma = thumbLuma(canvas, thumbCanvas);
        if (prevLuma) {
          let s = 0;
          for (let i = 0; i < luma.length; i += 1) s += Math.abs(luma[i] - prevLuma[i]);
          motion = s / luma.length;
        }
        prevLuma = luma;
        const stable = motion <= config.estabilidad_max;
        const autoDue = config.modo === 'auto' && stable && now - lastJob >= config.intervalo_ms;
        if (!running && (manualRequested || autoDue)) {
          lastJob = now;
          const manual = manualRequested;
          manualRequested = false;
          void runJob(canvas, manual);
        }

        const candidates: EventCandidate[] = [];
        if (ready) {
          const r = ready;
          ready = null;
          last = r;
          const p = r.parsed;
          const useful = r.codes.length || p.lote || p.vencimiento;
          if (useful) {
            reads += 1;
            const key = shortHash(JSON.stringify([r.codes.map((c) => c.text), p.lote, p.vencimiento]));
            const resumen = [
              r.codes.length ? `${r.codes[0].format}: ${r.codes[0].text.slice(0, 40)}` : null,
              p.lote ? `Lote ${p.lote}` : null,
              p.vencimiento ? `Venc. ${p.vencimiento}` : null,
            ]
              .filter(Boolean)
              .join(' · ');
            candidates.push({
              eventType: 'lectura_etiqueta',
              subject: key,
              severity: 'info',
              confidence: round(r.codes.length ? Math.max(0.9, r.ocrConfidence) : r.ocrConfidence, 3),
              message: resumen || 'Lectura de etiqueta',
              metadata: {
                motor: 'vision_cv',
                codigos: r.codes,
                gtin: p.gtin,
                lote: p.lote,
                vencimiento: p.vencimiento,
                fabricacion: p.fabricacion,
                serie: p.serie,
                fuente: p.fuente,
                texto_ocr: r.text.slice(0, 1000),
                confianza_ocr: round(r.ocrConfidence, 3),
                ms_zxing: Math.round(r.msZxing),
                ms_ocr: Math.round(r.msOcr),
                ms_total: Math.round(r.msTotal),
                imagen_mejorada: r.enhanced,
                manual: r.manual,
                idioma: config.idioma,
              },
              evidence: 'frame',
              evidenceSource: r.source,
              highlight: roi ? [{ kind: 'box', box: roi, tone: 'ok', thick: true, label: resumen.slice(0, 60) }] : [],
              confirm: r.manual
                ? undefined
                : { minMs: 0, minFrames: config.confirmar_lecturas, graceMs: config.intervalo_ms * 3 + 4000 },
              cooldown: r.manual ? undefined : { subjectMs: config.cooldown_lectura_s * 1000 },
            });
          }
        }
        const lp = last?.parsed;
        annotations.push({
          kind: 'text',
          at: [0.02, 0.06],
          text: running
            ? 'Leyendo…'
            : !stable
              ? 'Mantén la etiqueta quieta'
              : lp && (lp.lote || last?.codes.length)
                ? `${last!.codes[0]?.text.slice(0, 24) ?? ''} ${lp.lote ? `L:${lp.lote}` : ''} ${lp.vencimiento ? `V:${lp.vencimiento}` : ''}`
                : config.modo === 'manual'
                  ? 'Pulsa "Leer ahora"'
                  : 'Buscando código / lote…',
          tone: running ? 'info' : stable ? 'ok' : 'warn',
        });
        return {
          annotations,
          candidates,
          summary: {
            estado: running ? 'leyendo' : stable ? 'estable' : 'en movimiento',
            movimiento: round(motion, 3),
            lecturas: reads,
            ultima: last
              ? {
                  codigos: last.codes,
                  lote: last.parsed.lote,
                  vencimiento: last.parsed.vencimiento,
                  gtin: last.parsed.gtin,
                  texto: last.text.slice(0, 200),
                  ms_zxing: Math.round(last.msZxing),
                  ms_ocr: Math.round(last.msOcr),
                  confianza_ocr: round(last.ocrConfidence, 2),
                }
              : null,
          },
        };
      },
      command(name) {
        if (name === 'leer_ahora') manualRequested = true;
      },
      dispose() {
        disposed = true;
        void (tess as TesseractWorker | null)?.terminate();
        tess = null;
      },
    };
  },
};
