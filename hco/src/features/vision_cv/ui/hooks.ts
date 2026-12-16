/** Hooks de datos para las pantallas de Visión (Supabase en vivo + Dexie local). */
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { visionDb } from '../core/db';
import { supabase } from '../core/legacy';
import type { EventModuleId, Severity } from '../core/types';
import { liveState, type CameraLiveState } from '../engine/heartbeat';
import { syncService, type SyncState } from '../sync/syncService';

export interface RemoteEvent {
  id: string;
  module: EventModuleId;
  event_type: string;
  severity: Severity;
  camera_id: string;
  location_label: string | null;
  zone_id: string | null;
  track_id: number | null;
  confidence: number | null;
  count_delta: number;
  message: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  image_url: string | null;
  drive_url: string | null;
  estado: string;
  device_id: string | null;
}

export const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
};

/** Fecha local de hoy como YYYY-MM-DD (el formato de <input type="date">). */
export const localDateKey = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** Inicio (incluido) y fin (excluido) de un día local YYYY-MM-DD. */
export const dayRange = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  const from = new Date(y, m - 1, d);
  const to = new Date(y, m - 1, d + 1);
  return { since: from.toISOString(), until: to.toISOString(), sinceMs: from.getTime(), untilMs: to.getTime() };
};

/** Fecha local de hoy; cambia sola al pasar la medianoche. */
export function useToday() {
  const [today, setToday] = useState(() => localDateKey());
  useEffect(() => {
    const t = setInterval(() => setToday(localDateKey()), 15_000);
    return () => clearInterval(t);
  }, []);
  return today;
}

const COLS =
  'id, module, event_type, severity, camera_id, location_label, zone_id, track_id, confidence, count_delta, message, metadata, created_at, image_url, drive_url, estado, device_id';

let channelSeq = 0;

/** Eventos de Supabase de un módulo desde `since` (y antes de `until`, si se indica), con altas en tiempo real. */
export function useRemoteEvents(module: EventModuleId, since: string, limit = 500, until?: string) {
  const [rows, setRows] = useState<RemoteEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    let query = supabase.from('vision_eventos').select(COLS).eq('module', module).gte('created_at', since);
    if (until) query = query.lt('created_at', until);
    query
      .order('created_at', { ascending: false })
      .limit(limit)
      .then(({ data, error: e }) => {
        if (!alive) return;
        setLoading(false);
        if (e) {
          setError(
            ['42P01', 'PGRST205'].includes(String(e.code))
              ? 'Falta ejecutar supabase/sql/vision_cv.sql en Supabase.'
              : `No se pudo cargar: ${e.message}`,
          );
          return;
        }
        setError(null);
        setRows((data ?? []) as RemoteEvent[]);
      });
    const ch = supabase
      .channel(`vcv-${module}-${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'vision_eventos', filter: `module=eq.${module}` },
        (payload) => {
          const row = (payload.new ?? {}) as RemoteEvent;
          if (!row.id || row.created_at < since || (until && row.created_at >= until)) return;
          setRows((prev) => {
            const map = new Map(prev.map((r) => [r.id, r]));
            map.set(row.id, { ...map.get(row.id), ...row });
            return [...map.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
          });
        },
      )
      .subscribe();
    return () => {
      alive = false;
      supabase.removeChannel(ch);
    };
  }, [module, since, until, limit, tick]);

  return { rows, error, loading, reload: () => setTick((t) => t + 1), setRows };
}

/** Eventos locales (Dexie) de un módulo, más recientes primero; `range` (ms) solo aplica con módulo. */
export function useLocalEvents(module: EventModuleId | null, limit = 100, range?: { from: number; to: number }) {
  const from = range?.from ?? 0;
  const to = range?.to ?? Number.MAX_SAFE_INTEGER;
  return useLiveQuery(
    () =>
      module
        ? visionDb.eventos.where('[module+created_ms]').between([module, from], [module, to]).reverse().limit(limit).toArray()
        : visionDb.eventos.orderBy('created_ms').reverse().limit(limit).toArray(),
    [module, limit, from, to],
    [],
  );
}

export function useSyncCounts() {
  return useLiveQuery(
    async () => {
      const [pending, syncing, error] = await Promise.all([
        visionDb.eventos.where('sync_status').equals('pending').count(),
        visionDb.eventos.where('sync_status').equals('syncing').count(),
        visionDb.eventos.where('sync_status').equals('error').count(),
      ]);
      return { pending, syncing, error };
    },
    [],
    { pending: 0, syncing: 0, error: 0 },
  );
}

export function useSyncState(): SyncState {
  const [s, setS] = useState(syncService.snapshot);
  useEffect(() => syncService.subscribe(setS), []);
  return s;
}

export interface CameraLive {
  camera_id: string;
  module: string | null;
  estado: string;
  ultima_senal: string;
  fps: number | null;
  pendientes: number | null;
  bateria: number | null;
  cargando: boolean | null;
  throttle: string | null;
  device_id: string | null;
  live: CameraLiveState;
}

/** Estado en vivo de todas las cámaras (Supabase + latidos locales), recalculado cada 15 s. */
export function useCameraStatuses() {
  const [remote, setRemote] = useState<CameraLive[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const local = useLiveQuery(() => visionDb.camaras_estado.toArray(), [], []);
  const seq = useRef(0);

  useEffect(() => {
    let alive = true;
    const load = () =>
      supabase
        .from('vision_camaras')
        .select('camera_id, module, estado, ultima_senal, fps, pendientes, bateria, cargando, throttle, device_id')
        .then(({ data }) => alive && data && setRemote(data as CameraLive[]));
    load();
    const ch = supabase
      .channel(`vcv-cams-${++seq.current}-${++channelSeq}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vision_camaras' }, () => load())
      .subscribe();
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      alive = false;
      clearInterval(t);
      supabase.removeChannel(ch);
    };
  }, []);

  return useMemo(() => {
    const map = new Map<string, CameraLive>();
    [...remote, ...(local as unknown as CameraLive[])].forEach((r) => {
      const prev = map.get(r.camera_id);
      if (!prev || prev.ultima_senal < r.ultima_senal) map.set(r.camera_id, r);
    });
    const out = new Map<string, CameraLive>();
    map.forEach((r, k) => out.set(k, { ...r, live: liveState(r, now) }));
    return out;
  }, [remote, local, now]);
}

/** URL temporal para mostrar un Blob (se libera al desmontar). */
export function useObjectUrl(blob: Blob | null | undefined) {
  // Se crea y libera dentro del mismo efecto: con useMemo + cleanup, el doble montaje de
  // StrictMode liberaba la URL y la miniatura quedaba rota.
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

/** Miniatura de una foto de Drive (misma lógica que Anomalías: lh3 con ancho). */
export function driveImageUrl(idOrUrl: string | null | undefined, ancho = 400): string | null {
  const s = String(idOrUrl || '');
  if (!s) return null;
  const m = s.match(/\/d\/([a-zA-Z0-9_-]+)/) || s.match(/[?&]id=([a-zA-Z0-9_-]+)/) || (/^[a-zA-Z0-9_-]{20,}$/.test(s) ? [s, s] : null);
  return m ? `https://lh3.googleusercontent.com/d/${m[1]}=w${ancho}` : s;
}

export function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}
