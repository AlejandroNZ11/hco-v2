/**
 * Utilidades comunes a los módulos: resolución de clases, seguimiento, zonas y anotaciones.
 */
import { createTracker, type Tracker } from '../core/legacy';
import type {
  Annotation,
  CameraConfig,
  Detection,
  ImageZone,
  InferenceCapabilities,
  NormPoint,
  TrackedDetection,
  ZoneKind,
} from '../core/types';
import { canonical, toEs } from '../inference/catalog';
import { pointInPolygon } from '../geometry/geometry';

export const PERSON_KEYS = ['person', 'persona', 'worker', 'trabajador', 'human'];
export const isPersonLabel = (l: string) => PERSON_KEYS.some((k) => l.toLowerCase() === k || l.toLowerCase().startsWith(k));

/** ¿El modelo `key` está cargado? */
export const hasDetector = (caps: InferenceCapabilities, key: string) => !!caps.detectors[key];

/** Etiquetas del modelo que coinciden con los nombres pedidos (acepta español o inglés). */
export function matchLabels(labels: string[], wanted: string[]): Set<string> {
  const want = wanted.map(canonical);
  return new Set(labels.filter((l) => want.some((w) => l.toLowerCase() === w || l.toLowerCase().includes(w))));
}

/** Seguidor que asigna un track_id estable por sujeto (envoltura tipada del tracker ByteTrack). */
export class SubjectTracker {
  private t: Tracker;
  constructor(opts: { maxLostMs?: number; minHits?: number } = {}) {
    this.t = createTracker({ maxPerdidoMs: opts.maxLostMs ?? 3000, minHits: opts.minHits ?? 2 });
  }

  /** `group` separa clases (p. ej. 0 = persona, 1 = vehículo) para que no se mezclen IDs. */
  update(dets: Detection[], now: number, group: (d: Detection) => number = () => 0): TrackedDetection[] {
    const tracked = this.t.actualizar(
      dets.map((d) => ({ ...d, clase: group(d) })),
      now,
    );
    return tracked.map(({ track_id, clase: _c, ...d }) => ({ ...(d as Detection), trackId: track_id }));
  }

  alive(): Set<number> {
    return this.t.idsVivos();
  }
}

export const zonesOf = (cam: CameraConfig, kinds?: ZoneKind[]): ImageZone[] =>
  (cam.geometria.zonas ?? []).filter((z) => !kinds || kinds.includes(z.tipo));

export const zoneAt = (zones: ImageZone[], p: NormPoint): ImageZone | null =>
  zones.find((z) => pointInPolygon(p, z.puntos)) ?? null;

export function zoneAnnotations(zones: ImageZone[], tone: Annotation['tone'] = 'info'): Annotation[] {
  return zones.map((z) => ({ kind: 'polygon', points: z.puntos, tone, fill: true, label: `${z.nombre} (${z.tipo})` }));
}

/**
 * Línea por defecto cuando la cámara aún no tiene una dibujada: vertical al centro, con la
 * entrada hacia la izquierda (normal (dy, −dx) de abajo→arriba).
 */
export const DEFAULT_LINE: [NormPoint, NormPoint] = [
  [0.5, 0.92],
  [0.5, 0.08],
];

/** Anotación de la línea de cruce (ENTRA/SALE). Misma convención de sentido que CruceLinea. */
export function lineAnnotation(linea: [NormPoint, NormPoint] | null | undefined, invertir = false): Annotation[] {
  if (!linea) return [];
  return [{ kind: 'crossing', a: linea[0], b: linea[1], tone: 'warn', invertir }];
}

export const es = toEs;
export const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
