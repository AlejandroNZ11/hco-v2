/**
 * Geometría en TS: ángulos de articulaciones, cajas, polígonos y homografía (perspectiva).
 * La homografía tiene implementación propia (sistema 8×8) y, si OpenCV ya está cargado, se
 * prefiere cv.getPerspectiveTransform (ver inference/opencv.ts).
 */
import type { Landmark, NormBox, NormPoint, Polygon } from '../core/types';
import { pointInPolygon } from '../core/legacy';

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const deg = (rad: number) => (rad * 180) / Math.PI;

export const boxCenter = (b: NormBox): NormPoint => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
export const boxFeet = (b: NormBox): NormPoint => [(b[0] + b[2]) / 2, b[3]];
export const boxArea = (b: NormBox) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
export const boxDiag = (b: NormBox) => Math.hypot(b[2] - b[0], b[3] - b[1]);

export function expandBox(b: NormBox, fx: number, fy = fx): NormBox {
  const w = b[2] - b[0];
  const h = b[3] - b[1];
  return [clamp(b[0] - w * fx, 0, 1), clamp(b[1] - h * fy, 0, 1), clamp(b[2] + w * fx, 0, 1), clamp(b[3] + h * fy, 0, 1)];
}

export function boxContains(b: NormBox, p: NormPoint) {
  return p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
}

export function boxFromLandmarks(lms: { x: number; y: number }[], minVis = 0): NormBox {
  let x1 = 1;
  let y1 = 1;
  let x2 = 0;
  let y2 = 0;
  lms.forEach((l) => {
    if ((l as Landmark).visibility !== undefined && ((l as Landmark).visibility ?? 1) < minVis) return;
    x1 = Math.min(x1, l.x);
    y1 = Math.min(y1, l.y);
    x2 = Math.max(x2, l.x);
    y2 = Math.max(y2, l.y);
  });
  if (x2 <= x1 || y2 <= y1) return [0, 0, 0, 0];
  return [clamp(x1, 0, 1), clamp(y1, 0, 1), clamp(x2, 0, 1), clamp(y2, 0, 1)];
}

/** Fracción del área de la caja que cae dentro del polígono (muestreo en grilla 8×8). */
export function boxPolygonOverlap(b: NormBox, poly: Polygon): number {
  const n = 8;
  let dentro = 0;
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j < n; j += 1) {
      const p: NormPoint = [b[0] + ((i + 0.5) / n) * (b[2] - b[0]), b[1] + ((j + 0.5) / n) * (b[3] - b[1])];
      if (pointInPolygon(p, poly)) dentro += 1;
    }
  }
  return dentro / (n * n);
}

export { pointInPolygon };

/** Convierte un landmark normalizado a píxeles (los ángulos SOLO son válidos en píxeles). */
export const px = (l: { x: number; y: number }, w: number, h: number): [number, number] => [l.x * w, l.y * h];

/** Ángulo ABC en grados (vértice en B), en píxeles. */
export function jointAngle(a: [number, number], b: [number, number], c: [number, number]): number {
  const v1 = [a[0] - b[0], a[1] - b[1]];
  const v2 = [c[0] - b[0], c[1] - b[1]];
  const n = Math.hypot(v1[0], v1[1]) * Math.hypot(v2[0], v2[1]);
  if (n < 1e-6) return NaN;
  return deg(Math.acos(clamp((v1[0] * v2[0] + v1[1] * v2[1]) / n, -1, 1)));
}

/** Ángulo de un vector respecto a la vertical "hacia arriba" (0 = erguido, 90 = horizontal). */
export function angleFromVertical(from: [number, number], to: [number, number]): number {
  const dx = to[0] - from[0];
  const dy = from[1] - to[1]; // y de imagen crece hacia abajo
  return deg(Math.atan2(Math.abs(dx), dy)); // 0..180
}

export const mid = (a: [number, number], b: [number, number]): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

// ----------------------------------------------------------------------------- Homografía
/** Matriz 3×3 en fila (9 valores) que lleva puntos de imagen (normalizados) a metros del piso. */
export type Homography = number[];

function solve(A: number[][], bv: number[]): number[] | null {
  const n = bv.length;
  const M = A.map((row, i) => [...row, bv[i]]);
  for (let c = 0; c < n; c += 1) {
    let piv = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r += 1) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k += 1) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / M[i][i]);
}

/** Homografía de 4 puntos (DLT) — equivalente a cv.getPerspectiveTransform. */
export function homographyFrom4(src: NormPoint[], dst: NormPoint[]): Homography | null {
  if (src.length !== 4 || dst.length !== 4) return null;
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve(A, b);
  return h ? [...h, 1] : null;
}

export function applyHomography(H: Homography, p: NormPoint): NormPoint {
  const w = H[6] * p[0] + H[7] * p[1] + H[8];
  if (Math.abs(w) < 1e-12) return [NaN, NaN];
  return [(H[0] * p[0] + H[1] * p[1] + H[2]) / w, (H[3] * p[0] + H[4] * p[1] + H[5]) / w];
}

export const dist = (a: NormPoint, b: NormPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Distancia mínima entre dos conjuntos de puntos. */
export function minDistance(as: NormPoint[], bs: NormPoint[]): { d: number; a: NormPoint; b: NormPoint } {
  let best = { d: Infinity, a: as[0], b: bs[0] };
  as.forEach((a) =>
    bs.forEach((b) => {
      const d = dist(a, b);
      if (d < best.d) best = { d, a, b };
    }),
  );
  return best;
}

/** Puntos del borde inferior de una caja (huella en el piso de un vehículo/objeto). */
export function bottomEdge(b: NormBox, n = 5): NormPoint[] {
  return Array.from({ length: n }, (_, i) => [b[0] + ((b[2] - b[0]) * i) / (n - 1), b[3]] as NormPoint);
}

/** Hash corto y estable de un texto (para deduplicar lecturas OCR). */
export function shortHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
