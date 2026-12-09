/**
 * Módulo 1 — Control de cumplimiento de EPP.
 *
 * Personas seguidas con ID; para cada una se buscan los EPP detectados por el modelo de EPP en la
 * región del cuerpo esperada (casco arriba, chaleco en el torso…). Si falta un EPP requerido
 * (o se detecta la clase negativa "no_helmet"), el candidato debe mantenerse `confirm_ms` y
 * `confirm_frames` antes de alertar; luego hay cooldown por persona y por cámara.
 */
import type { ModuleConfigs } from '../config/schema';
import type { Annotation, Detection, EventCandidate, VisionModuleDef } from '../core/types';
import { boxFeet } from '../geometry/geometry';
import { hasDetector, isPersonLabel, round, SubjectTracker, zoneAnnotations, zoneAt, zonesOf } from './shared';

type Cfg = ModuleConfigs['epp'];
type Epp = Cfg['requeridos'][number];

const EPP_KEYS: Record<Epp, string[]> = {
  casco: ['helmet', 'hardhat', 'hard-hat', 'hard_hat', 'hard hat', 'casco'],
  chaleco: ['vest', 'chaleco'],
  gafas: ['goggle', 'glasses', 'gafas', 'lentes', 'eyewear'],
  guantes: ['glove', 'guante'],
};
/** franja vertical (fracción de la altura de la persona) donde debe estar el centro de cada EPP */
const ZONA_Y: Record<Epp, [number, number]> = {
  casco: [-0.15, 0.35],
  gafas: [-0.05, 0.35],
  chaleco: [0.12, 0.8],
  guantes: [0, 1.05],
};

function classify(label: string): { epp: Epp; negative: boolean } | null {
  const n = label.toLowerCase();
  const negative = /^(no|sin|without)[\s_-]/.test(n);
  for (const [epp, keys] of Object.entries(EPP_KEYS) as [Epp, string[]][]) {
    if (keys.some((k) => n.includes(k))) return { epp, negative };
  }
  return null;
}

export const eppModule: VisionModuleDef<Cfg> = {
  id: 'epp',
  title: 'Cumplimiento de EPP',
  short: 'EPP',
  description: 'Falta de casco, chaleco u otro EPP obligatorio, con foto anotada.',
  requirements: { detectors: ['epp', 'general'] },
  geometry: ['zonas'],
  create({ config, camera, capabilities }) {
    const warnings: string[] = [];
    const tracker = new SubjectTracker({ minHits: 2 });
    const eppModel = hasDetector(capabilities, 'epp');
    const eppLabels = capabilities.detectors.epp?.labels ?? [];
    const personInEpp = eppLabels.some(isPersonLabel);
    const detectable = new Set(eppLabels.map(classify).filter(Boolean).map((c) => c!.epp));
    const required = config.requeridos.filter((e) => detectable.has(e));
    if (!eppModel) {
      warnings.push('No hay modelo de EPP cargado (modelos.json → "epp"): solo se ven personas, no se generan alertas.');
    } else {
      const noEval = config.requeridos.filter((e) => !detectable.has(e));
      if (noEval.length) warnings.push(`El modelo de EPP no detecta: ${noEval.join(', ')} (no se evalúa).`);
    }
    const zones = config.solo_en_zonas ? zonesOf(camera, ['operativa', 'restringida', 'carga']) : [];
    if (config.solo_en_zonas && !zones.length) warnings.push('"Solo en zonas" está activo pero la cámara no tiene zonas operativas dibujadas.');
    const firstSeen = new Map<number, number>();

    return {
      warnings,
      request: () => ({ detectors: eppModel && personInEpp ? ['epp'] : eppModel ? ['epp', 'general'] : ['general'] }),
      process({ inference, now }) {
        const epp = inference.detections.epp ?? [];
        const general = inference.detections.general ?? [];
        const persons: Detection[] = personInEpp
          ? epp.filter((d) => isPersonLabel(d.label))
          : general.filter((d) => d.label === 'person');
        const items = epp
          .filter((d) => !isPersonLabel(d.label))
          .map((d) => ({ d, info: classify(d.label) }))
          .filter((x) => x.info);
        const tracked = tracker.update(persons, now);
        const annotations: Annotation[] = zoneAnnotations(zones, 'neutral');
        const candidates: EventCandidate[] = [];
        let noConformes = 0;

        tracked.forEach((p) => {
          if (!firstSeen.has(p.trackId)) firstSeen.set(p.trackId, now);
          const zone = zones.length ? zoneAt(zones, boxFeet(p.box)) : null;
          if (zones.length && !zone) {
            annotations.push({ kind: 'box', box: p.box, tone: 'neutral', label: `#${p.trackId} fuera de zona` });
            return;
          }
          const [x1, y1, x2, y2] = p.box;
          const pw = x2 - x1;
          const ph = y2 - y1;
          const present = new Set<Epp>();
          const negative = new Set<Epp>();
          items.forEach(({ d, info }) => {
            const cx = (d.box[0] + d.box[2]) / 2;
            const cy = (d.box[1] + d.box[3]) / 2;
            if (cx < x1 - pw * 0.15 || cx > x2 + pw * 0.15) return;
            const [z0, z1] = ZONA_Y[info!.epp];
            if (cy < y1 + ph * z0 || cy > y1 + ph * z1) return;
            (info!.negative ? negative : present).add(info!.epp);
          });
          const missing = required.filter((e) => negative.has(e) || !present.has(e));
          if (missing.length) {
            noConformes += 1;
            const conf = Math.min(1, p.score * (negative.size ? 1 : 0.85));
            candidates.push({
              eventType: 'epp_faltante',
              subject: `t${p.trackId}`,
              severity: missing.includes('casco') ? 'high' : 'medium',
              confidence: round(conf, 3),
              message: `Persona #${p.trackId} sin ${missing.join(', ')}`,
              trackId: p.trackId,
              zoneId: zone?.id ?? null,
              metadata: {
                faltantes: missing,
                presentes: [...present],
                negativos: [...negative],
                box: p.box.map((v) => round(v, 4)),
                zona: zone?.nombre ?? null,
              },
              highlight: [{ kind: 'box', box: p.box, tone: 'alert', thick: true, label: `#${p.trackId} sin ${missing.join(', ')}` }],
              evidence: 'frame',
              confirm: { minMs: config.confirm_ms, minFrames: config.confirm_frames, graceMs: 900 },
              cooldown: { subjectMs: config.cooldown_persona_s * 1000, cameraMs: config.cooldown_camara_s * 1000 },
            });
          }
          annotations.push({
            kind: 'box',
            box: p.box,
            tone: !required.length ? 'neutral' : missing.length ? 'warn' : 'ok',
            label: `#${p.trackId} ${!required.length ? '' : missing.length ? `sin ${missing.join(', ')}` : 'OK'}`,
          });
        });
        items.forEach(({ d, info }) =>
          annotations.push({ kind: 'box', box: d.box, tone: info!.negative ? 'alert' : 'info', label: `${info!.negative ? 'sin ' : ''}${info!.epp}` }),
        );
        const alive = tracker.alive();
        [...firstSeen.keys()].forEach((t) => !alive.has(t) && firstSeen.delete(t));
        return {
          annotations,
          candidates,
          summary: { personas: tracked.length, no_conformes: noConformes, requeridos: required, conformes: tracked.length - noConformes },
        };
      },
      dispose() {
        firstSeen.clear();
      },
    };
  },
};
