/**
 * Módulo 6 — Auditoría de pasillos limpios y zonas libres (pasillos, rutas, extintores).
 *
 * Dos métodos que se complementan, ambos con TIEMPO DE PERMANENCIA antes de alertar:
 *  A) Detector: pallets, transpaletas, cajas u objetos (modelo "obstaculos" o el general) cuya
 *     caja cae en la zona y que están QUIETOS (no un objeto que pasa en un montacargas).
 *  B) Referencia (OpenCV): se guarda una foto de la zona LIMPIA; si una fracción de la zona cambia
 *     respecto a esa foto (absdiff + umbral + apertura) de forma sostenida, hay algo detenido.
 *     Se excluyen las personas (alguien caminando no es obstrucción).
 */
import type { ModuleConfigs } from '../config/schema';
import { visionDb } from '../core/db';
import type { Annotation, EventCandidate, ImageZone, NormBox, NormPoint, VisionModuleDef } from '../core/types';
import { compressCanvas } from '../engine/evidence';
import { boxCenter, boxPolygonOverlap, dist } from '../geometry/geometry';
import { changedFraction, grayNormalized, loadOpenCV, polygonMask, type CV } from '../inference/opencv';
import { es, hasDetector, matchLabels, round, SubjectTracker, zoneAnnotations, zonesOf } from './shared';

type Cfg = ModuleConfigs['pasillos'];
const REF_EVERY_MS = 1000;
const REF_MISMATCH = 'La referencia se tomó con otro encuadre/orientación: vuelve a guardarla.';

const eventTypeFor = (z: ImageZone) =>
  z.tipo === 'extintor' ? 'obstruccion_extintor' : z.tipo === 'pasillo' ? 'obstruccion_pasillo' : 'obstruccion_zona';

async function loadReference(cv: CV, cameraId: string) {
  const rec = await visionDb.referencias.get(cameraId);
  if (!rec) return null;
  const bmp = await createImageBitmap(rec.image);
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')?.drawImage(bmp, 0, 0);
  bmp.close();
  return { mat: grayNormalized(cv, c), created: rec.created_at };
}

