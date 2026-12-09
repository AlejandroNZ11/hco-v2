/**
 * Evidencia: copia del frame analizado + anotaciones + franja inferior con cámara, ubicación,
 * evento y hora; o un recorte del sujeto. Se comprime (WebP o JPEG) a Blob para guardarlo en
 * Dexie sin inflar la base (≈ 80–200 KB por foto a 1280 px).
 */
import type { Annotation, EventCandidate, CameraConfig } from '../core/types';
import { cropCanvas, drawAnnotations } from './draw';

export interface EvidenceOptions {
  maxSide: number;
  format: 'image/webp' | 'image/jpeg';
  quality: number;
}

export interface EvidenceResult {
  blob: Blob;
  mime: string;
  width: number;
  height: number;
}

const SEVERITY_TEXT: Record<string, string> = {
  info: 'INFO',
  low: 'BAJA',
  medium: 'MEDIA',
  high: 'ALTA',
  critical: 'CRÍTICA',
};

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), type, quality);
    } catch {
      resolve(null);
    }
  });
}

/** Comprime con el formato pedido; si el navegador no lo soporta (Safari + WebP) usa JPEG. */
export async function compressCanvas(canvas: HTMLCanvasElement, format: string, quality: number): Promise<Blob> {
  let blob = await toBlob(canvas, format, quality);
  if (!blob || blob.type !== format) blob = await toBlob(canvas, 'image/jpeg', quality);
  if (!blob) {
    // Último recurso: dataURL → Blob
    const data = canvas.toDataURL('image/jpeg', quality);
    const bin = atob(data.split(',')[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    blob = new Blob([bytes], { type: 'image/jpeg' });
  }
  return blob;
}

export async function buildEvidence(
  frame: HTMLCanvasElement,
  liveAnnotations: Annotation[],
  cand: EventCandidate,
  camera: CameraConfig,
  wallClock: number,
  opts: EvidenceOptions,
): Promise<EvidenceResult | null> {
  const mode = cand.evidence ?? 'frame';
  if (mode === 'none') return null;
  const source = cand.evidenceSource ?? frame;

  let canvas: HTMLCanvasElement;
  if (mode === 'crop' && cand.cropBox) {
    canvas = cropCanvas(source, cand.cropBox, 0.2, Math.min(640, opts.maxSide));
  } else {
    const k = Math.min(1, opts.maxSide / Math.max(source.width, source.height));
    canvas = document.createElement('canvas');
    canvas.width = Math.round(source.width * k);
    canvas.height = Math.round(source.height * k);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    // Anotaciones del frame (en gris tenue) + las del evento resaltadas
    const base = cand.evidenceSource ? [] : liveAnnotations;
    drawAnnotations(ctx, canvas.width, canvas.height, [...base, ...(cand.highlight ?? [])]);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const W = canvas.width;
  const H = canvas.height;
  const font = Math.max(11, Math.round(Math.max(W, H) / 75));
  const lines = [
    `${camera.nombre || camera.id} · ${camera.location_label || '-'} · ${new Date(wallClock).toLocaleString('es-PE')}`,
    `${SEVERITY_TEXT[cand.severity] ?? ''} · ${cand.message}`.slice(0, 140),
  ];
  const band = (font + 6) * lines.length + 8;
  ctx.fillStyle = 'rgba(0,0,0,0.72)';
  ctx.fillRect(0, H - band, W, band);
  ctx.fillStyle = '#fff';
  ctx.font = `600 ${font}px system-ui, sans-serif`;
  lines.forEach((t, i) => ctx.fillText(t, 8, H - band + (font + 6) * (i + 1)));

  const blob = await compressCanvas(canvas, opts.format, opts.quality);
  return { blob, mime: blob.type || 'image/jpeg', width: W, height: H };
}

export const extFromMime = (mime: string | null) => (mime === 'image/webp' ? 'webp' : mime === 'image/png' ? 'png' : 'jpg');

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('No se pudo leer la imagen'));
    r.readAsDataURL(blob);
  });
}
