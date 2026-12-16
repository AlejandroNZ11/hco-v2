/**
 * Sincronización asíncrona Dexie → Google Drive → Supabase.
 *
 * Para cada evento pendiente (en orden de antigüedad):
 *   1. Si tiene imagen y aún no tiene drive_file_id → sube a Drive con la Edge Function
 *      `subir-drive` (destino "vision_ia" → carpeta de Visión IA).
 *   2. Inserta la fila en `vision_eventos` con upsert idempotente (el id es del dispositivo,
 *      reintentar no duplica). Si Drive viene fallando varias veces, el evento se inserta igual
 *      (metadata.image_pending = true) para que se vea en el panel, y la foto se adjunta después.
 *   3. Si la fila ya estaba y faltaba la foto → RPC vision_evento_adjuntar_foto.
 *   4. Marca 'synced'.
 *
 * Errores:
 *   - red / 5xx / Drive caído → reintento con backoff exponencial + jitter (tope 10 min);
 *   - sesión vencida / RLS → la cola se PAUSA (sin gastar intentos) hasta que la sesión cambie;
 *   - datos inválidos (22xxx/23xxx) → 'error' permanente (reintento manual desde el panel).
 *
 * Solo una pestaña sincroniza a la vez (Web Locks API).
 */
import { visionDb } from '../core/db';
import { supabase, subirImagenDrive } from '../core/legacy';
import type { VisionEventRecord } from '../core/types';
import { blobToDataUrl, extFromMime } from '../engine/evidence';

export const DRIVE_DESTINO = 'vision_ia';
const TABLE = 'vision_eventos';
const BATCH = 10;
const TICK_MS = 15_000;
const MAX_BACKOFF_MS = 10 * 60_000;
/** tras N fallos de Drive se inserta el evento sin foto y la foto se adjunta luego */
const DRIVE_FAILS_BEFORE_PARTIAL = 3;
const LOCK_NAME = 'hco-vision-cv-sync';

export interface SyncState {
  running: boolean;
  paused: 'auth' | 'offline' | null;
  lastError: string | null;
  lastSyncAt: number | null;
  lastBatch: number;
}

type ErrKind = 'auth' | 'permanent' | 'transient' | 'setup';

interface ClassifiedError {
  kind: ErrKind;
  message: string;
}

function classify(err: unknown, where: 'drive' | 'supabase'): ClassifiedError {
  const e = err as { message?: string; code?: string; status?: number };
  const msg = String(e?.message || err || 'Error desconocido');
  const code = String(e?.code || '');
  const low = msg.toLowerCase();
  if (e?.status === 401 || e?.status === 403 || ['42501', 'PGRST301', 'PGRST302'].includes(code) || low.includes('sesión venció')) {
    return { kind: 'auth', message: msg };
  }
  if (where === 'drive' && low.includes('destino inválido')) {
    return {
      kind: 'setup',
      message: 'La función subir-drive aún no conoce el destino "vision_ia": despliega la Edge Function actualizada.',
    };
  }
  if (where === 'drive' && low.includes('file not found')) {
    return {
      kind: 'setup',
      message:
        'Drive no encuentra la carpeta de evidencias: compártela (Editor) con la cuenta de Google que usa subir-drive, o define el secreto DRIVE_FOLDER_VISION_IA con otra carpeta.',
    };
  }
  if (where === 'drive' && (low.includes('imagen inválida') || low.includes('demasiado grande'))) {
    return { kind: 'permanent', message: msg };
  }
  if (['42P01', 'PGRST205', 'PGRST202', '42883'].includes(code)) {
    return { kind: 'setup', message: 'Falta ejecutar supabase/sql/vision_cv.sql en Supabase.' };
  }
  if (code === '23514' && low.includes('vision_eventos_module_chk')) {
    return { kind: 'setup', message: 'Falta ejecutar supabase/sql/vision_personal.sql en Supabase.' };
  }
  if (/^(22|23)/.test(code) || code === 'PGRST204') return { kind: 'permanent', message: msg };
  return { kind: 'transient', message: msg };
}

const backoff = (retry: number, setup = false) => {
  const base = setup ? 5 * 60_000 : Math.min(MAX_BACKOFF_MS, 2000 * 2 ** Math.min(retry, 9));
  return base + Math.random() * Math.min(5000, base * 0.2);
};

const lh3 = (id: string) => `https://lh3.googleusercontent.com/d/${id}`;
const driveIdFromUrl = (url: string) => url.match(/\/d\/([a-zA-Z0-9_-]+)/)?.[1] ?? null;

function remoteRow(r: VisionEventRecord, uid: string, imageDiscarded = false) {
  const imagePending = !imageDiscarded && !!r.image && !r.drive_file_id;
  return {
    id: r.id,
    module: r.module,
    event_type: r.event_type,
    severity: r.severity,
    camera_id: r.camera_id,
    location_label: r.location_label,
    zone_id: r.zone_id,
    track_id: r.track_id,
    confidence: Number.isFinite(r.confidence) ? Math.round(r.confidence * 1000) / 1000 : null,
    count_delta: r.count_delta,
    message: r.message,
    metadata: imagePending
      ? { ...r.metadata, image_pending: true }
      : imageDiscarded
        ? { ...r.metadata, image_failed: true }
        : r.metadata,
    created_at: r.created_at,
    drive_file_id: r.drive_file_id,
    drive_url: r.drive_url,
    image_url: r.drive_file_id ? lh3(r.drive_file_id) : null,
    device_id: r.device_id,
    engine: r.engine,
    registrado_por: uid,
  };
}

