/**
 * Módulo 9 — Fatiga y atención del operador (cámara frente al operador: montacargas, puesto fijo).
 *
 * FaceLandmarker con blendshapes:
 *  - Microsueño: ojos cerrados de forma continua ≥ ojos_cerrados_ms (un parpadeo normal dura
 *    100–400 ms, por eso la tolerancia de huecos es mínima).
 *  - Somnolencia (PERCLOS): % del tiempo con ojos cerrados en la ventana > perclos_umbral.
 *  - Bostezo sostenido: jawOpen > bostezo_umbral durante bostezo_ms; varios bostezos en
 *    `bostezos_ventana_min` → fatiga.
 *  - Cabeceo: la cabeza cae hacia abajo respecto a la línea base durante cabeceo_ms.
 *  - Mirada desviada: giro de cabeza respecto a la línea base durante giro_ms.
 * La línea base (postura neutra) se aprende sola en los primeros segundos; se puede recalibrar.
 */
import type { ModuleConfigs } from '../config/schema';
import type { Annotation, EventCandidate, FaceResult, VisionModuleDef } from '../core/types';
import { boxArea } from '../geometry/geometry';
import { FaceBaseline, faceMetrics } from './faceMetrics';
import { round } from './shared';

type Cfg = ModuleConfigs['fatiga'];

