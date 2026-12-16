/**
 * Escritura offline-first de eventos: todo evento confirmado se guarda en Dexie y se avisa al
 * SyncService. También expone operaciones locales (reintentar, borrar evidencia, listar).
 */
import { getDeviceId, visionDb } from '../core/db';
import type { CameraConfig, EventCandidate, EventModuleId, ModuleId, VisionEventRecord } from '../core/types';
import { extFromMime, type EvidenceResult } from '../engine/evidence';
import { syncService } from './syncService';

const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 40);

export interface RecordEventInput {
  module: EventModuleId;
  camera: Pick<CameraConfig, 'id' | 'location_label' | 'zona_id'>;
  candidate: EventCandidate;
  evidence: EvidenceResult | null;
  wallClock: number;
  engine: 'local' | 'remote';
}

export async function recordEvent(input: RecordEventInput): Promise<VisionEventRecord> {
  const { module, camera, candidate: c, evidence, wallClock, engine } = input;
  const id = crypto.randomUUID();
  const date = new Date(wallClock);
  const rec: VisionEventRecord = {
    id,
    module,
    event_type: c.eventType,
    severity: c.severity,
    camera_id: camera.id,
    location_label: camera.location_label || null,
    zone_id: c.zoneId ?? camera.zona_id ?? null,
    track_id: c.trackId ?? null,
    confidence: Number.isFinite(c.confidence) ? c.confidence : 0,
    count_delta: c.countDelta ?? 0,
    message: c.message,
    metadata: c.metadata,
    created_at: date.toISOString(),
    created_ms: wallClock,
    image: evidence?.blob ?? null,
    image_mime: evidence?.mime ?? null,
    image_name: evidence
      ? `${module}_${safe(camera.id)}_${safe(c.eventType)}_${stamp(date)}_${id.slice(0, 8)}.${extFromMime(evidence.mime)}`
      : null,
    image_purged: false,
    drive_file_id: null,
    drive_url: null,
    sync_status: 'pending',
    retry_count: 0,
    next_attempt_at: Date.now(),
    last_error: null,
    error_permanent: false,
    remote_inserted: false,
    remote_image_linked: false,
    synced_at: null,
    device_id: getDeviceId(),
    engine,
    schema_version: 1,
  };
  try {
    await visionDb.eventos.add(rec);
  } catch (err) {
    // Cuota llena: se reintenta sin imagen (mejor el evento sin foto que perderlo)
    if ((err as { name?: string })?.name === 'QuotaExceededError' && rec.image) {
      rec.image = null;
      rec.metadata = { ...rec.metadata, image_dropped: 'quota' };
      await visionDb.eventos.add(rec);
    } else throw err;
  }
  void syncService.start().then(() => syncService.kick());
  return rec;
}

/** Evento manual (ajuste de aforo, reconciliación, inicio/fin de evacuación). Sin imagen. */
export function recordManualEvent(p: {
  module: ModuleId;
  eventType: string;
  cameraId: string;
  locationLabel?: string | null;
  zoneId?: string | null;
  countDelta?: number;
  message: string;
  metadata?: Record<string, unknown>;
  severity?: EventCandidate['severity'];
}) {
  return recordEvent({
    module: p.module,
    camera: { id: p.cameraId, location_label: p.locationLabel ?? '', zona_id: p.zoneId ?? null },
    candidate: {
      eventType: p.eventType,
      subject: 'manual',
      severity: p.severity ?? 'info',
      confidence: 1,
      message: p.message,
      metadata: { ...(p.metadata ?? {}), manual: true },
      countDelta: p.countDelta ?? 0,
      zoneId: p.zoneId ?? null,
      evidence: 'none',
    },
    evidence: null,
    wallClock: Date.now(),
    engine: 'local',
  });
}

export async function deleteLocalEvent(id: string) {
  await visionDb.eventos.delete(id);
}