class SyncService {
  private state: SyncState = { running: false, paused: null, lastError: null, lastSyncAt: null, lastBatch: 0 };
  private listeners = new Set<(s: SyncState) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  private again = false;
  private started = false;
  private authSub: { unsubscribe(): void } | null = null;

  subscribe(fn: (s: SyncState) => void) {
    this.listeners.add(fn);
    fn(this.state);
    return () => {
      this.listeners.delete(fn);
    };
  }

  get snapshot() {
    return this.state;
  }

  private set(p: Partial<SyncState>) {
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l(this.state));
  }

  /** Arranca el servicio (idempotente). */
  async start() {
    if (this.started) return;
    this.started = true;
    // Registros que quedaron "syncing" por una pestaña que se cerró a mitad de camino
    await visionDb.eventos
      .where('sync_status')
      .equals('syncing')
      .modify({ sync_status: 'pending', next_attempt_at: Date.now() })
      .catch(() => undefined);
    window.addEventListener('online', this.kick);
    document.addEventListener('visibilitychange', this.onVisible);
    const { data } = supabase.auth.onAuthStateChange((evt) => {
      if (['SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'].includes(evt) && this.state.paused === 'auth') {
        this.set({ paused: null });
        setTimeout(this.kick, 0); // fuera del callback de auth (evita bloquear su lock)
      }
    });
    this.authSub = data?.subscription ?? null;
    this.timer = setInterval(this.kick, TICK_MS);
    this.kick();
  }

  stop() {
    if (!this.started) return;
    this.started = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    window.removeEventListener('online', this.kick);
    document.removeEventListener('visibilitychange', this.onVisible);
    this.authSub?.unsubscribe();
  }

  private onVisible = () => {
    if (document.visibilityState === 'visible') this.kick();
  };

  /** Pide una pasada de sincronización (se puede llamar muchas veces). */
  kick = () => {
    if (this.busy) {
      this.again = true;
      return;
    }
    void this.run();
  };

  /** Reintento manual de un evento en error (o de todos). */
  async retry(id?: string) {
    const now = Date.now();
    const q = id ? visionDb.eventos.where('id').equals(id) : visionDb.eventos.where('sync_status').equals('error');
    await q.modify({ sync_status: 'pending', next_attempt_at: now, error_permanent: false, last_error: null });
    if (this.state.paused === 'auth') this.set({ paused: null });
    this.kick();
  }

  private async run() {
    if (!navigator.onLine) {
      this.set({ paused: 'offline' });
      return;
    }
    if (this.state.paused === 'offline') this.set({ paused: null });
    if (this.state.paused === 'auth') return;
    this.busy = true;
    try {
      const work = () => this.drain();
      const locks = (navigator as Navigator & { locks?: LockManager }).locks;
      if (locks?.request) {
        await locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
          if (lock) await work(); // otra pestaña ya sincroniza → no hacer nada
        });
      } else {
        await work();
      }
    } catch (err) {
      this.set({ lastError: (err as Error).message || String(err) });
    } finally {
      this.busy = false;
      this.set({ running: false });
      if (this.again) {
        this.again = false;
        setTimeout(this.kick, 250);
      }
    }
  }

  private async drain() {
    this.set({ running: true });
    let total = 0;
    for (;;) {
      const now = Date.now();
      const due = await visionDb.eventos
        .where('[sync_status+next_attempt_at]')
        .between(['pending', 0], ['pending', now], true, true)
        .limit(BATCH)
        .toArray();
      // Errores transitorios agotados: siguen reintentando, pero más espaciado
      if (due.length < BATCH) {
        const errs = await visionDb.eventos
          .where('[sync_status+next_attempt_at]')
          .between(['error', 0], ['error', now], true, true)
          .filter((e) => !e.error_permanent)
          .limit(BATCH - due.length)
          .toArray();
        due.push(...errs);
      }
      if (!due.length) break;
      due.sort((a, b) => a.created_ms - b.created_ms);
      for (const rec of due) {
        const ok = await this.syncOne(rec);
        if (ok === 'stop') return;
        if (ok) total += 1;
      }
      if (!navigator.onLine) break;
    }
    if (total) this.set({ lastSyncAt: Date.now(), lastBatch: total, lastError: null });
  }

  /** @returns true si quedó sincronizado, false si se reprogramó, 'stop' si hay que pausar todo */
  private async syncOne(rec: VisionEventRecord): Promise<boolean | 'stop'> {
    await visionDb.eventos.update(rec.id, { sync_status: 'syncing' });
    const r = { ...rec };
    try {
      const { data: s } = await supabase.auth.getSession();
      let uid = s?.session?.user?.id ?? null;
      if (!uid) {
        const { data: ref } = await supabase.auth.refreshSession();
        uid = ref?.session?.user?.id ?? null;
      }
      if (!uid) throw Object.assign(new Error('Sin sesión de Supabase: vuelve a iniciar sesión'), { status: 401 });

      // 1) Foto a Drive
      let driveError: ClassifiedError | null = null;
      if (r.image && !r.drive_file_id) {
        try {
          const dataUrl = await blobToDataUrl(r.image);
          const name = r.image_name || `${r.module}_${r.camera_id}_${r.id.slice(0, 8)}.${extFromMime(r.image_mime)}`;
          // En reintentos se borra un posible archivo homónimo de un intento anterior que sí subió
          const url = await subirImagenDrive(dataUrl, name, {
            destino: DRIVE_DESTINO,
            anterior: r.retry_count > 0 ? 'borrar' : undefined,
            publico: true,
          });
          const id = driveIdFromUrl(url);
          if (!id) throw new Error('Drive no devolvió el ID del archivo');
          r.drive_file_id = id;
          r.drive_url = url;
          await visionDb.eventos.update(r.id, { drive_file_id: id, drive_url: url });
        } catch (err) {
          driveError = classify(err, 'drive');
          if (driveError.kind === 'auth') throw err;
        }
      }

      // 2) Fila en Supabase
      const canInsertPartial = !driveError || driveError.kind === 'permanent' || r.retry_count + 1 >= DRIVE_FAILS_BEFORE_PARTIAL;
      if (!r.remote_inserted && canInsertPartial) {
        const { error, status } = await supabase
          .from(TABLE)
          .upsert(remoteRow(r, uid, driveError?.kind === 'permanent'), { onConflict: 'id', ignoreDuplicates: true });
        if (error) throw Object.assign(error, { status });
        r.remote_inserted = true;
        r.remote_image_linked = !!r.drive_file_id || !r.image;
        await visionDb.eventos.update(r.id, {
          remote_inserted: true,
          remote_image_linked: r.remote_image_linked,
        });
      }

      // 3) Foto que llegó después de insertar la fila
      if (r.remote_inserted && r.drive_file_id && !r.remote_image_linked) {
        const { error, status } = await supabase.rpc('vision_evento_adjuntar_foto', {
          p_id: r.id,
          p_drive_file_id: r.drive_file_id,
          p_drive_url: r.drive_url,
          p_image_url: lh3(r.drive_file_id),
        });
        if (error) throw Object.assign(error, { status });
        r.remote_image_linked = true;
        await visionDb.eventos.update(r.id, { remote_image_linked: true });
      }

      if (driveError && driveError.kind !== 'permanent') {
        // La fila puede estar arriba, pero la foto no: se reintenta solo la foto
        return this.reschedule(r, driveError);
      }
      const done = r.remote_inserted && (r.remote_image_linked || !r.image || driveError?.kind === 'permanent');
      if (!done) return this.reschedule(r, { kind: 'transient', message: 'Pendiente' });
      await visionDb.eventos.update(r.id, {
        sync_status: 'synced',
        synced_at: new Date().toISOString(),
        last_error: driveError ? `Foto descartada: ${driveError.message}` : null,
        next_attempt_at: Number.MAX_SAFE_INTEGER,
      });
      return true;
    } catch (err) {
      const c = classify(err, 'supabase');
      if (c.kind === 'auth') {
        // No se consume un intento: el problema es la sesión, no el evento
        await visionDb.eventos.update(r.id, { sync_status: 'pending', next_attempt_at: Date.now(), last_error: c.message });
        this.set({ paused: 'auth', lastError: c.message });
        return 'stop';
      }
      if (!navigator.onLine) {
        await visionDb.eventos.update(r.id, { sync_status: 'pending', next_attempt_at: Date.now() + 5000 });
        this.set({ paused: 'offline' });
        return 'stop';
      }
      return this.reschedule(r, c);
    }
  }

  private async reschedule(r: VisionEventRecord, c: ClassifiedError): Promise<false> {
    const retry = r.retry_count + 1;
    const permanent = c.kind === 'permanent';
    const status = permanent || retry >= 8 ? 'error' : 'pending';
    await visionDb.eventos.update(r.id, {
      sync_status: status,
      retry_count: retry,
      last_error: c.message,
      error_permanent: permanent,
      next_attempt_at: permanent ? Number.MAX_SAFE_INTEGER : Date.now() + backoff(retry, c.kind === 'setup'),
    });
    this.set({ lastError: c.message });
    return false;
  }
}

export const syncService = new SyncService();

/** Arranca la sincronización solo si hay algo pendiente (para llamarlo al abrir la app). */
export async function startVisionSyncIfPending() {
  try {
    const n = await visionDb.eventos.where('sync_status').anyOf('pending', 'syncing', 'error').count();
    if (n > 0) await syncService.start();
  } catch {
    /* IndexedDB no disponible (modo privado antiguo) */
  }
}
