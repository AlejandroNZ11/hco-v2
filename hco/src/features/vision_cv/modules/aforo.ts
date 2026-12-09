/**
 * Módulo 3 — Conteo de personal (+1 / −1), aforo y evacuación.
 *
 * Personas seguidas con ID; se usa el punto de los PIES (lo más estable al cruzar una puerta)
 * contra la línea de acceso de la cámara. Cada cruce es un evento con count_delta = ±1,
 * camera_id, ubicación/zona, hora y recorte de la persona → el panel sabe qué cámara captó
 * cada movimiento y calcula el saldo neto (esperado 0 al terminar una evacuación).
 */
import type { ModuleConfigs } from '../config/schema';
import { createLineCrossing } from '../core/legacy';
import type { Annotation, EventCandidate, NormPoint, VisionModuleDef } from '../core/types';
import { boxFeet } from '../geometry/geometry';
import { DEFAULT_LINE, lineAnnotation, round, SubjectTracker } from './shared';

type Cfg = ModuleConfigs['aforo'];

export const aforoModule: VisionModuleDef<Cfg> = {
  id: 'aforo',
  title: 'Conteo de personal y evacuación',
  short: 'Personal',
  description: 'Ingresos (+1) y salidas (−1) por cámara/acceso, saldo neto, aforo y evacuación.',
  requirements: { detectors: ['general'] },
  geometry: ['linea'],
  create({ config, camera }) {
    const warnings: string[] = [];
    if (!camera.geometria.linea) warnings.push('Se usa la línea por defecto (vertical al centro, ENTRA hacia la izquierda). Ajústala con «Línea».');
    const line = (camera.geometria.linea ?? DEFAULT_LINE) as [NormPoint, NormPoint];
    const crossing = createLineCrossing(line, { invertir: !!camera.geometria.invertir, rebote: config.rebote_ms });
    const tracker = new SubjectTracker({ minHits: 2, maxLostMs: 3000 });
    let ingresos = 0;
    let salidas = 0;
    const flash = new Map<number, { tone: 'ok' | 'warn'; until: number }>();

    return {
      warnings,
      request: () => ({ detectors: ['general'] }),
      process({ inference, now, camera: cam }) {
        const persons = (inference.detections.general ?? []).filter((d) => d.label === 'person');
        const tracked = tracker.update(persons, now);
        const annotations: Annotation[] = lineAnnotation(line, !!cam.geometria.invertir);
        const candidates: EventCandidate[] = [];
        tracked.forEach((p) => {
          const feet = boxFeet(p.box);
          const r = crossing.evaluar(p.trackId, feet, now);
          if (r) {
            const entra = r === 'in';
            if (entra) ingresos += 1;
            else salidas += 1;
            flash.set(p.trackId, { tone: entra ? 'ok' : 'warn', until: now + 1500 });
            candidates.push({
              eventType: entra ? 'ingreso' : 'salida',
              subject: `t${p.trackId}-${Math.round(now)}`,
              severity: 'info',
              confidence: round(p.score, 3),
              message: `${entra ? 'Ingreso' : 'Salida'} por ${cam.nombre || cam.id} (#${p.trackId})`,
              trackId: p.trackId,
              countDelta: entra ? 1 : -1,
              zoneId: cam.zona_id,
              metadata: { direccion: r, pies: feet.map((v) => round(v, 4)), box: p.box.map((v) => round(v, 4)) },
              highlight: [{ kind: 'box', box: p.box, tone: entra ? 'ok' : 'warn', thick: true, label: entra ? '+1' : '−1' }],
              evidence: config.foto,
              cropBox: p.box,
              // el mismo track no puede contarse dos veces en el mismo sentido en menos del rebote
              cooldown: { subjectMs: config.rebote_ms },
            });
          }
          const f = flash.get(p.trackId);
          annotations.push({
            kind: 'box',
            box: p.box,
            tone: f && f.until > now ? f.tone : 'info',
            label: `#${p.trackId}${f && f.until > now ? (f.tone === 'ok' ? ' +1' : ' −1') : ''}`,
          });
          annotations.push({ kind: 'points', points: [feet], tone: 'count' });
        });
        const alive = tracker.alive();
        crossing.olvidar(alive);
        [...flash.keys()].forEach((t) => !alive.has(t) && flash.delete(t));
        return {
          annotations,
          candidates,
          summary: { ingresos, salidas, neto_camara: ingresos - salidas, en_cuadro: tracked.length },
        };
      },
      dispose() {
        flash.clear();
      },
    };
  },
};
