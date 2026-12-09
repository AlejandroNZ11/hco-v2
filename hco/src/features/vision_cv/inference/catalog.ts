/**
 * Catálogo de modelos (public/models/modelos.json). Es el mismo archivo del motor anterior,
 * ampliado con modelos de MediaPipe y modelos ONNX opcionales para montacargas y obstáculos.
 * Cambiar una URL no requiere recompilar.
 */

export const COCO = [
  'person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat', 'traffic light',
  'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat', 'dog', 'horse', 'sheep', 'cow',
  'elephant', 'bear', 'zebra', 'giraffe', 'backpack', 'umbrella', 'handbag', 'tie', 'suitcase', 'frisbee',
  'skis', 'snowboard', 'sports ball', 'kite', 'baseball bat', 'baseball glove', 'skateboard', 'surfboard',
  'tennis racket', 'bottle', 'wine glass', 'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana', 'apple',
  'sandwich', 'orange', 'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'chair', 'couch',
  'potted plant', 'bed', 'dining table', 'toilet', 'tv', 'laptop', 'mouse', 'remote', 'keyboard',
  'cell phone', 'microwave', 'oven', 'toaster', 'sink', 'refrigerator', 'book', 'clock', 'vase', 'scissors',
  'teddy bear', 'hair drier', 'toothbrush',
];

/** Español ↔ inglés para que el usuario escriba "caja" o "celular". */
export const ES: Record<string, string> = {
  person: 'persona', bottle: 'botella', cup: 'vaso', suitcase: 'maleta', backpack: 'mochila',
  handbag: 'bolso', chair: 'silla', 'cell phone': 'celular', laptop: 'laptop', book: 'libro',
  car: 'auto', truck: 'camión', bus: 'bus', motorcycle: 'moto', bicycle: 'bicicleta', box: 'caja',
  bench: 'banca', forklift: 'montacargas', pallet: 'pallet', 'pallet jack': 'transpaleta',
};
const INV = Object.fromEntries(Object.entries(ES).map(([k, v]) => [v, k]));
export const toEs = (n: string) => ES[n] ?? n;
/** Nombre canónico (inglés si existe) para comparar con las etiquetas del modelo. */
export const canonical = (n: string) => {
  const t = n.trim().toLowerCase();
  return INV[t] ?? t;
};

export interface DetectorEntry {
  url: string;
  tipo?: 'yolox';
  tamano?: number;
  etiquetas: string[] | 'coco';
}

export interface MediaPipeEntry {
  url: string;
}

export interface ModelCatalog {
  detectores: Record<string, DetectorEntry>;
  mediapipe: { pose: MediaPipeEntry; face: MediaPipeEntry; hands: MediaPipeEntry };
}

const MP_DEFAULT = {
  pose: { url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task' },
  face: { url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task' },
  hands: { url: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task' },
};

let cache: Promise<ModelCatalog> | null = null;

/** Lee modelos.json (formato anterior: claves sueltas = detectores) y lo normaliza. */
export function loadCatalog(): Promise<ModelCatalog> {
  cache ??= fetch('/models/modelos.json', { cache: 'no-cache' })
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((json: Record<string, unknown>) => {
      const detectores: Record<string, DetectorEntry> = {};
      Object.entries(json).forEach(([k, v]) => {
        if (k.startsWith('_') || k === 'mediapipe' || !v || typeof v !== 'object') return;
        const e = v as DetectorEntry;
        if ('etiquetas' in e) detectores[k] = e;
      });
      const mp = (json.mediapipe ?? {}) as Partial<ModelCatalog['mediapipe']>;
      return {
        detectores,
        mediapipe: {
          pose: mp.pose?.url ? mp.pose : MP_DEFAULT.pose,
          face: mp.face?.url ? mp.face : MP_DEFAULT.face,
          hands: mp.hands?.url ? mp.hands : MP_DEFAULT.hands,
        },
      };
    })
    .catch((err) => {
      cache = null; // se reintenta la próxima vez (p. ej. al volver la red)
      throw new Error(`No se pudo leer /models/modelos.json (${(err as Error).message})`);
    });
  return cache;
}

export const labelsOf = (e: DetectorEntry | undefined): string[] =>
  !e ? [] : e.etiquetas === 'coco' ? COCO : Array.isArray(e.etiquetas) ? e.etiquetas.map(String) : [];