export const pasillosModule: VisionModuleDef<Cfg> = {
  id: 'pasillos',
  title: 'Pasillos y zonas libres',
  short: 'Pasillos',
  description: 'Pallets, transpaletas u objetos detenidos en pasillos, rutas o extintores.',
  requirements: { detectors: ['obstaculos', 'general'], opencv: true },
  geometry: ['zonas'],
  async create({ config, camera, capabilities }) {
    const warnings: string[] = [];
    const zones = zonesOf(camera, ['pasillo', 'extintor', 'restringida', 'carga', 'acceso']);
    if (!zones.length) warnings.push('Dibuja al menos una zona (pasillo / extintor) sobre la imagen para auditar.');
    const own = hasDetector(capabilities, 'obstaculos');
    const model = own ? 'obstaculos' : 'general';
    const labels = matchLabels(capabilities.detectors[model]?.labels ?? [], config.clases_obstaculo);
    if (config.usar_detector && !own) warnings.push('Sin modelo "obstaculos": el detector general solo reconoce algunos objetos (maletas, sillas, motos…).');

    let cv: CV | null = null;
    let ref: { mat: { delete(): void }; created: string } | null = null;
    const masks = new Map<string, { delete(): void }>();
    if (config.usar_referencia) {
      try {
        cv = await loadOpenCV();
        ref = await loadReference(cv, camera.id);
        if (!ref) warnings.push('Falta la foto de referencia de la zona LIMPIA: pulsa "Guardar referencia" con el pasillo despejado.');
      } catch (err) {
        warnings.push(`OpenCV no disponible (${(err as Error).message}): solo se usa el detector.`);
      }
    }
    let captureRef = false;
    let lastRef = 0;
    const refFraction = new Map<string, number>();
    const tracker = new SubjectTracker({ minHits: 2, maxLostMs: 6000 });
    const hist = new Map<number, { t: number; c: NormPoint }[]>();

    const freeMasks = () => {
      masks.forEach((m) => m.delete());
      masks.clear();
    };

    return {
      warnings,
      request: () => ({ detectors: config.usar_detector || ref ? [...new Set([model, 'general'])] : ['general'] }),
      async process({ inference, now, wallClock, canvas }) {
        const annotations: Annotation[] = zoneAnnotations(zones, 'info');
        const candidates: EventCandidate[] = [];
        const persons = (inference.detections.general ?? []).filter((d) => d.label === 'person');
        persons.forEach((p) => annotations.push({ kind: 'box', box: p.box, tone: 'neutral', label: 'persona' }));

        // --- B) Referencia: guardar / comparar
        if (captureRef && cv) {
          captureRef = false;
          const blob = await compressCanvas(canvas, 'image/jpeg', 0.85);
          await visionDb.referencias.put({
            camera_id: camera.id,
            image: blob,
            width: canvas.width,
            height: canvas.height,
            created_at: new Date(wallClock).toISOString(),
          });
          ref?.mat.delete();
          freeMasks();
          ref = { mat: grayNormalized(cv, canvas), created: new Date(wallClock).toISOString() };
        }
        if (cv && ref && zones.length && now - lastRef >= REF_EVERY_MS) {
          lastRef = now;
          const cur = grayNormalized(cv, canvas);
          const refMat = ref.mat as unknown as { rows: number; cols: number };
          if (cur.rows !== refMat.rows || cur.cols !== refMat.cols) {
            cur.delete();
            refFraction.clear();
            return { annotations, candidates, summary: { zonas: zones.length, referencia: ref.created, ocupacion: {}, aviso: REF_MISMATCH } };
          }
          try {
            const exclude: NormBox[] = persons.map((p) => p.box);
            zones.forEach((z) => {
              if (exclude.length) {
                // con personas en cuadro la máscara las excluye: se arma solo para este frame
                const tmp = polygonMask(cv, cur, z.puntos, exclude);
                try {
                  refFraction.set(z.id, changedFraction(cv, cur, ref!.mat, tmp));
                } finally {
                  tmp.delete();
                }
                return;
              }
              let mask = masks.get(z.id);
              if (!mask) {
                mask = polygonMask(cv, cur, z.puntos) as { delete(): void };
                masks.set(z.id, mask);
              }
              refFraction.set(z.id, changedFraction(cv, cur, ref!.mat, mask));
            });
          } finally {
            cur.delete();
          }
        }
        zones.forEach((z) => {
          const f = refFraction.get(z.id);
          if (f === undefined || !ref) return;
          const occupied = f >= config.umbral_ocupacion;
          annotations.push({
            kind: 'text',
            at: z.puntos[0],
            text: `${z.nombre}: ${Math.round(f * 100)} % cambiado`,
            tone: occupied ? 'warn' : 'ok',
          });
          if (occupied) {
            candidates.push({
              eventType: eventTypeFor(z),
              subject: `${z.id}-ref`,
              severity: z.tipo === 'extintor' ? 'high' : 'medium',
              confidence: round(Math.min(1, f / Math.max(0.01, config.umbral_ocupacion * 2)), 3),
              message: `${z.nombre}: obstruida (${Math.round(f * 100)} % de la zona distinta a la referencia)`,
              zoneId: z.id,
              metadata: {
                metodo: 'referencia',
                fraccion_cambiada: round(f, 3),
                umbral: config.umbral_ocupacion,
                zona: z.nombre,
                tipo_zona: z.tipo,
                referencia: ref.created,
                permanencia_s: config.permanencia_s,
              },
              highlight: [{ kind: 'polygon', points: z.puntos, tone: 'alert', fill: true, label: `${z.nombre}: OBSTRUIDA` }],
              evidence: 'frame',
              confirm: { minMs: config.permanencia_s * 1000, minFrames: 3, graceMs: 4000 },
              cooldown: { subjectMs: config.cooldown_s * 1000 },
            });
          }
        });

        // --- A) Detector: objetos quietos dentro de la zona
        if (config.usar_detector) {
          const objs = (inference.detections[model] ?? []).filter((d) => labels.has(d.label));
          const tracked = tracker.update(objs, now, (d) => d.classId);
          tracked.forEach((o) => {
            const h = hist.get(o.trackId) ?? [];
            h.push({ t: now, c: boxCenter(o.box) });
            while (h.length && now - h[0].t > 5000) h.shift();
            hist.set(o.trackId, h);
            const still = h.length >= 2 && dist(h[0].c, h[h.length - 1].c) <= config.movimiento_max;
            const z = zones.find((zz) => boxPolygonOverlap(o.box, zz.puntos) >= 0.3);
            annotations.push({
              kind: 'box',
              box: o.box,
              tone: z ? (still ? 'alert' : 'warn') : 'info',
              label: `${es(o.label)} #${o.trackId}${z ? (still ? ' detenido' : ' en zona') : ''}`,
            });
            if (z && still) {
              candidates.push({
                eventType: eventTypeFor(z),
                subject: `${z.id}-t${o.trackId}`,
                severity: z.tipo === 'extintor' ? 'high' : 'medium',
                confidence: round(o.score, 3),
                message: `${es(o.label)} detenido en ${z.nombre}`,
                trackId: o.trackId,
                zoneId: z.id,
                metadata: {
                  metodo: 'detector',
                  objeto: o.label,
                  zona: z.nombre,
                  tipo_zona: z.tipo,
                  box: o.box.map((v) => round(v, 4)),
                  permanencia_s: config.permanencia_s,
                },
                highlight: [
                  { kind: 'polygon', points: z.puntos, tone: 'alert', fill: true, label: z.nombre },
                  { kind: 'box', box: o.box, tone: 'alert', thick: true, label: `${es(o.label)} detenido` },
                ],
                evidence: 'frame',
                confirm: { minMs: config.permanencia_s * 1000, minFrames: 3, graceMs: 5000 },
                cooldown: { subjectMs: config.cooldown_s * 1000 },
              });
            }
          });
          const alive = tracker.alive();
          [...hist.keys()].forEach((k) => !alive.has(k) && hist.delete(k));
        }
        return {
          annotations,
          candidates,
          summary: {
            zonas: zones.length,
            referencia: ref ? ref.created : null,
            ocupacion: Object.fromEntries(zones.map((z) => [z.nombre, refFraction.has(z.id) ? round(refFraction.get(z.id)!, 2) : null])),
          },
        };
      },
      async command(name) {
        if (name === 'guardar_referencia') {
          if (!cv) cv = await loadOpenCV();
          captureRef = true;
        }
        if (name === 'borrar_referencia') {
          await visionDb.referencias.delete(camera.id);
          ref?.mat.delete();
          ref = null;
          refFraction.clear();
          freeMasks();
        }
      },
      dispose() {
        ref?.mat.delete();
        ref = null;
        freeMasks();
        hist.clear();
      },
    };
  },
};
