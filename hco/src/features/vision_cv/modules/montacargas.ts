/**
 * Módulo 5 — Seguridad montacargas–peatón (distancia mínima, por defecto 3 m).
 *
 * Distancia REAL en el piso con homografía: el usuario marca 4 puntos del piso en la imagen
 * (un rectángulo conocido de ancho × largo en metros). Con cv.getPerspectiveTransform (OpenCV)
 * —o la homografía propia si OpenCV no carga— se proyectan:
 *   - los pies de cada persona;
 *   - el borde inferior del montacargas (su huella en el piso).
 * Sin calibración se estima con la altura de la persona en la imagen (~1,7 m) y se avisa.
 */
import type { ModuleConfigs } from '../config/schema';
import type { Annotation, Calibration, EventCandidate, NormPoint, TrackedDetection, VisionModuleDef } from '../core/types';
import { applyHomography, bottomEdge, boxFeet, homographyFrom4, minDistance, type Homography } from '../geometry/geometry';
import { cvHomography, loadOpenCV } from '../inference/opencv';
import { hasDetector, isPersonLabel, matchLabels, round, SubjectTracker } from './shared';

type Cfg = ModuleConfigs['montacargas'];

async function buildHomography(cal: Calibration | null | undefined): Promise<{ H: Homography | null; via: string }> {
  if (!cal) return { H: null, via: 'sin calibración' };
  const dst: NormPoint[] = [
    [0, 0],
    [cal.ancho_m, 0],
    [cal.ancho_m, cal.largo_m],
    [0, cal.largo_m],
  ];
  try {
    const cv = await loadOpenCV();
    const H = cvHomography(cv, cal.puntos, dst);
    if (H) return { H, via: 'opencv' };
  } catch {
    /* sin OpenCV: se usa la homografía propia */
  }
  return { H: homographyFrom4(cal.puntos, dst), via: 'ts' };
}

