/**
 * Configuración de Visión: Supabase (vision_config, una fila 'principal' + historial) con copia en
 * Dexie. Igual que Almacén 3D: si no hay red o falta la tabla, todo sigue con la copia local y
 * los cambios quedan marcados "dirty" para subirse cuando se pueda.
 */
import { useEffect, useState } from 'react';
import { visionDb } from '../core/db';
import { supabase } from '../core/legacy';
import { normalizeSiteConfig, type SiteConfig } from './schema';

const ID = 'principal';
const TABLE = 'vision_config';
const HISTORY = 'vision_config_historial';

export interface LoadedConfig {
  config: SiteConfig;
  origin: 'remote' | 'local' | 'default';
  warnings: string[];
  dirty: boolean;
  updatedAt: string | null;
}

async function readLocal() {
  try {
    return await visionDb.config.get(ID);
  } catch {
    return undefined;
  }
}

export async function loadVisionConfig(): Promise<LoadedConfig> {
  const local = await readLocal();
  const warnings: string[] = [];
  // Cambios locales sin subir mandan sobre la nube (se reintenta subirlos)
  if (local?.dirty) {
    const n = normalizeSiteConfig(local.config);
    void pushDirty();
    return { config: n.config, origin: 'local', warnings: n.warnings, dirty: true, updatedAt: local.updated_at };
  }
  try {
    const { data, error } = await supabase.from(TABLE).select('config, actualizado_en').eq('id', ID).maybeSingle();
    if (error) throw error;
    if (data?.config) {
      const n = normalizeSiteConfig(data.config);
      await visionDb.config.put({ id: ID, config: data.config, updated_at: data.actualizado_en, origin: 'remote', dirty: false });
      return { config: n.config, origin: 'remote', warnings: n.warnings, dirty: false, updatedAt: data.actualizado_en };
    }
  } catch (e) {
    warnings.push(`No se pudo leer la configuración de Supabase (${(e as Error).message || e}). Se usa la copia local.`);
  }
  if (local) {
    const n = normalizeSiteConfig(local.config);
    return { config: n.config, origin: 'local', warnings: [...warnings, ...n.warnings], dirty: false, updatedAt: local.updated_at };
  }
  return { config: normalizeSiteConfig({}).config, origin: 'default', warnings, dirty: false, updatedAt: null };
}

async function upsertRemote(config: SiteConfig, nota: string | null) {
  let {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) ({ data: { session } } = await supabase.auth.refreshSession());
  if (!session) throw new Error('Sin sesión de Supabase: vuelve a iniciar sesión.');
  const fila = { id: ID, config, actualizado_por: session.user.id, actualizado_en: new Date().toISOString() };
  const { error } = await supabase.from(TABLE).upsert(fila);
  if (error) throw error;
  await supabase.from(HISTORY).insert({ config_id: ID, config, nota, actualizado_por: session.user.id });
  return fila.actualizado_en;
}

/** Guarda SIEMPRE en local y luego intenta Supabase. */
export async function saveVisionConfig(config: SiteConfig, nota: string | null = null): Promise<{ ok: boolean; aviso?: string }> {
  const now = new Date().toISOString();
  await visionDb.config.put({ id: ID, config, updated_at: now, origin: 'local', dirty: true });
  notify();
  try {
    const at = await upsertRemote(config, nota);
    await visionDb.config.put({ id: ID, config, updated_at: at, origin: 'remote', dirty: false });
    notify();
    return { ok: true };
  } catch (e) {
    return { ok: false, aviso: `Guardado en este dispositivo; se subirá a Supabase al volver la conexión (${(e as Error).message || e}).` };
  }
}

let pushing = false;
export async function pushDirty() {
  if (pushing || !navigator.onLine) return;
  pushing = true;
  try {
    const local = await readLocal();
    if (!local?.dirty) return;
    const n = normalizeSiteConfig(local.config);
    const at = await upsertRemote(n.config, 'sincronización diferida');
    await visionDb.config.put({ id: ID, config: n.config, updated_at: at, origin: 'remote', dirty: false });
    notify();
  } catch {
    /* se reintenta en el próximo evento online */
  } finally {
    pushing = false;
  }
}

if (typeof window !== 'undefined') window.addEventListener('online', () => void pushDirty());

// ------------------------------------------------------------------ Hook React
const subs = new Set<() => void>();
const notify = () => subs.forEach((s) => s());

export function useVisionConfig() {
  const [state, setState] = useState<LoadedConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      loadVisionConfig()
        .then((c) => alive && setState(c))
        .catch((e) => alive && setError((e as Error).message));
    load();
    subs.add(load);
    return () => {
      alive = false;
      subs.delete(load);
    };
  }, []);
  return { loaded: state, error, reload: notify };
}

/** Cámara elegida en ESTE dispositivo (cada celular actúa como una cámara). */
export const LOCAL_CAMERA_KEY = 'vision-cv-camara-local';
export const readLocalCameraId = () => {
  try {
    return localStorage.getItem(LOCAL_CAMERA_KEY);
  } catch {
    return null;
  }
};
export const writeLocalCameraId = (id: string) => {
  try {
    localStorage.setItem(LOCAL_CAMERA_KEY, id);
  } catch {
    /* modo privado */
  }
};
