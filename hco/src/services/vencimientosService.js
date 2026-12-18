import { supabase } from '../config/supabaseClient';
import { localDb } from './localDb';

// VAS · Fechas de vencimiento (tabla vas_vencimientos). Ver supabase/sql/vas_vencimientos.sql.
//
// Para no gastar egress ni hacer esperar:
//   1. Se muestra al instante la copia guardada en el equipo (memoria → IndexedDB).
//   2. Se pregunta al servidor SOLO la versión (hash) de la última carga: unos pocos bytes.
//   3. Si es la misma que ya tenemos, no se descarga nada. Si hay una carga nueva, se baja UNA vez
//      en texto compacto (~40 bytes por registro).
//   4. Quien sube el Excel ya tiene los datos: guarda su copia local sin volver a descargarla.
//   5. Al subir, el servidor compara y solo escribe la diferencia; responde unos pocos números.

export const ROLES_CARGA = ['ADMIN', 'SUPERVISOR', 'SUPERADMIN'];
export const EXTENSIONES = ['.xlsx', '.xls', '.xlsm', '.xlsb', '.csv'];
export const MAX_MB = 80;

let memoria = null; // { hash, filas } — reabrir la pantalla en la misma sesión es instantáneo

export function usuarioActual() {
  const raw = localStorage.getItem('authUser') || sessionStorage.getItem('authUser');
  let u;
  try {
    u = raw ? JSON.parse(raw) : null;
  } catch {
    u = null;
  }
  const rol = String(u?.rol || 'USUARIO').trim().toUpperCase();
  return { id: u?.id || null, nombre: u?.nombre || u?.usuario || 'Usuario', rol, puedeCargar: ROLES_CARGA.includes(rol) };
}

const errorSql = (e) => {
  const msg = e?.message || String(e || '');
  if (msg.startsWith('REDUCCION|')) {
    const err = new Error(msg.slice('REDUCCION|'.length));
    err.codigo = 'REDUCCION';
    return err;
  }
  if (/schema cache|could not find the function|function .*vas_venc.* does not exist|relation .*vas_venc.* does not exist/i.test(msg)) {
    return new Error('Falta correr supabase/sql/vas_vencimientos.sql en Supabase (SQL Editor).');
  }
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return new Error('Sin conexión con el servidor. Revisa tu internet y vuelve a intentarlo.');
  return new Error(msg);
};

// ---------------------------------------------------------------------------------
// Copia local
// ---------------------------------------------------------------------------------
const compactar = (s) => s.replace(/[^0-9A-Z]/g, ''); // "70-0710-1234-5" = "70071012345"

/** Texto "SKU\tLOTE\tAAAAMMDD" por línea → filas para buscar. */
function parsearTexto(texto) {
  const filas = [];
  if (!texto) return filas;
  let i = 0;
  const n = texto.length;
  while (i < n) {
    let fin = texto.indexOf('\n', i);
    if (fin === -1) fin = n;
    const linea = texto.slice(i, fin);
    i = fin + 1;
    const t1 = linea.indexOf('\t');
    const t2 = linea.indexOf('\t', t1 + 1);
    if (t1 < 1 || t2 < 0) continue;
    const sku = linea.slice(0, t1);
    const lote = linea.slice(t1 + 1, t2);
    const f = linea.slice(t2 + 1);
    const fecha = `${f.slice(0, 4)}-${f.slice(4, 6)}-${f.slice(6, 8)}`;
    filas.push({ sku, lote, fecha, skuN: compactar(sku), loteN: compactar(lote) });
  }
  return filas;
}

async function guardarLocal(hash, texto) {
  memoria = { hash, filas: parsearTexto(texto) };
  try {
    await localDb.vas_venc_cache.put({ k: 'base', hash, texto, guardado: Date.now() });
  } catch {
    /* sin espacio: se queda solo en memoria */
  }
  return memoria;
}

