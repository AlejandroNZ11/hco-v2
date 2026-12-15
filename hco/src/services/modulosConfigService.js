import { supabase } from '../config/supabaseClient';

// =========================================================================
// CONFIGURACIÓN DE MÓDULOS DEL MENÚ (ver supabase/sql/modulos_config.sql)
// Forma en la app: { [moduloId]: { activo, inicio: 'HH:MM' | null, fin: 'HH:MM' | null } }
// Un módulo sin entrada está activo y todo el día.
// =========================================================================

export const TABLA_MODULOS_CONFIG = 'modulos_config';

const CLAVE_CACHE = 'hco_modulos_config';
const SIN_SQL = ['42P01', 'PGRST202', 'PGRST205']; // la tabla o la función aún no existen

const aError = (error) =>
  new Error(
    SIN_SQL.includes(error.code)
      ? 'Falta ejecutar supabase/sql/modulos_config.sql en Supabase.'
      : error.message || 'No se pudo conectar con el servidor.'
  );

const aHora = (valor) => (valor ? String(valor).slice(0, 5) : null);

/** Devuelve una copia de `config` con esas filas de la tabla aplicadas. */
export const aplicarFilas = (config, filas) => {
  const copia = { ...config };
  filas.forEach((f) => {
    copia[f.modulo_id] = { activo: f.activo, inicio: aHora(f.hora_inicio), fin: aHora(f.hora_fin) };
  });
  return copia;
};

export const obtenerModulosConfig = async () => {
  const { data, error } = await supabase
    .from(TABLA_MODULOS_CONFIG)
    .select('modulo_id, activo, hora_inicio, hora_fin');
  if (error) throw aError(error);
  return aplicarFilas({}, data);
};

/** Guarda solo los módulos de `cambios` (misma forma que la configuración). Devuelve sus filas. */
export const guardarModulosConfig = async (cambios) => {
  const { data, error } = await supabase.rpc('modulos_config_guardar', {
    p_cambios: Object.entries(cambios).map(([id, c]) => ({
      modulo_id: id,
      activo: c.activo,
      hora_inicio: c.inicio,
      hora_fin: c.fin,
    })),
  });
  if (error) throw aError(error);
  return data;
};

// Última configuración conocida: el menú la usa al instante y cuando no hay internet
export const leerCacheModulosConfig = () => {
  try {
    const guardado = JSON.parse(localStorage.getItem(CLAVE_CACHE));
    return guardado && typeof guardado === 'object' ? guardado : {};
  } catch {
    return {};
  }
};

export const guardarCacheModulosConfig = (config) => {
  try {
    localStorage.setItem(CLAVE_CACHE, JSON.stringify(config));
  } catch {
    // almacenamiento lleno o bloqueado: la caché es opcional
  }
};