export const fatigaModule: VisionModuleDef<Cfg> = {
  id: 'fatiga',
  title: 'Fatiga y atención del operador',
  short: 'Fatiga',
  description: 'Microsueño, PERCLOS, bostezos, cabeceo y mirada desviada.',
  requirements: { face: true },
  geometry: [],
  create({ config, capabilities }) {
    const warnings: string[] = [];
    if (!capabilities.face) warnings.push('FaceLandmarker no disponible en este dispositivo: el módulo no puede evaluar fatiga.');
    const baseline = new FaceBaseline(25);
    const eyeHist: { t: number; closed: boolean }[] = [];
    const yawns: number[] = [];
    let yawnStart: number | null = null;
    let yawnCounted = false;
    let lastFaceAt = performance.now();
    let blinks = 0;
    let wasClosed = false;

    return {
      warnings,
      request: () => ({ face: true }),
      process({ inference, now, wallClock, width: W, height: H }) {
        const faces = inference.faces ?? [];
        const annotations: Annotation[] = [];
        const candidates: EventCandidate[] = [];
        // El operador = el rostro más grande (el más cercano a la cámara)
        const face: FaceResult | undefined = [...faces].sort((a, b) => boxArea(b.box) - boxArea(a.box))[0];
        const m = face ? faceMetrics(face, W, H) : null;

        if (!face || !m) {
          if (config.ausencia_s > 0 && now - lastFaceAt > config.ausencia_s * 1000) {
            candidates.push({
              eventType: 'operador_ausente',
              subject: 'op',
              severity: 'low',
              confidence: 0.6,
              message: `Sin operador frente a la cámara por más de ${config.ausencia_s} s`,
              metadata: { segundos: Math.round((now - lastFaceAt) / 1000) },
              evidence: 'frame',
              cooldown: { subjectMs: config.cooldown_s * 1000 },
            });
          }
          annotations.push({ kind: 'text', at: [0.02, 0.06], text: 'Sin rostro', tone: 'neutral' });
          return { annotations, candidates, summary: { rostro: false, calibracion: round(baseline.progress, 2) } };
        }
        lastFaceAt = now;
        baseline.feed(m);
        const base = baseline.current;
        const closed = m.eyesClosed >= config.umbral_ojo;
        if (closed && !wasClosed) blinks += 1;
        wasClosed = closed;

        // ventana PERCLOS
        eyeHist.push({ t: now, closed });
        while (eyeHist.length && now - eyeHist[0].t > config.perclos_ventana_s * 1000) eyeHist.shift();
        const span = eyeHist.length > 1 ? eyeHist[eyeHist.length - 1].t - eyeHist[0].t : 0;
        const perclos = eyeHist.length ? eyeHist.filter((e) => e.closed).length / eyeHist.length : 0;
        const perclosValid = span >= config.perclos_ventana_s * 1000 * 0.6;

        // bostezos
        const yawning = m.jawOpen >= config.bostezo_umbral;
        if (yawning) {
          yawnStart ??= now;
          if (!yawnCounted && now - yawnStart >= config.bostezo_ms) {
            yawnCounted = true;
            yawns.push(wallClock);
          }
        } else {
          yawnStart = null;
          yawnCounted = false;
        }
        while (yawns.length && wallClock - yawns[0] > config.bostezos_ventana_min * 60_000) yawns.shift();

        const dPitch = base ? m.pitch - base.pitch : 0;
        const dYaw = base ? m.yaw - base.yaw : 0;
        const nodding = !!base && dPitch >= config.cabeceo_umbral;
        const away = !!base && Math.abs(dYaw) >= config.giro_umbral;
        const common = {
          ojos: round(m.eyesClosed, 2),
          boca: round(m.jawOpen, 2),
          giro: round(dYaw, 3),
          cabeceo: round(dPitch, 3),
          perclos: round(perclos, 3),
          bostezos_ventana: yawns.length,
          linea_base: base ? { giro: round(base.yaw, 3), cabeceo: round(base.pitch, 3) } : null,
        };
        const hl = (label: string): Annotation[] => [{ kind: 'box', box: face.box, tone: 'alert', thick: true, label }];
        const cd = { subjectMs: config.cooldown_s * 1000 };

        if (closed) {
          candidates.push({
            eventType: 'microsueno',
            subject: 'op',
            severity: 'critical',
            confidence: round(m.eyesClosed, 3),
            message: `Ojos cerrados más de ${(config.ojos_cerrados_ms / 1000).toFixed(1)} s (posible microsueño)`,
            metadata: { ...common, umbral_ms: config.ojos_cerrados_ms },
            highlight: hl('OJOS CERRADOS'),
            evidence: 'frame',
            // un parpadeo reabre los ojos: tolerancia de huecos casi nula
            confirm: { minMs: config.ojos_cerrados_ms, minFrames: 2, graceMs: 250 },
            cooldown: cd,
          });
        }
        if (perclosValid && perclos >= config.perclos_umbral) {
          candidates.push({
            eventType: 'somnolencia',
            subject: 'op',
            severity: 'high',
            confidence: round(perclos, 3),
            message: `Ojos cerrados el ${Math.round(perclos * 100)} % del último ${config.perclos_ventana_s} s (PERCLOS)`,
            metadata: { ...common, ventana_s: config.perclos_ventana_s },
            highlight: hl(`PERCLOS ${Math.round(perclos * 100)}%`),
            evidence: 'frame',
            confirm: { minMs: 3000, minFrames: 3, graceMs: 1500 },
            cooldown: { subjectMs: Math.max(cd.subjectMs, config.perclos_ventana_s * 1000) },
          });
        }
        if (yawning) {
          candidates.push({
            eventType: 'bostezo',
            subject: 'op',
            severity: 'low',
            confidence: round(m.jawOpen, 3),
            message: 'Bostezo sostenido',
            metadata: { ...common },
            highlight: hl('BOSTEZO'),
            evidence: 'frame',
            confirm: { minMs: config.bostezo_ms, minFrames: 2, graceMs: 500 },
            cooldown: { subjectMs: Math.min(cd.subjectMs, 30_000) },
          });
        }
        if (yawns.length >= config.bostezos_alerta) {
          candidates.push({
            eventType: 'fatiga_bostezos',
            subject: 'op',
            severity: 'high',
            confidence: 0.8,
            message: `${yawns.length} bostezos en ${config.bostezos_ventana_min} min`,
            metadata: { ...common },
            highlight: hl('FATIGA'),
            evidence: 'frame',
            cooldown: { subjectMs: config.bostezos_ventana_min * 60_000 },
          });
        }
        if (nodding) {
          candidates.push({
            eventType: 'cabeceo',
            subject: 'op',
            severity: 'high',
            confidence: round(Math.min(1, dPitch / (config.cabeceo_umbral * 2)), 3),
            message: 'Cabeza caída hacia adelante (cabeceo)',
            metadata: { ...common, umbral: config.cabeceo_umbral },
            highlight: hl('CABECEO'),
            evidence: 'frame',
            confirm: { minMs: config.cabeceo_ms, minFrames: 2, graceMs: 500 },
            cooldown: cd,
          });
        }
        if (away) {
          candidates.push({
            eventType: 'mirada_desviada',
            subject: 'op',
            severity: 'medium',
            confidence: round(Math.min(1, Math.abs(dYaw) / (config.giro_umbral * 2)), 3),
            message: `Mirada desviada ${dYaw > 0 ? 'a un lado' : 'al otro lado'} por más de ${(config.giro_ms / 1000).toFixed(0)} s`,
            metadata: { ...common, umbral: config.giro_umbral },
            highlight: hl('DISTRACCIÓN'),
            evidence: 'frame',
            confirm: { minMs: config.giro_ms, minFrames: 3, graceMs: 800 },
            cooldown: cd,
          });
        }

        const tone = closed || nodding ? 'alert' : yawning || away ? 'warn' : 'ok';
        annotations.push({
          kind: 'box',
          box: face.box,
          tone,
          label: !base
            ? `calibrando ${Math.round(baseline.progress * 100)} %`
            : closed
              ? 'ojos cerrados'
              : nodding
                ? 'cabeceo'
                : away
                  ? 'mirada desviada'
                  : yawning
                    ? 'bostezo'
                    : 'atento',
        });
        annotations.push({
          kind: 'points',
          points: [33, 263, 1, 152, 13, 14].map((i) => [face.landmarks[i].x, face.landmarks[i].y] as [number, number]),
          tone: 'info',
          radius: 3,
        });
        return {
          annotations,
          candidates,
          summary: { rostro: true, calibracion: round(baseline.progress, 2), parpadeos: blinks, ...common },
        };
      },
      command(name) {
        if (name === 'recalibrar') baseline.reset();
      },
      dispose() {
        eyeHist.length = 0;
      },
    };
  },
};
