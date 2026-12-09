/**
 * Latido de cámara: cada ~30 s publica en Supabase (vision_camaras) y en Dexie el estado de esta
 * cámara (online, FPS, ms de inferencia, eventos pendientes, batería). El panel de aforo y la
 * vista 3D lo usan para saber qué cámaras están vivas. Sin red, queda solo en Dexie.
 */
import { getDeviceId, visionDb } from '../core/db';
import { supabase } from '../core/legacy';
import type { CameraStatusRecord, ModuleId } from '../core/types';

export const HEARTBEAT_MS = 30_000;
/** una cámara sin latido por más de esto se considera caída */
export const STALE_MS = 90_000;

export async function publishCameraStatus(s: Omit<CameraStatusRecord, 'ultima_senal' | 'device_id'>) {
  const rec: CameraStatusRecord = { ...s, ultima_senal: new Date().toISOString(), device_id: getDeviceId() };
  await visionDb.camaras_estado.put(rec).catch(() => undefined);
  if (!navigator.onLine) return;
  try {
    const { data } = await supabase.auth.getSession();
    if (!data?.session) return;
    await supabase.from('vision_camaras').upsert({
      camera_id: rec.camera_id,
      module: rec.module,
      estado: rec.estado,
      fps: rec.fps,
      ms_inferencia: rec.ms_inferencia,
      pendientes: rec.pendientes,
      bateria: rec.bateria,
      cargando: rec.cargando,
      throttle: rec.throttle,
      mensaje: rec.mensaje,
      device_id: rec.device_id,
      ultima_senal: rec.ultima_senal,
      registrado_por: data.session.user.id,
    });
  } catch {
    /* el latido es "best effort": no detiene la captura */
  }
}

export type CameraLiveState = 'online' | 'stale' | 'offline' | 'paused' | 'error';

export function liveState(row: { estado: string; ultima_senal: string } | undefined, now = Date.now()): CameraLiveState {
  if (!row) return 'offline';
  const age = now - new Date(row.ultima_senal).getTime();
  if (row.estado === 'offline') return 'offline';
  if (age > STALE_MS * 3) return 'offline';
  if (age > STALE_MS) return 'stale';
  return row.estado as CameraLiveState;
}

export const moduleOf = (m: string | null): ModuleId | null => (m ? (m as ModuleId) : null);
