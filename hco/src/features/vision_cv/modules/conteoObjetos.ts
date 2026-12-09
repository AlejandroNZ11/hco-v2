/**
 * Módulo 2 — Identificación y conteo de objetos en faja.
 *
 * Seguimiento entre frames (ByteTrack) + cruce de línea (o entrada a zona). Cada objeto se cuenta
 * UNA vez: por track_id, y además se descarta un "nuevo" track que aparece en el mismo lugar y
 * momento que uno ya contado (cambio de ID por oclusión en la faja → no duplica).
 * No se guarda una fila por unidad: cada `lote_s` se emite un evento con count_delta y el
 * desglose por clase (opcionalmente con foto).
 */
import type { ModuleConfigs } from '../config/schema';
import { createLineCrossing } from '../core/legacy';
import type { Annotation, CameraConfig, EventCandidate, NormPoint, VisionModuleDef } from '../core/types';
import { boxCenter, dist, pointInPolygon } from '../geometry/geometry';
import { DEFAULT_LINE, es, hasDetector, lineAnnotation, matchLabels, SubjectTracker, zoneAnnotations, zonesOf } from './shared';

type Cfg = ModuleConfigs['conteo_objetos'];

export const conteoObjetosModule: VisionModuleDef<Cfg> = {
  id: 'conteo_objetos',
  title: 'Conteo de objetos en faja',
  short: 'Objetos',
  description: 'Cajas/objetos en movimiento contados sin duplicar por cruce de línea o zona.',
  requirements: { detectors: ['conteo', 'general'] },
  geometry: ['linea', 'zonas'],
  create({ config, camera, capabilities }) {
    const warnings: string[] = [];
    const own = hasDetector(capabilities, 'conteo');
    const model = own ? 'conteo' : 'general';
    const labels = capabilities.detectors[model]?.labels ?? [];
    if (!own) warnings.push('Sin modelo propio de conteo: se usa el general (botella, maleta, mochila…). Para cajas/pallets entrena uno.');
    let wanted = matchLabels(labels, config.clases);
    if (!wanted.size) {
      wanted = new Set(own ? labels : ['bottle']);
      warnings.push(`El modelo no conoce: ${config.clases.join(', ')}. Se cuenta: ${[...wanted].map(es).join(', ')}.`);
    }
    const countZones = zonesOf(camera, ['conteo']).length ? zonesOf(camera, ['conteo']) : zonesOf(camera);
    const mode = config.modo === 'zona' && countZones.length ? 'zona' : 'linea';
    if (config.modo === 'zona' && !countZones.length) warnings.push('Modo zona sin zona dibujada: se usa la línea.');
    const line = (camera.geometria.linea ?? DEFAULT_LINE) as [NormPoint, NormPoint];
    const crossing = createLineCrossing(line, { invertir: !!camera.geometria.invertir, rebote: 800 });
    const tracker = new SubjectTracker({ minHits: 2, maxLostMs: 2500 });
    const counted = new Set<number>();
    const inside = new Set<number>();
    const recent: { p: NormPoint; t: number }[] = [];
    const totals: Record<string, number> = {};
    let batch: Record<string, number> = {};
    let batchStart = Date.now();
    let lastFlush = performance.now();
    let duplicatesAvoided = 0;
    const rate: number[] = []; // marcas de tiempo de los últimos conteos (para unidades/min)

    const makeBatch = (cam: CameraConfig, wallClock: number): EventCandidate | null => {
      const n = Object.values(batch).reduce((a, b) => a + b, 0);
      if (!n) return null;
      const cand: EventCandidate = {
        eventType: 'conteo_lote',
        subject: `lote-${wallClock}`,
        severity: 'info',
        confidence: 1,
        message: `${n} unidad(es): ${Object.entries(batch).map(([k, v]) => `${v} ${k}`).join(', ')}`,
        countDelta: n,
        zoneId: cam.zona_id,
        metadata: {
          por_clase: { ...batch },
          desde: new Date(batchStart).toISOString(),
          hasta: new Date(wallClock).toISOString(),
          modo: mode,
          sentido: config.sentido,
          duplicados_evitados: duplicatesAvoided,
          modelo: model,
        },
        evidence: config.foto_por_lote ? 'frame' : 'none',
      };
      batch = {};
      batchStart = wallClock;
      duplicatesAvoided = 0;
      return cand;
    };

    return {
      warnings,
      request: () => ({ detectors: [model] }),
      process({ inference, now, wallClock, camera: cam }) {
        const dets = (inference.detections[model] ?? []).filter((d) => wanted.has(d.label));
        // grupo por clase: una caja y una botella nunca comparten ID
        const tracked = tracker.update(dets, now, (d) => d.classId);
        const annotations: Annotation[] =
          mode === 'zona' ? zoneAnnotations(countZones, 'count') : lineAnnotation(line, !!camera.geometria.invertir);
        tracked.forEach((d) => {
          const c = boxCenter(d.box);
          let hit = false;
          if (mode === 'zona') {
            const isIn = countZones.some((z) => pointInPolygon(c, z.puntos));
            hit = isIn && !inside.has(d.trackId);
            if (isIn) inside.add(d.trackId);
          } else {
            const r = crossing.evaluar(d.trackId, c, now);
            hit = r !== null && (config.sentido === 'ambos' || r === config.sentido);
          }
          if (hit && !counted.has(d.trackId)) {
            counted.add(d.trackId);
            const dup = recent.some((x) => now - x.t < config.ventana_duplicado_ms && dist(x.p, c) < config.distancia_duplicado);
            if (dup) {
              duplicatesAvoided += 1;
            } else {
              const name = es(d.label);
              totals[name] = (totals[name] ?? 0) + 1;
              batch[name] = (batch[name] ?? 0) + 1;
              rate.push(wallClock);
            }
            recent.push({ p: c, t: now });
          }
          annotations.push({
            kind: 'box',
            box: d.box,
            tone: counted.has(d.trackId) ? 'count' : 'info',
            label: `${es(d.label)} #${d.trackId}`,
          });
        });
        while (recent.length && now - recent[0].t > 5000) recent.shift();
        while (rate.length && wallClock - rate[0] > 60_000) rate.shift();
        const alive = tracker.alive();
        crossing.olvidar(alive);
        [...counted].forEach((t) => !alive.has(t) && counted.delete(t));
        [...inside].forEach((t) => !alive.has(t) && inside.delete(t));

        const candidates: EventCandidate[] = [];
        if (now - lastFlush >= config.lote_s * 1000) {
          lastFlush = now;
          const c = makeBatch(cam, wallClock);
          if (c) candidates.push(c);
        }
        return {
          annotations,
          candidates,
          summary: {
            totales: { ...totals },
            total: Object.values(totals).reduce((a, b) => a + b, 0),
            en_lote: Object.values(batch).reduce((a, b) => a + b, 0),
            por_minuto: rate.length,
            en_cuadro: tracked.length,
          },
        };
      },
      flush: (cam) => {
        const c = makeBatch(cam, Date.now());
        return c ? [c] : [];
      },
      command(name) {
        if (name === 'reiniciar') {
          Object.keys(totals).forEach((k) => delete totals[k]);
        }
      },
      dispose() {
        counted.clear();
        inside.clear();
      },
    };
  },
};
