import { supabase } from '../config/supabaseClient';
import { localDb } from './localDb';

// =========================================================================
// CUMPLEAÑOS (modal de saludo)
// Lee fch_nacimiento de la tabla `empleados` y devuelve a quienes cumplen
// HOY y MAÑANA (hora de Perú). Solo empleados activos.
// =========================================================================

const ZONA_PERU = 'America/Lima';

/** { anio, mes, dia } de una fecha en hora de Perú. */
const partesFechaPeru = (fecha = new Date()) => {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_PERU, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(fecha);
  const val = (t) => Number(partes.find(p => p.type === t)?.value);
  return { anio: val('year'), mes: val('month'), dia: val('day') };
};

const esBisiesto = (anio) => (anio % 4 === 0 && anio % 100 !== 0) || anio % 400 === 0;

/** Día/mes de una fecha 'yyyy-mm-dd' (o dd/mm/yyyy). */
const extraerDiaMes = (valor) => {
  const texto = String(valor || '').trim();
  if (!texto) return null;
  let m = texto.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return { dia: Number(m[3]), mes: Number(m[2]) };
  m = texto.match(/^(\d{1,2})[/\-.](\d{1,2})/);
  if (m) return { dia: Number(m[1]), mes: Number(m[2]) };
  return null;
};

/** ¿El cumpleaños (dia/mes) cae en la fecha dada? 29-feb se celebra el 28-feb en años no bisiestos. */
const cumpleEnFecha = (cumple, { anio, mes, dia }) => {
  if (!cumple) return false;
  let { dia: d, mes: mm } = cumple;
  if (mm === 2 && d === 29 && !esBisiesto(anio)) d = 28;
  return d === dia && mm === mes;
};

/** "PEREZ GOMEZ, JUAN CARLOS" → "Juan Perez"; "JUAN PEREZ GOMEZ" → "Juan Perez". */
export const formatearNombreCumple = (nombreCompleto) => {
  const texto = String(nombreCompleto || '').trim();
  if (!texto) return 'Usuario';
  const titulo = (v) => v.toLowerCase().replace(/(^|[\s-])([a-záéíóúñü])/g, (_, s, l) => s + l.toUpperCase());
  if (texto.includes(',')) {
    const [ape = '', nom = ''] = texto.split(',');
    const apellido = ape.trim().split(/\s+/)[0] || '';
    const nombre = nom.trim().split(/\s+/)[0] || '';
    return titulo(`${nombre} ${apellido}`.trim());
  }
  const tokens = texto.split(/\s+/).filter(Boolean);
  return titulo(tokens.slice(0, 2).join(' '));
};

/** URL de Drive → imágenes embebibles (varias opciones por si una falla). */
export const fuentesFotoCumple = (url) => {
  const s = String(url || '').trim();
  if (!s) return [];
  if (s.startsWith('data:image/')) return [s];
  const m = s.match(/\/d\/([a-zA-Z0-9_-]+)/) || s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (!m) return [s];
  return [
    `https://lh3.googleusercontent.com/d/${m[1]}=w800`,
    `https://drive.google.com/thumbnail?id=${m[1]}&sz=w800`
  ];
};

const esActivo = (e) => String(e?.estado || '').trim().toLowerCase() === 'activo' && !e?.fch_salida;

/**
 * Cumpleañeros de hoy y de mañana.
 * @returns {Promise<Array<{id, nombre, nombreCorto, foto_url, cuando: 'hoy'|'manana'}>>}
 */
export const obtenerCumpleanosHoyYManana = async () => {
  let empleados = null;

  try {
    const { data, error } = await supabase
      .from('empleados')
      .select('id, nombre, foto_url, fch_nacimiento, estado, fch_salida')
      .not('fch_nacimiento', 'is', null);
    if (error) throw error;
    empleados = data;
  } catch (err) {
    // Sin internet: usamos la copia local de empleados (módulo Usuarios)
    console.warn('Cumpleaños: usando copia local de empleados.', err);
    try { empleados = await localDb.usuarios.toArray(); } catch { empleados = []; }
  }

  const hoy = partesFechaPeru();
  const manana = partesFechaPeru(new Date(Date.now() + 24 * 60 * 60 * 1000));

  const resultado = [];
  (empleados || []).filter(esActivo).forEach((e) => {
    const cumple = extraerDiaMes(e.fch_nacimiento);
    let cuando = null;
    if (cumpleEnFecha(cumple, hoy)) cuando = 'hoy';
    else if (cumpleEnFecha(cumple, manana)) cuando = 'manana';
    if (!cuando) return;
    resultado.push({
      id: e.id,
      nombre: e.nombre,
      nombreCorto: formatearNombreCumple(e.nombre),
      foto_url: e.foto_url || '',
      cuando
    });
  });

  console.info(`[Cumpleaños] hoy: ${resultado.filter(r => r.cuando === 'hoy').length}, mañana: ${resultado.filter(r => r.cuando === 'manana').length}`);

  // Primero los de hoy, luego los de mañana; dentro de cada grupo por nombre
  return resultado.sort((a, b) =>
    (a.cuando === b.cuando ? 0 : a.cuando === 'hoy' ? -1 : 1) ||
    a.nombreCorto.localeCompare(b.nombreCorto, 'es')
  );
};

/** Clave del día en Perú (yyyymmdd) para mostrar el modal una sola vez por día. */
export const claveDiaPeru = () => {
  const { anio, mes, dia } = partesFechaPeru();
  return `${anio}${String(mes).padStart(2, '0')}${String(dia).padStart(2, '0')}`;
};
