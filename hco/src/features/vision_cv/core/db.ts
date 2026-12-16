/**
 * Base local (IndexedDB vía Dexie) de Visión por Computadora.
 *
 * Es una base APARTE de HCO_OfflineDB: así las versiones de esquema de visión no chocan con las
 * del resto de la app y se puede limpiar sin tocar nada más.
 *
 * Todo evento confirmado se escribe aquí PRIMERO (con su imagen como Blob comprimido) y luego el
 * SyncService lo sube a Drive y Supabase. Si se cierra la app o se apaga el celular, no se pierde.
 */
import Dexie, { type Table } from 'dexie';
import type {
  CameraStatusRecord,
  CooldownRecord,
  ReferenceImageRecord,
  VisionEventRecord,
} from './types';

export interface ConfigCacheRecord {
  id: string; // 'principal'
  config: unknown;
  updated_at: string;
  origin: 'remote' | 'local';
  dirty: boolean; // cambios locales aún no subidos a Supabase
}

/** Vector del rostro de un empleado, calculado en este equipo desde `empleados.foto_url`. */
export interface RostroEmpleado {
  id: string; // empleados.id
  nombre: string;
  cargo: string | null;
  area: string | null;
  foto_url: string; // si cambia, se recalcula
  version: number;
  /** ok | invalida (la foto no sirve) | error (no se pudo leer: se reintenta al abrir) */
  estado: 'ok' | 'invalida' | 'error';
  motivo: string | null;
  descriptores: Float32Array[];
}

export interface KvRecord {
  key: string;
  value: unknown;
}

export class VisionDb extends Dexie {
  eventos!: Table<VisionEventRecord, string>;
  camaras_estado!: Table<CameraStatusRecord, string>;
  cooldowns!: Table<CooldownRecord, string>;
  referencias!: Table<ReferenceImageRecord, string>;
  config!: Table<ConfigCacheRecord, string>;
  kv!: Table<KvRecord, string>;
  rostros!: Table<RostroEmpleado, string>;

  constructor() {
    super('HCO_VisionCV');
    this.version(1).stores({
      // [sync_status+next_attempt_at] → el worker toma solo lo que ya toca reintentar
      eventos:
        'id, sync_status, [sync_status+next_attempt_at], module, camera_id, created_ms, [module+created_ms], event_type',
      camaras_estado: 'camera_id',
      cooldowns: 'key, until',
      referencias: 'camera_id',
      config: 'id',
      kv: 'key',
    });
    this.version(2).stores({ rostros: 'id' });
  }
}

export const visionDb = new VisionDb();

/** Pide almacenamiento persistente (el navegador no borra IndexedDB por falta de espacio). */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage?.persisted && (await navigator.storage.persisted())) return true;
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

/** Identificador estable de este dispositivo (para saber qué celular capturó cada evento). */
export function getDeviceId(): string {
  const KEY = 'vision-cv-device-id';
  try {
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = `dev-${crypto.randomUUID().slice(0, 8)}`;
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return 'dev-desconocido';
  }
}

/**
 * Limpieza: los eventos ya sincronizados conservan su fila (para el historial local) pero
 * liberan la imagen pasado 1 día; las filas sincronizadas se borran pasado `keepDays`.
 * Nunca toca lo pendiente.
 */
export async function pruneLocal(keepDays: number): Promise<{ purgedImages: number; deleted: number }> {
  const now = Date.now();
  const dayAgo = now - 24 * 3600 * 1000;
  const limit = now - keepDays * 24 * 3600 * 1000;
  let purgedImages = 0;
  let deleted = 0;
  await visionDb.transaction('rw', visionDb.eventos, async () => {
    deleted = await visionDb.eventos
      .where('created_ms')
      .below(limit)
      .filter((e) => e.sync_status === 'synced')
      .delete();
    purgedImages = await visionDb.eventos
      .where('created_ms')
      .below(dayAgo)
      .filter((e) => e.sync_status === 'synced' && !!e.image)
      .modify({ image: null, image_purged: true });
  });
  await visionDb.cooldowns.where('until').below(now).delete();
  return { purgedImages, deleted };
}
