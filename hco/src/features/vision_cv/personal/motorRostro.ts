/**
 * Motor de rostros (@vladmandic/face-api, licencia MIT) — todo corre en el propio equipo:
 *   SSD MobileNet (dónde hay un rostro) → 68 puntos (alinear y medir calidad) →
 *   red de reconocimiento (vector de 128 números; dos fotos de la misma persona quedan cerca).
 *
 * Los pesos están en public/models/rostros (≈ 12 MB): se descargan la primera vez y quedan en caché.
 */
import type * as FaceApi from '@vladmandic/face-api';
import type { NormBox } from '../core/types';

type Api = typeof FaceApi;
type Lienzo = HTMLCanvasElement;

const RUTA_MODELOS = '/models/rostros';

/** Motivo por el que un rostro todavía no sirve para identificar (se muestra como indicación). */
export type AvisoCalidad = 'lejos' | 'perfil' | 'borroso' | 'luz';

export interface Rostro {
  box: NormBox;
  /** ancho del rostro en píxeles del cuadro */
  ancho: number;
  score: number;
  nitidez: number;
  aviso: AvisoCalidad | null;
  /** solo si el rostro tiene calidad suficiente */
  descriptor: Float32Array | null;
}

interface TfMinimo {
  setBackend(n: string): Promise<boolean>;
  ready(): Promise<void>;
  getBackend(): string;
}

let carga: Promise<{ api: Api; backend: string }> | null = null;

async function cargar() {
  const api = await import('@vladmandic/face-api');
  const tf = api.tf as unknown as TfMinimo;
  let listo = false;
  for (const b of ['webgl', 'cpu']) {
    try {
      listo = await tf.setBackend(b);
      await tf.ready();
      if (listo) break;
    } catch {
      listo = false;
    }
  }
  if (!listo) throw new Error('Este navegador no puede ejecutar el reconocimiento facial.');
  await Promise.all([
    api.nets.ssdMobilenetv1.loadFromUri(RUTA_MODELOS),
    api.nets.faceLandmark68Net.loadFromUri(RUTA_MODELOS),
    api.nets.faceRecognitionNet.loadFromUri(RUTA_MODELOS),
  ]);
  await calentar(api);
  return { api, backend: tf.getBackend() };
}

/**
 * La primera pasada por la GPU compila los programas (varios segundos) y puede devolver valores
 * basura. Se hace aquí con una imagen gris y no se continúa hasta que los resultados sean estables:
 * un vector malo guardado como foto de un empleado lo dejaría sin reconocer.
 */
async function calentar(api: Api) {
  const gris = crearLienzo(512, 512);
  const ctx = gris.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 512, 512);
  }
  const opciones = new api.SsdMobilenetv1Options({ minConfidence: 0.5 });
  let previo: Float32Array | null = null;
  for (let i = 0; i < 6; i += 1) {
    const falsos = await api.detectAllFaces(gris, opciones);
    await api.nets.faceLandmark68Net.detectLandmarks(gris);
    const v = (await api.nets.faceRecognitionNet.computeFaceDescriptor(gris)) as Float32Array;
    if (!falsos.length && previo && distancia(previo, v) < 0.01) return;
    previo = v;
  }
  throw new Error('la aceleración gráfica de este equipo da resultados inestables');
}

/** Descarga el motor y los modelos una sola vez; si falla (sin señal) se puede reintentar. */
export function cargarMotor() {
  carga ??= cargar().catch((err: unknown) => {
    carga = null;
    throw new Error(`No se pudo cargar el motor de rostros: ${(err as Error)?.message ?? err}`);
  });
  return carga;
}

/** Las redes comparten la GPU: cámara y lectura de fotos se turnan en lugar de competir. */
let cola: Promise<unknown> = Promise.resolve();
function enTurno<T>(fn: () => Promise<T>): Promise<T> {
  const r = cola.then(fn, fn);
  cola = r.catch(() => undefined);
  return r;
}

