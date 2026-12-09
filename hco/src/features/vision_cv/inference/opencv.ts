/**
 * OpenCV.js (@techstark/opencv-js) cargado a demanda: son ~13 MB, solo lo descargan los módulos
 * que lo usan (montacargas → perspectiva, pasillos → diferencia con referencia, OCR → mejora).
 * Toda Mat creada aquí se libera con .delete() (OpenCV.js no tiene recolector de basura).
 */
import type { Homography } from '../geometry/geometry';
import type { NormBox, NormPoint, Polygon } from '../core/types';

// Tipado mínimo de lo que se usa (las definiciones del paquete son enormes y no siempre exactas)
/* eslint-disable @typescript-eslint/no-explicit-any */
export type CV = any;

let loading: Promise<CV> | null = null;

export function loadOpenCV(): Promise<CV> {
  loading ??= (async () => {
    const mod: any = (await import('@techstark/opencv-js')).default;
    let cv: any = mod;
    if (cv instanceof Promise) cv = await cv;
    else if (!cv?.Mat) {
      await new Promise<void>((resolve) => {
        cv.onRuntimeInitialized = () => resolve();
      });
    }
    // El módulo de Emscripten puede ser "thenable": se quita para que await no lo re-resuelva
    if (cv && typeof cv.then === 'function') delete cv.then;
    if (!cv?.Mat) throw new Error('OpenCV no se inicializó');
    return cv;
  })().catch((err) => {
    loading = null;
    throw err;
  });
  return loading;
}

/** Homografía con cv.getPerspectiveTransform (misma convención que geometry.homographyFrom4). */
export function cvHomography(cv: CV, src: NormPoint[], dst: NormPoint[]): Homography | null {
  const a = cv.matFromArray(4, 1, cv.CV_32FC2, src.flat());
  const b = cv.matFromArray(4, 1, cv.CV_32FC2, dst.flat());
  let m: any = null;
  try {
    m = cv.getPerspectiveTransform(a, b);
    const out: number[] = [];
    for (let i = 0; i < 9; i += 1) out.push(m.data64F[i]);
    return out.every(Number.isFinite) ? out : null;
  } catch {
    return null;
  } finally {
    a.delete();
    b.delete();
    m?.delete();
  }
}

/** Gris + ecualización + desenfoque, a tamaño reducido (para comparar con la referencia). */
export function grayNormalized(cv: CV, canvas: HTMLCanvasElement, width = 320): any {
  const src = cv.imread(canvas);
  const k = width / src.cols;
  const small = new cv.Mat();
  cv.resize(src, small, new cv.Size(width, Math.round(src.rows * k)), 0, 0, cv.INTER_AREA);
  const gray = new cv.Mat();
  cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
  cv.equalizeHist(gray, gray);
  cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
  src.delete();
  small.delete();
  return gray;
}

/** Máscara 8U de un polígono normalizado, del tamaño de `ref`; resta cajas a excluir. */
export function polygonMask(cv: CV, ref: any, poly: Polygon, exclude: NormBox[] = []): any {
  const mask = cv.Mat.zeros(ref.rows, ref.cols, cv.CV_8UC1);
  const pts = cv.matFromArray(poly.length, 1, cv.CV_32SC2, poly.flatMap(([x, y]) => [Math.round(x * ref.cols), Math.round(y * ref.rows)]));
  const vec = new cv.MatVector();
  vec.push_back(pts);
  cv.fillPoly(mask, vec, new cv.Scalar(255));
  exclude.forEach((b) => {
    cv.rectangle(
      mask,
      new cv.Point(Math.round(b[0] * ref.cols), Math.round(b[1] * ref.rows)),
      new cv.Point(Math.round(b[2] * ref.cols), Math.round(b[3] * ref.rows)),
      new cv.Scalar(0),
      -1,
    );
  });
  pts.delete();
  vec.delete();
  return mask;
}

/**
 * Fracción de la zona que cambió respecto a la referencia (0–1).
 * absdiff → umbral → apertura morfológica (quita ruido) → píxeles cambiados / píxeles de zona.
 */
export function changedFraction(cv: CV, current: any, reference: any, mask: any, threshold = 35): number {
  const diff = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
  try {
    cv.absdiff(current, reference, diff);
    cv.threshold(diff, diff, threshold, 255, cv.THRESH_BINARY);
    cv.morphologyEx(diff, diff, cv.MORPH_OPEN, kernel);
    cv.bitwise_and(diff, mask, diff);
    const total = cv.countNonZero(mask);
    return total ? cv.countNonZero(diff) / total : 0;
  } finally {
    diff.delete();
    kernel.delete();
  }
}

/**
 * Mejora de una etiqueta para OCR: recorte → gris → x2 → CLAHE → umbral adaptativo.
 * Devuelve un canvas nuevo listo para Tesseract/ZXing.
 */
export function enhanceForOcr(cv: CV, source: HTMLCanvasElement, roi: NormBox | null): HTMLCanvasElement {
  const src = cv.imread(source);
  const out = document.createElement('canvas');
  let crop: any = null;
  const gray = new cv.Mat();
  const big = new cv.Mat();
  let clahe: any = null;
  try {
    if (roi) {
      const x = Math.max(0, Math.round(roi[0] * src.cols));
      const y = Math.max(0, Math.round(roi[1] * src.rows));
      const w = Math.max(8, Math.min(src.cols - x, Math.round((roi[2] - roi[0]) * src.cols)));
      const h = Math.max(8, Math.min(src.rows - y, Math.round((roi[3] - roi[1]) * src.rows)));
      crop = src.roi(new cv.Rect(x, y, w, h));
    }
    cv.cvtColor(crop ?? src, gray, cv.COLOR_RGBA2GRAY);
    const k = Math.min(2, 1600 / Math.max(gray.cols, gray.rows));
    cv.resize(gray, big, new cv.Size(Math.round(gray.cols * k), Math.round(gray.rows * k)), 0, 0, cv.INTER_CUBIC);
    clahe = new cv.CLAHE(2.0, new cv.Size(8, 8));
    clahe.apply(big, big);
    cv.adaptiveThreshold(big, big, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 31, 10);
    cv.imshow(out, big);
    return out;
  } finally {
    src.delete();
    crop?.delete();
    gray.delete();
    big.delete();
    clahe?.delete();
  }
}

/** Diferencia media entre dos frames pequeños en gris (para saber si la imagen está quieta). */
export function frameMotion(cv: CV, a: any, b: any): number {
  const d = new cv.Mat();
  try {
    cv.absdiff(a, b, d);
    return cv.mean(d)[0] / 255;
  } finally {
    d.delete();
  }
}
