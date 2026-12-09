/**
 * Módulo 4 — Levantamiento manual ergonómico + persona tendida (posible desmayo/caída).
 *
 * PoseLandmarker (BlazePose, 33 puntos) + geometría en PÍXELES (los ángulos en coordenadas
 * normalizadas se deforman con la relación de aspecto):
 *  - Flexión de tronco: ángulo cadera→hombro respecto a la vertical (0° erguido, 90° horizontal).
 *  - Ángulo de rodilla: cadera–rodilla–tobillo (180° pierna recta).
 *  - Levantamiento de riesgo: manos a la altura de las rodillas o más abajo + tronco flexionado
 *    > flexion_max con rodillas casi rectas (agacharse doblando rodillas = técnica correcta).
 *  - Persona tendida: eje del tronco casi horizontal, cabeza a la altura de la cadera, caja más
 *    ancha que alta y poco movimiento durante `tendido_segundos` → alerta CRÍTICA.
 *    Agacharse/ponerse en cuclillas NO cumple (tronco vertical o cabeza muy por encima de la cadera).
 */
import type { ModuleConfigs } from '../config/schema';
import type { Annotation, EventCandidate, Landmark, NormBox, VisionModuleDef } from '../core/types';
import { angleFromVertical, boxCenter, dist, jointAngle, mid, px } from '../geometry/geometry';
import { POSE, POSE_EDGES } from '../inference/mediapipe';
import { round, SubjectTracker } from './shared';

type Cfg = ModuleConfigs['ergonomia'];
const VIS = 0.45;

interface Metrics {
  flexion: number;
  rodilla: number | null;
  manosBajas: boolean;
  cabezaNivelCadera: boolean;
  aspecto: number;
}

const visible = (l: Landmark | undefined) => !!l && (l.visibility ?? 1) >= VIS;

function metrics(lms: Landmark[], W: number, H: number, box: NormBox): Metrics | null {
  const L = (i: number) => lms[i];
  if (!(visible(L(POSE.lShoulder)) || visible(L(POSE.rShoulder))) || !(visible(L(POSE.lHip)) || visible(L(POSE.rHip)))) return null;
  const pick = (a: number, b: number): [number, number] => {
    const va = visible(L(a));
    const vb = visible(L(b));
    if (va && vb) return mid(px(L(a), W, H), px(L(b), W, H));
    return px(L(va ? a : b), W, H);
  };
  const sh = pick(POSE.lShoulder, POSE.rShoulder);
  const hip = pick(POSE.lHip, POSE.rHip);
  const flexion = angleFromVertical(hip, sh);
  const torsoLen = Math.hypot(sh[0] - hip[0], sh[1] - hip[1]) || 1;
  const knees: number[] = [];
  ([[POSE.lHip, POSE.lKnee, POSE.lAnkle], [POSE.rHip, POSE.rKnee, POSE.rAnkle]] as const).forEach(([h, k, a]) => {
    if (visible(L(h)) && visible(L(k)) && visible(L(a))) {
      const ang = jointAngle(px(L(h), W, H), px(L(k), W, H), px(L(a), W, H));
      if (Number.isFinite(ang)) knees.push(ang);
    }
  });
  const rodilla = knees.length ? knees.reduce((x, y) => x + y, 0) / knees.length : null;
  const kneeY = [L(POSE.lKnee), L(POSE.rKnee)].filter(visible).map((l) => l!.y * H);
  const wristY = [L(POSE.lWrist), L(POSE.rWrist)].filter(visible).map((l) => l!.y * H);
  const manosBajas = !!kneeY.length && !!wristY.length && Math.max(...wristY) >= Math.min(...kneeY) - torsoLen * 0.25;
  const head = visible(L(POSE.nose)) ? px(L(POSE.nose), W, H) : null;
  const cabezaNivelCadera = head ? Math.abs(head[1] - hip[1]) < torsoLen * 0.45 : false;
  const bw = (box[2] - box[0]) * W;
  const bh = (box[3] - box[1]) * H;
  return { flexion, rodilla, manosBajas, cabezaNivelCadera, aspecto: bh > 0 ? bw / bh : 0 };
}