export function crearLienzo(w: number, h: number): Lienzo {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

// ----------------------------------------------------------------------------------- Calidad
interface Punto {
  x: number;
  y: number;
}
const dist = (a: Punto, b: Punto) => Math.hypot(a.x - b.x, a.y - b.y);

/** 1 = de frente, 0 = de perfil: compara la distancia de la nariz a cada lado de la mandíbula. */
export function frontalidad(p: Punto[]): number {
  const izq = dist(p[30], p[2]);
  const der = dist(p[30], p[14]);
  return Math.min(izq, der) / Math.max(izq, der, 1e-6);
}

const LADO = 96;
let muestra: Lienzo | null = null;

/** Nitidez (varianza del laplaciano) y brillo medio del recorte, siempre al mismo tamaño. */
function medirImagen(src: Lienzo, x: number, y: number, w: number, h: number) {
  muestra ??= crearLienzo(LADO, LADO);
  const ctx = muestra.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { nitidez: 0, brillo: 0 };
  ctx.drawImage(src, x, y, w, h, 0, 0, LADO, LADO);
  const d = ctx.getImageData(0, 0, LADO, LADO).data;
  const g = new Float32Array(LADO * LADO);
  let brillo = 0;
  for (let i = 0; i < g.length; i += 1) {
    g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    brillo += g[i];
  }
  let s = 0;
  let s2 = 0;
  let n = 0;
  for (let j = 1; j < LADO - 1; j += 1) {
    for (let i = 1; i < LADO - 1; i += 1) {
      const k = j * LADO + i;
      const l = g[k - 1] + g[k + 1] + g[k - LADO] + g[k + LADO] - 4 * g[k];
      s += l;
      s2 += l * l;
      n += 1;
    }
  }
  return { nitidez: s2 / n - (s / n) ** 2, brillo: brillo / g.length };
}

const MIN_FRONTAL = 0.4;
const MIN_NITIDEZ = 18;
const BRILLO: [number, number] = [35, 235];

// ---------------------------------------------------------------------------------- Detección
const centro = (ps: Punto[]): Punto => ({
  x: ps.reduce((s, p) => s + p.x, 0) / ps.length,
  y: ps.reduce((s, p) => s + p.y, 0) / ps.length,
});

/** Tamaño de entrada de la red y proporciones del recorte (las de face-api, con un poco más de aire). */
const ENTRADA = 150;
const ESCALA_ROSTRO = 0.45 / 1.15;
const ALTURA_ROSTRO = 0.43;

/**
 * Vector del rostro ENDEREZADO por la línea de los ojos. face-api recorta sin girar y una cabeza
 * inclinada cambia mucho el vector; enderezarla es lo que más mejora el reconocimiento.
 */
async function descriptorDe(api: Api, src: Lienzo, p: Punto[]): Promise<Float32Array> {
  const izq = centro(p.slice(36, 42));
  const der = centro(p.slice(42, 48));
  const boca = centro(p.slice(48, 68));
  const ref = centro([izq, der, boca]);
  const lado = (dist(izq, boca) + dist(der, boca)) / 2 / ESCALA_ROSTRO;
  const recorte = crearLienzo(ENTRADA, ENTRADA);
  const ctx = recorte.getContext('2d');
  if (!ctx) throw new Error('No se pudo preparar el rostro');
  ctx.translate(ENTRADA / 2, ENTRADA * ALTURA_ROSTRO);
  ctx.scale(ENTRADA / lado, ENTRADA / lado);
  ctx.rotate(-Math.atan2(der.y - izq.y, der.x - izq.x));
  ctx.translate(-ref.x, -ref.y);
  ctx.drawImage(src, 0, 0);
  return (await api.nets.faceRecognitionNet.computeFaceDescriptor(recorte)) as Float32Array;
}

interface Cara {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  puntos: Punto[];
}

const CANDIDATO = 0.2;
const SEGURO = 0.75;
const CONFIRMADO = 0.6;
const MAX_REVISIONES = 4;

/**
 * El detector trabaja a 512 px y pierde rostros en un cuadro apaisado completo. Primero se buscan
 * candidatos con un filtro bajo y los dudosos se confirman en un recorte cuadrado y ampliado de su
 * zona: aparecen más rostros reales y se descartan manchas que parecían uno.
 */
async function buscarCaras(api: Api, src: Lienzo): Promise<Cara[]> {
  const opciones = new api.SsdMobilenetv1Options({ minConfidence: CANDIDATO, maxResults: 12 });
  const candidatos = await api.detectAllFaces(src, opciones);
  candidatos.sort((a, b) => b.score - a.score);
  const estricta = new api.SsdMobilenetv1Options({ minConfidence: CONFIRMADO, maxResults: 4 });
  const caras: Cara[] = [];
  let revisiones = 0;
  for (const c of candidatos) {
    const b = c.box;
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    const repetida = () => caras.some((k) => Math.abs(k.x + k.w / 2 - cx) < k.w * 0.5 && Math.abs(k.y + k.h / 2 - cy) < k.h * 0.5);
    if (repetida()) continue;
    const dudoso = c.score < SEGURO;
    if (dudoso) {
      if (revisiones >= MAX_REVISIONES) break;
      revisiones += 1;
    }
    // Zona cuadrada alrededor del rostro (lo que sale del cuadro queda en gris)
    const lado = Math.max(b.width, b.height) * 3;
    const escala = Math.min(512, Math.max(256, lado)) / lado;
    const x0 = cx - lado / 2;
    const y0 = cy - lado / 2;
    const zona = crearLienzo(lado * escala, lado * escala);
    const ctx = zona.getContext('2d');
    if (!ctx) continue;
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, zona.width, zona.height);
    ctx.drawImage(src, -x0 * escala, -y0 * escala, src.width * escala, src.height * escala);
    let caja: FaceApi.Box = new api.Box({ x: (b.x - x0) * escala, y: (b.y - y0) * escala, width: b.width * escala, height: b.height * escala });
    let score = c.score;
    if (dudoso) {
      const medio = zona.width / 2;
      const lejos = (k: FaceApi.FaceDetection) => Math.hypot(k.box.x + k.box.width / 2 - medio, k.box.y + k.box.height / 2 - medio);
      const [mejor] = (await api.detectAllFaces(zona, estricta)).sort((p, q) => lejos(p) - lejos(q));
      if (!mejor || lejos(mejor) > lado * escala * 0.2) continue;
      caja = mejor.box;
      score = mejor.score;
    }
    const [recorte] = await api.extractFaces(zona, [caja]);
    const marcas = (await api.nets.faceLandmark68Net.detectLandmarks(recorte)) as FaceApi.FaceLandmarks68;
    const ox = Math.max(0, caja.x);
    const oy = Math.max(0, caja.y);
    caras.push({
      x: x0 + caja.x / escala,
      y: y0 + caja.y / escala,
      w: caja.width / escala,
      h: caja.height / escala,
      score,
      puntos: marcas.positions.map((p) => ({ x: x0 + (ox + p.x) / escala, y: y0 + (oy + p.y) / escala })),
    });
  }
  return caras;
}

