import { supabase } from '../config/supabaseClient';

// =========================================================================
// AMIGO SECRETO (ver supabase/sql/amigo_secreto.sql)
// Todo pasa por funciones SQL: el rol, la puerta y el sorteo se validan en el servidor.
// La tabla de asignaciones no se puede leer desde aquí: cada quien recibe solo la suya.
// =========================================================================

/** Tablas que se escuchan en tiempo real (las asignaciones NUNCA van aquí). */
export const TABLAS_AMIGO_SECRETO = ['amigo_secreto_salas', 'amigo_secreto_participantes'];

const llamar = async (funcion, parametros) => {
  const { data, error } = await supabase.rpc(funcion, parametros);
  if (!error) return data;
  if (error.code === 'PGRST202') {
    throw new Error('Falta ejecutar supabase/sql/amigo_secreto.sql en Supabase.');
  }
  throw new Error(error.message || 'No se pudo conectar con el servidor.');
};

/** { yo, minimo, es_superadmin, sala, participantes, mi_amigo } (mi_amigo solo si ya lo reveló). */
export const obtenerEstadoSala = () => llamar('amigo_secreto_estado');
export const entrarSala = () => llamar('amigo_secreto_entrar');
/** Sin id: sale uno mismo. Con id: el SUPERADMIN retira a esa persona. */
export const salirSala = (empleadoId = null) => llamar('amigo_secreto_salir', { p_empleado_id: empleadoId });
export const revelarAmigo = () => llamar('amigo_secreto_revelar');

// Solo SUPERADMIN
export const cerrarPuerta = () => llamar('amigo_secreto_cerrar');
export const reabrirPuerta = () => llamar('amigo_secreto_reabrir');
export const abrirSalaNueva = () => llamar('amigo_secreto_nueva_sala');
/** [{ empleado_id, nombre, cargo, falta: 'entrar' | 'escoger' }] */
export const obtenerFaltantes = async () => (await llamar('amigo_secreto_faltantes')) || [];