export const ergonomiaModule: VisionModuleDef<Cfg> = {
  id: 'ergonomia',
  title: 'Ergonomía y persona tendida',
  short: 'Ergonomía',
  description: 'Postura al levantar carga y persona echada (posible desmayo o caída).',
  requirements: { pose: true },
  geometry: ['zonas'],
  create({ config, capabilities }) {
    const warnings: string[] = [];
    if (!capabilities.pose) warnings.push('PoseLandmarker no disponible en este dispositivo: el módulo no puede evaluar posturas.');
    const tracker = new SubjectTracker({ minHits: 1, maxLostMs: 4000 });
    const history = new Map<number, { t: number; c: [number, number] }[]>();
    const counters = { levantamientos_correctos: 0 };
    const lastGood = new Map<number, number>();

    return {
      warnings,
      request: () => ({ pose: true }),
      process({ inference, now, width: W, height: H }) {
        const poses = inference.poses ?? [];
        const tracked = tracker.update(
          poses.map((p, i) => ({ box: p.box, score: Math.max(0.6, p.score), classId: i, label: 'pose', model: 'pose' })),
          now,
        );
        const annotations: Annotation[] = [];
        const candidates: EventCandidate[] = [];
        let tendidos = 0;
        tracked.forEach((t) => {
          const pose = poses[t.classId];
          if (!pose) return;
          const m = metrics(pose.landmarks, W, H, t.box);
          const pts = pose.landmarks.map((l) => ((l.visibility ?? 1) >= VIS ? ([l.x, l.y] as [number, number]) : null));
          if (!m) {
            annotations.push({ kind: 'skeleton', points: pts, edges: POSE_EDGES, tone: 'neutral' });
            return;
          }
          // movimiento del centro en los últimos 3 s (para "tendido sin moverse")
          const h = history.get(t.trackId) ?? [];
          h.push({ t: now, c: boxCenter(t.box) });
          while (h.length && now - h[0].t > 3000) h.shift();
          history.set(t.trackId, h);
          const motion = h.length > 1 ? dist(h[0].c, h[h.length - 1].c) : 0;

          // tronco respecto a la horizontal: 0 = acostado, 90 = de pie
          const torsoToHorizontal = 90 - Math.min(90, m.flexion > 90 ? 180 - m.flexion : m.flexion);
          const lying =
            torsoToHorizontal <= config.tendido_angulo_deg && m.cabezaNivelCadera && m.aspecto >= 1.05 && motion < 0.08;
          let tone: Annotation['tone'] = 'ok';
          let label = `#${t.trackId} tronco ${Math.round(m.flexion)}°`;

          if (lying) {
            tendidos += 1;
            tone = 'alert';
            label = `#${t.trackId} TENDIDO`;
            candidates.push({
              eventType: 'persona_tendida',
              subject: `t${t.trackId}`,
              severity: 'critical',
              confidence: round(pose.score, 3),
              message: `Persona #${t.trackId} tendida en el piso (posible desmayo o caída)`,
              trackId: t.trackId,
              metadata: {
                angulo_tronco_horizontal: round(torsoToHorizontal, 1),
                aspecto_caja: round(m.aspecto, 2),
                movimiento_3s: round(motion, 3),
                segundos_requeridos: config.tendido_segundos,
              },
              highlight: [{ kind: 'box', box: t.box, tone: 'alert', thick: true, label: 'PERSONA TENDIDA' }],
              evidence: 'frame',
              confirm: { minMs: config.tendido_segundos * 1000, minFrames: 3, graceMs: 1500 },
              cooldown: { subjectMs: config.cooldown_s * 1000, cameraMs: 60_000 },
            });
          } else if (m.manosBajas && m.flexion >= config.flexion_max_deg) {
            const rodillaRecta = m.rodilla === null || m.rodilla >= config.rodilla_recta_deg;
            if (rodillaRecta) {
              tone = 'warn';
              label = `#${t.trackId} espalda ${Math.round(m.flexion)}° rodillas ${m.rodilla ? Math.round(m.rodilla) : '?'}°`;
              const critical = m.flexion >= config.flexion_critica_deg;
              candidates.push({
                eventType: 'levantamiento_riesgo',
                subject: `t${t.trackId}`,
                severity: critical ? 'high' : 'medium',
                confidence: round(pose.score, 3),
                message: `Levantamiento con espalda flexionada ${Math.round(m.flexion)}° y rodillas rectas (#${t.trackId})`,
                trackId: t.trackId,
                metadata: {
                  flexion_tronco_deg: round(m.flexion, 1),
                  angulo_rodilla_deg: m.rodilla === null ? null : round(m.rodilla, 1),
                  manos_bajo_rodilla: m.manosBajas,
                  umbral_flexion: config.flexion_max_deg,
                },
                highlight: [
                  { kind: 'skeleton', points: pts, edges: POSE_EDGES, tone: 'alert' },
                  { kind: 'box', box: t.box, tone: 'warn', label: `espalda ${Math.round(m.flexion)}°` },
                ],
                evidence: 'frame',
                confirm: { minMs: config.confirm_levantamiento_ms, minFrames: 2, graceMs: 600 },
                cooldown: { subjectMs: config.cooldown_s * 1000, cameraMs: 15_000 },
              });
            } else if ((lastGood.get(t.trackId) ?? 0) < now - 5000) {
              // agachado con rodillas flexionadas: técnica correcta (solo estadística)
              lastGood.set(t.trackId, now);
              counters.levantamientos_correctos += 1;
              label = `#${t.trackId} técnica correcta`;
            }
          }
          annotations.push({ kind: 'skeleton', points: pts, edges: POSE_EDGES, tone });
          annotations.push({ kind: 'box', box: t.box, tone, label });
        });
        const alive = tracker.alive();
        [...history.keys()].forEach((k) => !alive.has(k) && history.delete(k));
        return {
          annotations,
          candidates,
          summary: { personas: tracked.length, tendidos, ...counters },
        };
      },
      dispose() {
        history.clear();
      },
    };
  },
};
