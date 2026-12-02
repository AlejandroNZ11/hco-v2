import { supabase } from '../config/supabaseClient';

// =========================================================================
// VERSIONES DE IT (Instructivos de Trabajo)
// Tablas: versiones_it, versiones_it_historial (ver supabase/sql/versiones_it.sql)
// =========================================================================

const TABLA = 'versiones_it';
const TABLA_HIST = 'versiones_it_historial';

/** Lista completa de IT (la tabla es pequeña: lista maestra). */
export const obtenerVersionesIt = async () => {
  const { data, error } = await supabase
    .from(TABLA)
    .select('*')
    .order('codigo', { ascending: true });
  if (error) {
    console.error('Error obteniendo versiones IT:', error);
    throw error;
  }
  return data || [];
};

export const crearVersionIt = async (payload) => {
  const { data, error } = await supabase.from(TABLA).insert([payload]).select().single();
  if (error) throw error;

  // La versión inicial queda registrada en el historial
  if (data?.version_vigente) {
    await supabase.from(TABLA_HIST).insert([{
      it_id: data.id,
      version: data.version_vigente,
      fecha_version: data.fecha_ultima_version,
      fecha_revision: data.fecha_ultima_revision,
      motivo_cambio: 'Registro inicial',
      enlace_documento: data.enlace_documento || null,
      usuario_registra: payload.usuario_registra || null,
    }]);
  }
  return data;
};

export const actualizarVersionIt = async (id, payload) => {
  const { data, error } = await supabase.from(TABLA).update(payload).eq('id', id).select().single();
  if (error) throw error;
  return data;
};

export const cambiarEstadoIt = (id, payload) => actualizarVersionIt(id, payload);

/** Historial de versiones de una IT (más reciente primero). */
export const obtenerHistorialIt = async (itId) => {
  const { data, error } = await supabase
    .from(TABLA_HIST)
    .select('*')
    .eq('it_id', itId)
    .order('fecha_version', { ascending: false, nullsFirst: false })
    .order('fecha_registro', { ascending: false });
  if (error) throw error;
  return data || [];
};

/**
 * Publica una nueva versión:
 *  - fecha_anterior_version ← fecha_ultima_version actual
 *  - version_vigente / fecha_ultima_version ← la nueva
 *  - se agrega la fila al historial
 */
export const publicarNuevaVersion = async (it, nueva, usuario) => {
  const ahora = new Date().toISOString();
  const cambios = {
    version_vigente: nueva.version,
    fecha_anterior_version: it.fecha_ultima_version || null,
    fecha_ultima_version: nueva.fecha_version,
    fecha_ultima_revision: nueva.fecha_revision || nueva.fecha_version,
    usuario_actualiza: usuario,
    fecha_actualiza: ahora,
  };
  if (nueva.enlace_documento) cambios.enlace_documento = nueva.enlace_documento;

  const actualizado = await actualizarVersionIt(it.id, cambios);

  const { error } = await supabase.from(TABLA_HIST).insert([{
    it_id: it.id,
    version: nueva.version,
    fecha_version: nueva.fecha_version,
    fecha_revision: cambios.fecha_ultima_revision,
    motivo_cambio: nueva.motivo_cambio || null,
    enlace_documento: nueva.enlace_documento || null,
    usuario_registra: usuario,
  }]);
  if (error) throw error;
  return actualizado;
};

/** Registra una revisión sin cambio de versión (reinicia el aging). */
export const registrarRevisionSinCambio = async (it, fechaRevision, comentario, usuario) => {
  const actualizado = await actualizarVersionIt(it.id, {
    fecha_ultima_revision: fechaRevision,
    usuario_actualiza: usuario,
    fecha_actualiza: new Date().toISOString(),
  });
  const { error } = await supabase.from(TABLA_HIST).insert([{
    it_id: it.id,
    version: it.version_vigente || '-',
    fecha_version: it.fecha_ultima_version || null,
    fecha_revision: fechaRevision,
    motivo_cambio: `Revisión sin cambio de versión${comentario ? `: ${comentario}` : ''}`,
    usuario_registra: usuario,
  }]);
  if (error) throw error;
  return actualizado;
};

/**
 * Importa filas del Excel: actualiza por código si ya existe, si no la crea.
 * Devuelve { creadas, actualizadas }.
 */
export const importarVersionesIt = async (filas, existentes, usuario) => {
  const porCodigo = new Map(existentes.map((e) => [String(e.codigo).toUpperCase().trim(), e]));
  const ahora = new Date().toISOString();
  const nuevas = [];
  let actualizadas = 0;

  for (const fila of filas) {
    const previo = porCodigo.get(fila.codigo.toUpperCase());
    if (previo) {
      await actualizarVersionIt(previo.id, { ...fila, usuario_actualiza: usuario, fecha_actualiza: ahora });
      actualizadas += 1;
    } else {
      nuevas.push({ ...fila, usuario_registra: usuario, fecha_registro: ahora });
    }
  }

  if (nuevas.length) {
    const { data, error } = await supabase.from(TABLA).insert(nuevas).select();
    if (error) throw error;
    const hist = (data || [])
      .filter((d) => d.version_vigente)
      .map((d) => ({
        it_id: d.id,
        version: d.version_vigente,
        fecha_version: d.fecha_ultima_version,
        fecha_revision: d.fecha_ultima_revision,
        motivo_cambio: 'Carga inicial (lista maestra)',
        usuario_registra: usuario,
      }));
    if (hist.length) await supabase.from(TABLA_HIST).insert(hist);
  }

  return { creadas: nuevas.length, actualizadas };
};