/** Copia local (sin internet ni egress). Devuelve { hash, filas } o null. */
export async function baseLocal() {
  if (memoria) return memoria;
  try {
    const reg = await localDb.vas_venc_cache.get('base');
    if (!reg) return null;
    memoria = { hash: reg.hash, filas: parsearTexto(reg.texto) };
    return memoria;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------------
/** Última carga (hash, filas, archivo, quién y cuándo) o null si nunca se cargó. */
export async function estadoServidor() {
  const { data, error } = await supabase.rpc('vas_venc_estado');
  if (error) throw errorSql(error);
  return data || null;
}

async function descargarBase() {
  const { data, error } = await supabase.rpc('vas_venc_descargar');
  if (error) throw errorSql(error);
  const texto = String(data || '');
  const salto = texto.indexOf('\n');
  const hash = salto >= 0 ? texto.slice(0, salto) : texto;
  return { hash, texto: salto >= 0 ? texto.slice(salto + 1) : '' };
}

/**
 * Base al día: usa la copia local si la versión coincide; si no, descarga una vez.
 * Devuelve { filas, estado, descargado }.
 */
export async function baseAlDia() {
  const [local, estado] = await Promise.all([baseLocal(), estadoServidor()]);
  if (!estado) {
    if (local) await limpiarLocal();
    return { filas: [], estado: null, descargado: false };
  }
  if (local && local.hash === estado.hash) return { filas: local.filas, estado, descargado: false };
  const { hash, texto } = await descargarBase();
  const guardado = await guardarLocal(hash || estado.hash, texto);
  return { filas: guardado.filas, estado, descargado: true };
}

async function limpiarLocal() {
  memoria = null;
  try {
    await localDb.vas_venc_cache.delete('base');
  } catch {
    /* nada */
  }
}

// ---------------------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------------------
/** Poka-yoke del archivo antes de leerlo. Devuelve el texto del error o null. */
export function validarArchivo(archivo) {
  if (!archivo) return 'Selecciona un archivo.';
  const nombre = archivo.name.toLowerCase();
  if (!EXTENSIONES.some((e) => nombre.endsWith(e))) return `"${archivo.name}" no es un Excel. Formatos permitidos: ${EXTENSIONES.join(', ')}`;
  if (nombre.startsWith('~$')) return 'Ese es el archivo temporal de Excel (~$…). Cierra el Excel y elige el archivo original.';
  if (archivo.size === 0) return 'El archivo está vacío (0 KB).';
  if (archivo.size > MAX_MB * 1024 * 1024) return `El archivo pesa ${(archivo.size / 1048576).toFixed(1)} MB (máximo ${MAX_MB} MB).`;
  return null;
}

/** Lee el Excel en un Web Worker (la pantalla no se traba). */
export async function leerArchivo(archivo, avisar = () => {}) {
  let buffer;
  try {
    buffer = await archivo.arrayBuffer();
  } catch {
    throw new Error('No se pudo abrir el archivo. Si está abierto en Excel o en OneDrive, ciérralo o descárgalo e inténtalo de nuevo.');
  }
  if (typeof Worker === 'undefined') {
    const { leerExcelVencimientos } = await import('../features/vas_vencimientos/vencimientosExcel.js');
    return leerExcelVencimientos(buffer, archivo.name, avisar);
  }
  return new Promise((ok, mal) => {
    const w = new Worker(new URL('../features/vas_vencimientos/vencimientos.worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      if (e.data.progreso) return avisar(e.data.progreso);
      w.terminate();
      if (e.data.error) mal(new Error(e.data.error));
      else ok(e.data.ok);
    };
    w.onerror = (e) => {
      w.terminate();
      mal(new Error(e.message || 'No se pudo leer el archivo. ¿Está dañado o protegido con contraseña?'));
    };
    w.postMessage({ buffer, nombre: archivo.name }, [buffer]); // el buffer se transfiere (sin copiarlo)
  });
}

/**
 * Diferencia contra la copia local (solo si está al día con el servidor): cuántos entran,
 * cuántos salen y cuántos se quedan igual. Sin descargar nada.
 */
export function diferenciaLocal(lectura, local) {
  if (!local) return null;
  const actuales = new Set(local.filas.map((f) => `${f.sku}\u0001${f.lote}\u0001${f.fecha}`));
  let iguales = 0;
  for (let i = 0; i < lectura.sku.length; i++) {
    if (actuales.has(`${lectura.sku[i]}\u0001${lectura.lote[i]}\u0001${lectura.vence[i]}`)) iguales++;
  }
  return { nuevos: lectura.sku.length - iguales, eliminados: actuales.size - iguales, iguales };
}

/** Deja la base igual al Excel (todo o nada, en el servidor). Devuelve el resumen. */
export async function cargarVencimientos(lectura, { forzar = false } = {}) {
  // la sesión puede haber vencido: se renueva antes de subir
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) {
    const { error: eR } = await supabase.auth.refreshSession();
    if (eR) throw new Error('Tu sesión venció. Vuelve a iniciar sesión para cargar el archivo.');
  }
  const r = lectura.resumen;
  const { data, error } = await supabase.rpc('vas_venc_cargar', {
    p_sku: lectura.sku,
    p_lote: lectura.lote,
    p_vence: lectura.vence,
    p_archivo: lectura.archivo,
    p_detalle: {
      hoja: lectura.hoja,
      filas_excel: r.filasExcel,
      filas_peru: r.filasPeru,
      duplicados: r.duplicados,
      descartados: r.descartados,
      conflictos: r.conflictos,
      vencidos: r.vencidos,
    },
    p_forzar: forzar,
  });
  if (error) throw errorSql(error);

  // quien sube ya tiene los datos: copia local al día sin descargar nada
  const lineas = new Array(lectura.sku.length);
  for (let i = 0; i < lineas.length; i++) lineas[i] = `${lectura.sku[i]}\t${lectura.lote[i]}\t${lectura.vence[i].replace(/-/g, '')}`;
  await guardarLocal(data.hash, lineas.join('\n'));
  return data;
}

// ---------------------------------------------------------------------------------
// Utilidades de pantalla
// ---------------------------------------------------------------------------------
export function hoyIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Días entre hoy y la fecha 'AAAA-MM-DD' (negativo = vencido). */
export function diasHasta(fechaIso, hoy = hoyIso()) {
  const [y1, m1, d1] = hoy.split('-').map(Number);
  const [y2, m2, d2] = fechaIso.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

export const formatearFecha = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');

export function formatearFechaHora(valor) {
  if (!valor) return '';
  const s = String(valor);
  const fecha = formatearFecha(s.slice(0, 10));
  const hora = s.slice(11, 16);
  return hora ? `${fecha} ${hora}` : fecha;
}

export { compactar };