/** Rostros del cuadro de la cámara. El vector solo se calcula si la calidad alcanza. */
export function detectarRostros(src: Lienzo, anchoMinimo: number): Promise<Rostro[]> {
  return enTurno(async () => {
    const { api } = await cargarMotor();
    const W = src.width;
    const H = src.height;
    const out: Rostro[] = [];
    for (const c of await buscarCaras(api, src)) {
      const x = Math.max(0, c.x);
      const y = Math.max(0, c.y);
      const w = Math.min(W - x, c.x + c.w - x);
      const h = Math.min(H - y, c.y + c.h - y);
      if (w < 12 || h < 12) continue;
      const { nitidez, brillo } = medirImagen(src, x, y, w, h);
      let aviso: AvisoCalidad | null = null;
      if (w < anchoMinimo) aviso = 'lejos';
      else if (frontalidad(c.puntos) < MIN_FRONTAL) aviso = 'perfil';
      else if (brillo < BRILLO[0] || brillo > BRILLO[1]) aviso = 'luz';
      else if (nitidez < MIN_NITIDEZ) aviso = 'borroso';
      out.push({
        box: [x / W, y / H, (x + w) / W, (y + h) / H],
        ancho: w,
        score: c.score,
        nitidez,
        aviso,
        descriptor: aviso ? null : await descriptorDe(api, src, c.puntos),
      });
    }
    return out;
  });
}

// ------------------------------------------------------------------------- Foto del empleado
function dibujarFoto(img: CanvasImageSource, w: number, h: number, margen: number, espejo: boolean): Lienzo {
  const mx = w * margen;
  const my = h * margen;
  const c = crearLienzo(w + 2 * mx, h + 2 * my);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('No se pudo preparar la foto');
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, c.width, c.height);
  if (espejo) {
    ctx.translate(c.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(img, mx, my, w, h);
  return c;
}

/**
 * Vectores de la foto de un empleado: normal + espejada (más tolerante a la pose y a la luz).
 * Las fotos tipo carné, con el rostro pegado a los bordes, se reintentan con margen alrededor.
 * @returns null si no se ve ningún rostro
 */
export function descriptoresDeFoto(img: ImageBitmap): Promise<{ descriptores: Float32Array[]; personas: number } | null> {
  return enTurno(async () => {
    const { api } = await cargarMotor();
    const k = Math.min(1, 800 / Math.max(img.width, img.height));
    const w = img.width * k;
    const h = img.height * k;
    for (const [margen, confianza] of [[0, 0.6], [0.4, 0.5], [0, 0.3], [0.4, 0.3]]) {
      const opciones = new api.SsdMobilenetv1Options({ minConfidence: confianza, maxResults: 10 });
      const normal = dibujarFoto(img, w, h, margen, false);
      const caras = await api.detectAllFaces(normal, opciones).withFaceLandmarks();
      if (!caras.length) continue;
      const area = (c: (typeof caras)[number]) => c.detection.box.area;
      caras.sort((a, b) => area(b) - area(a));
      const descriptores = [await descriptorDe(api, normal, caras[0].landmarks.positions)];
      const espejo = dibujarFoto(img, w, h, margen, true);
      const carasE = await api.detectAllFaces(espejo, opciones).withFaceLandmarks();
      carasE.sort((a, b) => area(b) - area(a));
      if (carasE.length) descriptores.push(await descriptorDe(api, espejo, carasE[0].landmarks.positions));
      // Rostros de tamaño parecido al principal: no se sabe de quién es la foto
      const personas = caras.filter((c) => area(c) >= area(caras[0]) * 0.5).length;
      return { descriptores, personas };
    }
    return null;
  });
}

export function distancia(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}
