/**
 * Módulo 8 — Uso de celular en zonas operativas.
 *
 * 1) onnxruntime-web: detección de "cell phone" (COCO) y personas en cada frame.
 * 2) Solo si hay un celular a la vista se activan (para ahorrar batería) HandLandmarker y
 *    FaceLandmarker de MediaPipe:
 *      - celular EN LA MANO: algún punto de una mano cerca de la caja del celular;
 *      - MIRANDO el celular: cabeza inclinada hacia abajo y celular bajo la nariz, dentro del ancho de la cara.
 * 3) Se asigna a la persona cuya caja contiene el celular; confirmación temporal + cooldown.
 */
import type { ModuleConfigs } from '../config/schema';
import type { Annotation, EventCandidate, FaceResult, HandResult, NormBox, VisionModuleDef } from '../core/types';
import { boxCenter, boxContains, boxDiag, boxFeet, dist, expandBox } from '../geometry/geometry';
import { faceMetrics } from './faceMetrics';
import { round, SubjectTracker, zoneAnnotations, zoneAt, zonesOf } from './shared';

type Cfg = ModuleConfigs['celular'];
const PHONE = 'cell phone';

function inHand(phone: NormBox, hands: HandResult[]): boolean {
  const near = expandBox(phone, 0.6);
  return hands.some((h) => h.landmarks.some((l) => boxContains(near, [l.x, l.y])));
}

function lookingAt(phone: NormBox, faces: FaceResult[], W: number, H: number): boolean {
  const pc = boxCenter(phone);
  return faces.some((f) => {
    const m = faceMetrics(f, W, H);
    if (!m) return false;
    const nose = f.landmarks[1];
    const fw = f.box[2] - f.box[0];
    const below = pc[1] > nose.y;
    const aligned = Math.abs(pc[0] - nose.x) < fw * 1.6;
    const near = dist(pc, [nose.x, nose.y]) < boxDiag(f.box) * 4;
    // índice de cabeceo > 0.55 ≈ cabeza inclinada hacia abajo (sin línea base, umbral conservador)
    return below && aligned && near && m.pitch > 0.55;
  });
}

export const celularModule: VisionModuleDef<Cfg> = {
  id: 'celular',
  title: 'Uso de celular en zona operativa',
  short: 'Celular',
  description: 'Celular en mano o mirado por la persona, con confirmación temporal.',
  requirements: { detectors: ['general'], hands: true, face: true },
  geometry: ['zonas'],
  create({ config, camera, capabilities }) {
    const warnings: string[] = [];
    if (config.requiere_mano_o_cabeza && !capabilities.hands && !capabilities.face) {
      warnings.push('MediaPipe (manos/rostro) no disponible: se usará solo el detector de celular con mayor confirmación.');
    }
    const zones = config.solo_zonas_operativas ? zonesOf(camera, ['operativa', 'restringida', 'carga']) : [];
    if (config.solo_zonas_operativas && !zones.length) warnings.push('"Solo zonas operativas" activo pero no hay zonas dibujadas: se evalúa todo el cuadro.');
    const tracker = new SubjectTracker({ minHits: 2, maxLostMs: 3000 });
    let phoneSeenAt = -Infinity;
    const mpAvailable = capabilities.hands || capabilities.face;

    return {
      warnings,
      request: (now) => {
        // MediaPipe solo cuando hubo un celular en los últimos 2 s
        const active = now - phoneSeenAt < 2000;
        return { detectors: ['general'], hands: active && capabilities.hands, face: active && capabilities.face };
      },
      process({ inference, now, width: W, height: H }) {
        const general = inference.detections.general ?? [];
        const phones = general.filter((d) => d.label === PHONE && d.score >= config.umbral);
        const persons = tracker.update(general.filter((d) => d.label === 'person'), now);
        if (phones.length) phoneSeenAt = now;
        const hands = inference.hands ?? [];
        const faces = inference.faces ?? [];
        const annotations: Annotation[] = zoneAnnotations(zones, 'neutral');
        const candidates: EventCandidate[] = [];
        hands.forEach((h) => annotations.push({ kind: 'points', points: h.landmarks.map((l) => [l.x, l.y]), tone: 'info', radius: 2 }));

        phones.forEach((ph, i) => {
          const c = boxCenter(ph.box);
          const owner = persons.find((p) => boxContains(expandBox(p.box, 0.15), c)) ?? null;
          const zone = zones.length && owner ? zoneAt(zones, boxFeet(owner.box)) : null;
          if (zones.length && owner && !zone) return; // fuera de zona operativa
          const hand = hands.length ? inHand(ph.box, hands) : false;
          const look = faces.length ? lookingAt(ph.box, faces, W, H) : false;
          const evidenceOk = !config.requiere_mano_o_cabeza || hand || look || !mpAvailable;
          const conf = Math.min(1, ph.score * 0.55 + (hand ? 0.3 : 0) + (look ? 0.2 : 0));
          annotations.push({
            kind: 'box',
            box: ph.box,
            tone: evidenceOk ? 'alert' : 'warn',
            label: `celular${hand ? ' en mano' : ''}${look ? ' · mirando' : ''}`,
          });
          if (owner) annotations.push({ kind: 'box', box: owner.box, tone: evidenceOk ? 'warn' : 'neutral', label: `#${owner.trackId}` });
          if (!evidenceOk) return;
          const subject = owner ? `t${owner.trackId}` : `ph${i}`;
          // sin MediaPipe se exige el doble de tiempo (menos evidencia → más confirmación)
          const minMs = !mpAvailable && config.requiere_mano_o_cabeza ? config.confirm_ms * 2 : config.confirm_ms;
          candidates.push({
            eventType: 'uso_celular',
            subject,
            severity: 'medium',
            confidence: round(conf, 3),
            message: `Uso de celular${owner ? ` (persona #${owner.trackId})` : ''}${hand ? ', en la mano' : ''}${look ? ', mirándolo' : ''}`,
            trackId: owner?.trackId ?? null,
            zoneId: zone?.id ?? null,
            metadata: {
              score_celular: round(ph.score, 3),
              en_mano: hand,
              mirando: look,
              mediapipe: mpAvailable,
              zona: zone?.nombre ?? null,
              box: ph.box.map((v) => round(v, 4)),
            },
            highlight: [
              { kind: 'box', box: ph.box, tone: 'alert', thick: true, label: 'CELULAR' },
              ...(owner ? [{ kind: 'box' as const, box: owner.box, tone: 'alert' as const, label: `#${owner.trackId}` }] : []),
            ],
            evidence: 'frame',
            confirm: { minMs, minFrames: 3, graceMs: 1200 },
            cooldown: { subjectMs: config.cooldown_persona_s * 1000, cameraMs: config.cooldown_camara_s * 1000 },
          });
        });
        return {
          annotations,
          candidates,
          summary: { personas: persons.length, celulares: phones.length, manos: hands.length, rostros: faces.length },
        };
      },
      dispose() {},
    };
  },
};