export const montacargasModule: VisionModuleDef<Cfg> = {
  id: 'montacargas',
  title: 'Montacargas – peatón',
  short: 'Montacargas',
  description: 'Proximidad crítica (< 3 m) entre montacargas y personas en piso calibrado.',
  requirements: { detectors: ['montacargas', 'general'], opencv: true },
  geometry: ['calibracion', 'zonas'],
  async create({ config, camera, capabilities }) {
    const warnings: string[] = [];
    const own = hasDetector(capabilities, 'montacargas');
    const vehicleModel = own ? 'montacargas' : 'general';
    const vLabels = matchLabels(capabilities.detectors[vehicleModel]?.labels ?? [], config.clases_vehiculo);
    if (!own) warnings.push('Sin modelo de montacargas (modelos.json → "montacargas"): se usan camión/auto del modelo general como aproximación.');
    if (!vLabels.size) warnings.push('El modelo no tiene ninguna clase de vehículo configurada: revisa "clases de vehículo".');
    const personFromOwn = own && (capabilities.detectors.montacargas?.labels ?? []).some(isPersonLabel);
    const { H, via } = await buildHomography(camera.geometria.calibracion);
    if (!H) warnings.push('Cámara sin calibración de piso: la distancia se ESTIMA con la altura de la persona (menos precisa).');

    const tracker = new SubjectTracker({ minHits: 2, maxLostMs: 2000 });
    let minSeen = Infinity;

    const distanceM = (p: TrackedDetection, v: TrackedDetection) => {
      const feet = boxFeet(p.box);
      const edge = bottomEdge(v.box, 7);
      if (H) {
        const pf = applyHomography(H, feet);
        const ve = edge.map((e) => applyHomography(H, e));
        const r = minDistance([pf], ve);
        const imgPair = minDistance([feet], edge);
        return { d: r.d, a: imgPair.a, b: imgPair.b, metodo: 'homografia' };
      }
      const r = minDistance([feet], edge);
      const personH = Math.max(0.02, p.box[3] - p.box[1]);
      return { d: (r.d / personH) * config.altura_persona_m, a: r.a, b: r.b, metodo: 'estimado' };
    };

    return {
      warnings,
      request: () => ({ detectors: personFromOwn ? [vehicleModel] : [...new Set([vehicleModel, 'general'])] }),
      process({ inference, now }) {
        const vehicles = (inference.detections[vehicleModel] ?? []).filter((d) => vLabels.has(d.label));
        const persons = (personFromOwn ? (inference.detections[vehicleModel] ?? []) : (inference.detections.general ?? [])).filter((d) =>
          isPersonLabel(d.label),
        );
        const tracked = tracker.update([...persons, ...vehicles], now, (d) => (isPersonLabel(d.label) ? 0 : 1));
        const tp = tracked.filter((d) => isPersonLabel(d.label));
        const tv = tracked.filter((d) => !isPersonLabel(d.label));
        const annotations: Annotation[] = [];
        const candidates: EventCandidate[] = [];
        if (camera.geometria.calibracion) {
          annotations.push({ kind: 'polygon', points: camera.geometria.calibracion.puntos, tone: 'neutral', label: 'piso calibrado' });
        }
        let closest = Infinity;
        tv.forEach((v) => annotations.push({ kind: 'box', box: v.box, tone: 'info', label: `montacargas #${v.trackId}` }));
        tp.forEach((p) => {
          let worst: { d: number; v: TrackedDetection; a: NormPoint; b: NormPoint; metodo: string } | null = null;
          tv.forEach((v) => {
            const r = distanceM(p, v);
            if (Number.isFinite(r.d) && (!worst || r.d < worst.d)) worst = { ...r, v };
          });
          const w = worst as { d: number; v: TrackedDetection; a: NormPoint; b: NormPoint; metodo: string } | null;
          const danger = !!w && w.d < config.distancia_m;
          if (w) {
            closest = Math.min(closest, w.d);
            annotations.push({
              kind: 'line',
              a: w.a,
              b: w.b,
              tone: danger ? 'alert' : 'ok',
              label: `${w.d.toFixed(1)} m`,
            });
          }
          annotations.push({ kind: 'box', box: p.box, tone: danger ? 'alert' : 'ok', label: `#${p.trackId}` });
          if (danger && w) {
            const critical = w.d < config.distancia_critica_m;
            candidates.push({
              eventType: 'proximidad_montacargas',
              subject: `p${p.trackId}-m${w.v.trackId}`,
              severity: critical ? 'critical' : 'high',
              confidence: round(Math.min(p.score, w.v.score), 3),
              message: `Peatón #${p.trackId} a ${w.d.toFixed(1)} m del montacargas #${w.v.trackId} (mín. ${config.distancia_m} m)`,
              trackId: p.trackId,
              metadata: {
                distancia_m: round(w.d, 2),
                limite_m: config.distancia_m,
                metodo: w.metodo,
                homografia: via,
                persona_box: p.box.map((x) => round(x, 4)),
                montacargas_box: w.v.box.map((x) => round(x, 4)),
                montacargas_track: w.v.trackId,
              },
              highlight: [
                { kind: 'line', a: w.a, b: w.b, tone: 'alert', label: `${w.d.toFixed(1)} m` },
                { kind: 'box', box: p.box, tone: 'alert', thick: true, label: 'PEATÓN' },
                { kind: 'box', box: w.v.box, tone: 'warn', thick: true, label: 'MONTACARGAS' },
              ],
              evidence: 'frame',
              confirm: { minMs: config.confirm_ms, minFrames: 2, graceMs: 600 },
              cooldown: { subjectMs: config.cooldown_par_s * 1000, cameraMs: config.cooldown_camara_s * 1000 },
            });
          }
        });
        if (Number.isFinite(closest)) minSeen = Math.min(minSeen, closest);
        return {
          annotations,
          candidates,
          summary: {
            personas: tp.length,
            montacargas: tv.length,
            distancia_minima_m: Number.isFinite(closest) ? round(closest, 2) : null,
            minima_sesion_m: Number.isFinite(minSeen) ? round(minSeen, 2) : null,
            calibrada: !!H,
          },
        };
      },
      dispose() {},
    };
  },
};
