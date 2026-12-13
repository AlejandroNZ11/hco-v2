import { supabase } from '../config/supabaseClient';
import { localDb } from './localDb';
import { sincronizarTabla } from './syncIncremental';
import { estaFresco } from './cacheConsultas';
import { emitir, EVENTOS } from './eventBus';

/**
 * CONTEO CÍCLICO
 * ------------------------------------------------------------------------------------------
 * - La lista de fichas vive en Dexie (abre al instante, con o sin internet) y se mantiene al
 *   día con sincronización incremental + tiempo real.
 * - Conteo ciego: cada cantidad que escribe el contador se guarda AL INSTANTE en Dexie y, en
 *   segundo plano (~0,7 s después), se envía a Supabase. Si no hay internet va a la cola
 *   (sync_queue) y se sube sola al volver. El servidor nunca manda la cantidad del sistema.
 * - Las reglas (quién tiene la ficha, conteo vigente, duplicados, cantidades) se validan
 *   también en el servidor (ver supabase/sql/conteo_ciclico.sql).
 */

export const TABLA_COLA = 'ciclico_lineas';
const TABLA_FICHAS = 'ciclico_fichas';
const TABLA_MAESTRO = 'ciclico_maestro';
const EVENTO_RECHAZO = 'hco-ciclico-rechazo';
const CLAVE_RECHAZOS = 'ciclico_rechazos_v1';

export const ESTADOS = {
  1: { texto: 'Pendiente', color: '#64748b', fondo: '#f1f5f9' },
  2: { texto: 'En progreso', color: '#b45309', fondo: '#fef3c7' },
  3: { texto: 'No conforme', color: '#b91c1c', fondo: '#fee2e2' },
  4: { texto: 'Conforme', color: '#15803d', fondo: '#dcfce7' },
};

export const ESTADO_LINEA = {
  ok: { texto: 'Conforme', color: '#15803d', fondo: '#dcfce7', simbolo: '✔' },
  fal: { texto: 'Faltante', color: '#b91c1c', fondo: '#fee2e2', simbolo: '▼' },
  sob: { texto: 'Sobrante', color: '#b45309', fondo: '#fef3c7', simbolo: '▲' },
};

export const nombreConteo = (n) => ({ 1: '1er conteo', 2: '2do conteo', 3: '3er conteo' }[Number(n)] || `${n}° conteo`);

// ---------------------------------------------------------------------------------------------
// Usuario
// ---------------------------------------------------------------------------------------------
export function obtenerUsuarioCiclico() {
  const raw = localStorage.getItem('authUser') || sessionStorage.getItem('authUser');
  let u;
  try {
    u = raw ? JSON.parse(raw) : null;
  } catch {
    u = null;
  }
  const rol = String(u?.rol || 'USUARIO').trim().toUpperCase();
  return {
    id: u?.id || null,
    dni: String(u?.dni ?? u?.DNI ?? u?.usuario ?? u?.id ?? '').trim(),
    nombre: u?.nombre || u?.usuario || 'Usuario',
    rol,
    esAdmin: ['ADMIN', 'SUPERVISOR', 'SUPERADMIN'].includes(rol),
  };
}

// ---------------------------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------------------------
const texto = (v) => String(v ?? '').trim();
const sinTildes = (v) => texto(v).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
export const normalizarClave = (v) => sinTildes(v).replace(/^'/, '').replace(/\s+/g, ' ');

/** Clave que identifica una línea cargada: ficha|ubicación|sku|lote|vencimiento (sin tildes ni mayúsculas). */
export const claveCarga = ({ ficha, ubicacion, codigo, lote, fechaVencimiento }) =>
  [ficha, ubicacion, codigo, lote, fechaVencimiento].map(normalizarClave).join('|');

/** "1.234,5" / "1,234.5" / "12,5" → número. Vacío o inválido → NaN. */
export function parseNumero(valor) {
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : NaN;
  let s = texto(valor).replace(/\s/g, '');
  if (!s) return NaN;
  const coma = s.includes(',');
  const punto = s.includes('.');
  if (coma && punto) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (coma) s = s.replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}

/** Cantidad que escribe el contador: ≥ 0, máx. 3 decimales. Devuelve { ok, valor, mensaje }. */
export function validarCantidad(valor) {
  const s = texto(valor);
  if (s === '') return { ok: true, valor: '' };
  const n = parseNumero(s);
  if (Number.isNaN(n)) return { ok: false, mensaje: 'Solo números' };
  if (n < 0) return { ok: false, mensaje: 'No puede ser negativa' };
  if (Math.round(n * 1000) !== n * 1000) return { ok: false, mensaje: 'Máx. 3 decimales' };
  if (n > 9999999) return { ok: false, mensaje: 'Cantidad demasiado alta' };
  return { ok: true, valor: String(n) };
}

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Fecha de vencimiento → "DD/MM/AAAA" (o "MM/AAAA" si solo se indicó mes y año).
 * Se conserva el DÍA: el mismo lote con distinto día de vencimiento es otra línea (no duplicada).
 * Acepta fechas de Excel, "DD/MM/AAAA", "D/M/AA", "MM/AAAA", "M/AA", "AAAA-MM-DD", "AAAA-MM"
 * y "-" (sin vencimiento). Devuelve { valor, ok }.
 */
export function normalizarVencimiento(v) {
  if (v === null || v === undefined || v === '') return { valor: '', ok: false };
  let dia = null;
  let mes;
  let anio;
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    // xlsx crea la fecha en hora local; se suma medio día para no caer en el día anterior
    const d = new Date(v.getTime() + 12 * 3600 * 1000);
    [dia, mes, anio] = [d.getDate(), d.getMonth() + 1, d.getFullYear()];
  } else if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = new Date(Math.round((v - 25569) * 86400000));
    [dia, mes, anio] = [d.getUTCDate(), d.getUTCMonth() + 1, d.getUTCFullYear()];
  } else {
    const s = texto(v).toUpperCase();
    if (['-', 'S/V', 'SV', 'N/A', 'NA', 'SIN VENCIMIENTO'].includes(s)) return { valor: '-', ok: true };
    let r;
    if ((r = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/))) [dia, mes, anio] = [+r[1], +r[2], +r[3]];
    else if ((r = s.match(/^(\d{1,2})[/.-](\d{4}|\d{2})$/))) [mes, anio] = [+r[1], +r[2]];
    else if ((r = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(?:[ T].*)?$/))) [dia, mes, anio] = [+r[3], +r[2], +r[1]];
    else if ((r = s.match(/^(\d{4})[/.-](\d{1,2})$/))) [mes, anio] = [+r[2], +r[1]];
    else return { valor: texto(v), ok: false };
    if (anio < 100) anio += 2000;
  }
  if (!(mes >= 1 && mes <= 12 && anio >= 2000 && anio <= 2100)) return { valor: texto(v), ok: false };
  if (dia === null) return { valor: `${pad2(mes)}/${anio}`, ok: true };
  const diasDelMes = new Date(anio, mes, 0).getDate(); // ej. 31/02 no existe
  if (!(dia >= 1 && dia <= diasDelMes)) return { valor: texto(v), ok: false };
  return { valor: `${pad2(dia)}/${pad2(mes)}/${anio}`, ok: true };
}

export const formatearFechaHora = (f) => {
  if (!f) return '';
  const d = new Date(f);
  if (Number.isNaN(d.getTime())) return String(f);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

const nuevoUuid = () =>
  crypto?.randomUUID
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

/** Error del servidor por una regla de negocio (no se debe reintentar). */
/**
 * Sesión vencida o perdida (token expirado, sin login en Supabase). NO es un rechazo de la ficha:
 * lo contado se conserva en el celular y se sube al volver a iniciar sesión.
 */
export const esErrorSesion = (e) =>
  e?.code === '28000' || e?.code === 'PGRST301' || e?.code === 'PGRST302' || e?.status === 401 ||
  // Sin token la llamada llega como "anon", que no puede ejecutar las funciones del cíclico:
  // Postgres responde 42501 "permission denied for function ...". Es sesión perdida, NO un rechazo de la ficha.
  /sesi[oó]n no v[aá]lida|jwt|not authenticated|refresh token|permission denied for function/i.test(String(e?.message || ''));
const esErrorNegocio = (e) =>
  ['P0001', '22P02', '23514', '23503', '42501'].includes(e?.code) && !esErrorSesion(e) && !/abort|timeout/i.test(String(e?.message || ''));

/** Intenta renovar la sesión de Supabase (si el refresh token sigue vivo, el usuario ni se entera). */
async function renovarSesion() {
  try {
    const { data } = await supabase.auth.refreshSession();
    return !!data?.session;
  } catch {
    return false;
  }
}
/** Error de red (sí se reintenta luego). */
export const esErrorRed = (e) =>
  !navigator.onLine || (!esErrorNegocio(e) && /fetch|network|load failed|timeout|aborted/i.test(String(e?.message || e)));

const mensajeError = (e) => String(e?.message || e || 'Error desconocido').replace(/^TypeError:\s*/, '');

// Tiempo máximo por llamada: con señal débil el celular "tiene internet" pero nada responde.
// Al vencer, el envío pasa a la cola offline (lo escrito ya está a salvo en el celular).
const TIEMPO_MAX_MS = 12000;

/** Hay sesión de Supabase (o se pudo renovar). Sin ella no se llama al servidor: iría como "anon". */
async function haySesion() {
  try {
    // getSession puede intentar renovar el token: con señal débil no se espera más de 8 s
    const r = await Promise.race([supabase.auth.getSession(), new Promise((ok) => setTimeout(() => ok(null), 8000))]);
    // Sin respuesta o con error de red no se sabe: se deja pasar y la llamada decide (cola offline)
    if (!r || r.error || r.data?.session) return true;
  } catch {
    return true;
  }
  return renovarSesion(); // sin sesión guardada: último intento antes de pedir volver a entrar
}
const errorSinSesion = () =>
  Object.assign(new Error('Sesión no válida. Vuelve a iniciar sesión.'), { code: '28000' });

async function rpc(nombre, params, { tiempoMax = TIEMPO_MAX_MS } = {}) {
  if (!(await haySesion())) throw errorSinSesion();
  const llamar = () => supabase.rpc(nombre, params).abortSignal(AbortSignal.timeout(tiempoMax));
  let { data, error } = await llamar();
  // Sesión vencida: se renueva una vez y se reintenta antes de rendirse
  if (error && esErrorSesion(error) && (await renovarSesion())) ({ data, error } = await llamar());
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------------------------------------------
// Lista de fichas (Dexie + incremental + tiempo real)
// ---------------------------------------------------------------------------------------------
const COLUMNAS_FICHAS =
  'load_code, order_group, order_status, order_by, order_by_nombre, order_by_desde, check_status, lineas, ' +
  'registry_date, registry_by, registry_by_nombre, check1_fin, check1_fin_by, check2_fin, check2_fin_by, ' +
  'check3_fin, check3_fin_by, lineas_pendientes, ultima_ubic, ultima_ubic_en, updated_at';

export async function refrescarFichas({ forzar = false } = {}) {
  if (!navigator.onLine) return { ok: false, offline: true };
  if (!forzar && estaFresco(TABLA_FICHAS)) return { ok: true, cache: true };
  try {
    await sincronizarTabla({
      tabla: TABLA_FICHAS,
      columnas: COLUMNAS_FICHAS,
      clave: 'load_code',
      tablaLocal: localDb.ciclico_fichas,
      esPendiente: () => false,
      conEliminados: true,
    });
    return { ok: true };
  } catch (error) {
    console.warn('No se pudo actualizar fichas de cíclico, usando caché local:', error);
    return { ok: false, error };
  }
}

export async function registrarCambioRemotoFicha(cambio) {
  if (cambio.tipo === 'DELETE') {
    const code = cambio.anterior?.load_code;
    if (code) await localDb.ciclico_fichas.delete(code);
    return;
  }
  if (cambio.nuevo?.load_code) await localDb.ciclico_fichas.put({ ...cambio.nuevo, _sincronizado: true });
}

/** load_code con algo pendiente de subir (para el aviso "Pend. sync"). */
export async function fichasConPendientes() {
  const cola = await localDb.sync_queue.filter((i) => i.tabla === TABLA_COLA).toArray();
  return new Set(cola.map((i) => i.payload?.load_code).filter(Boolean));
}

// ---------------------------------------------------------------------------------------------
// Rechazos del servidor al sincronizar (ej. un admin reinició la ficha mientras no había señal)
// ---------------------------------------------------------------------------------------------
export function leerRechazos() {
  try {
    return JSON.parse(localStorage.getItem(CLAVE_RECHAZOS) || '[]');
  } catch {
    return [];
  }
}
export function limpiarRechazos() {
  localStorage.removeItem(CLAVE_RECHAZOS);
  emitir(EVENTO_RECHAZO, []);
}
export const EVENTO_RECHAZO_CICLICO = EVENTO_RECHAZO;
function registrarRechazo(item, error, lineas = []) {
  const lista = leerRechazos();
  lista.unshift({
    load_code: item.payload?.load_code,
    accion: item.operacion,
    mensaje: mensajeError(error),
    fecha: new Date().toISOString(),
    lineas, // respaldo de lo contado que no se pudo subir (se puede descargar desde la lista)
  });
  try {
    localStorage.setItem(CLAVE_RECHAZOS, JSON.stringify(lista.slice(0, 30)));
  } catch {
    localStorage.setItem(CLAVE_RECHAZOS, JSON.stringify(lista.slice(0, 5)));
  }
  emitir(EVENTO_RECHAZO, lista);
}

/** Copia de lo contado en el celular que aún no subió (para no perderlo si el servidor lo rechaza). */
async function lineasSinSubir(loadCode) {
  const ls = await localDb.ciclico_conteo
    .where('load_code')
    .equals(loadCode)
    .filter((l) => l._estado !== 'ok' && String(l.qty ?? '') !== '')
    .toArray();
  return ls.map((l) => ({
    ubicacion: l.ubic_code,
    sku: l.sku_code,
    descripcion: l.sku_desc,
    lote: l.sku_lote,
    vencimiento: l.sku_fech_vencimiento,
    cantidad: l.qty,
    comentario: l.coment || '',
  }));
}

/** Cuántos registros hay en el celular sin subir (cola + líneas de conteo pendientes). */
export async function contarSinSubir() {
  const [cola, lineas] = await Promise.all([
    localDb.sync_queue.count(),
    localDb.ciclico_conteo.where('_estado').anyOf('pendiente', 'cola').count(),
  ]);
  return cola + lineas;
}

// ---------------------------------------------------------------------------------------------
// Carga de fichas desde Excel
// ---------------------------------------------------------------------------------------------
const ALIAS = {
  ficha: ['ficha', 'nombre ficha', 'ficha nombre', 'order group', 'order_group'],
  ubicacion: ['ubicacion', 'ubic', 'ubic code', 'ubic_code'],
  codigo: ['sku', 'codigo', 'cod', 'sku code', 'sku_code', 'material'],
  descripcion: ['descripcion', 'desc', 'sku desc', 'sku_desc'],
  lote: ['lote', 'sku lote', 'sku_lote', 'batch'],
  fechaVencimiento: ['fecha vencimiento', 'fecha de vencimiento', 'f vencimiento', 'fvencimiento', 'vencimiento', 'fecha_vencimiento', 'sku fech vencimiento', 'sku_fech_vencimiento', 'f venc'],
  um: ['um', 'unidad', 'unidad medida', 'unidad de medida', 'sku um', 'sku_um'],
  factor: ['factor', 'fac', 'sku fac', 'sku_fac'],
  cantidad: ['cantidad', 'qty', 'cant', 'sku qty', 'sku_qty', 'cantidad sistema', 'sistema'],
};
const ETIQUETA_CAMPO = {
  ficha: 'Ficha', ubicacion: 'Ubicación', codigo: 'SKU', descripcion: 'Descripción', lote: 'Lote',
  fechaVencimiento: 'Fecha Vencimiento', um: 'UM', factor: 'Factor', cantidad: 'Cantidad',
};

const encabezado = (h) => sinTildes(h).replace(/[.:]/g, ' ').replace(/\s+/g, ' ').trim();

async function leerMatriz(archivo) {
  const XLSX = await import('xlsx');
  const libro = XLSX.read(await archivo.arrayBuffer(), { type: 'array', cellDates: true });
  const hoja = libro.Sheets[libro.SheetNames[0]];
  if (!hoja) throw new Error('El archivo no tiene hojas.');
  return XLSX.utils.sheet_to_json(hoja, { header: 1, defval: '', raw: true, blankrows: false });
}

/**
 * Lee el Excel y arma la previsualización. Cada fila: { uid, filaExcel, ficha, ..., motivos, status }
 * status: LISTA | EXISTENTE | INVALIDA | DUPLICADA (repetida dentro del archivo)
 */
export async function analizarExcelCiclico(archivo) {
  const matriz = await leerMatriz(archivo);

  let filaEnc = -1;
  let col = null;
  for (let i = 0; i < Math.min(15, matriz.length); i++) {
    const enc = matriz[i].map(encabezado);
    const c = Object.fromEntries(Object.entries(ALIAS).map(([k, al]) => [k, enc.findIndex((h) => al.includes(h))]));
    if (c.ficha >= 0 && c.codigo >= 0 && c.ubicacion >= 0) {
      filaEnc = i;
      col = c;
      break;
    }
  }
  if (!col) throw new Error('No se encontraron los encabezados. Use la plantilla: Ficha, Ubicación, SKU, Descripción, Lote, Fecha Vencimiento, UM, Factor, Cantidad.');
  const faltan = Object.keys(ALIAS).filter((k) => col[k] < 0).map((k) => ETIQUETA_CAMPO[k]);
  if (faltan.length) throw new Error(`Faltan columnas obligatorias: ${faltan.join(', ')}`);

  const filas = [];
  for (let i = filaEnc + 1; i < matriz.length; i++) {
    const r = matriz[i];
    const celda = (k) => r[col[k]] ?? '';
    const venc = normalizarVencimiento(celda('fechaVencimiento'));
    const fila = {
      uid: `f${i}`,
      filaExcel: i + 1,
      ficha: texto(celda('ficha')),
      ubicacion: texto(celda('ubicacion')).replace(/^'/, '').toUpperCase(),
      codigo: texto(celda('codigo')).replace(/^'/, '').replace(/\.0+$/, '').toUpperCase(),
      descripcion: texto(celda('descripcion')),
      lote: texto(celda('lote')).toUpperCase(),
      fechaVencimiento: venc.valor,
      um: texto(celda('um')).toUpperCase(),
      factor: texto(celda('factor')),
      cantidad: texto(celda('cantidad')),
      motivos: [],
      seleccionada: false,
    };
    const tieneAlgo = ['ficha', 'ubicacion', 'codigo', 'descripcion', 'lote', 'um', 'factor', 'cantidad'].some((k) => fila[k]) || fila.fechaVencimiento;
    if (!tieneAlgo) continue;

    const m = fila.motivos;
    if (!fila.ficha) m.push('Ficha vacía');
    if (!fila.ubicacion) m.push('Ubicación vacía');
    if (!fila.codigo) m.push('SKU vacío');
    if (!fila.descripcion) m.push('Descripción vacía');
    if (!fila.lote) m.push('Lote vacío');
    if (!fila.um) m.push('UM vacía');
    if (!fila.fechaVencimiento) m.push('F. vencimiento vacía');
    else if (!venc.ok) m.push('F. vencimiento inválida (use DD/MM/AAAA)');
    const fac = parseNumero(fila.factor);
    if (!fila.factor) m.push('Factor vacío');
    else if (Number.isNaN(fac) || fac <= 0) m.push('Factor inválido');
    const qty = parseNumero(fila.cantidad);
    if (!fila.cantidad) m.push('Cantidad vacía');
    else if (Number.isNaN(qty) || qty < 0) m.push('Cantidad inválida');
    if (!Number.isNaN(fac)) fila.factor = String(fac);
    if (!Number.isNaN(qty)) fila.cantidad = String(qty);

    fila.clave = claveCarga(fila);
    fila.invalida = m.length > 0;
    fila.existe = false;
    filas.push(fila);
  }
  if (!filas.length) throw new Error('El archivo no contiene filas con información.');

  marcarDuplicadas(filas);
  await marcarExistentes(filas);
  asignarEstados(filas);
  return filas;
}

export function marcarDuplicadas(filas) {
  const cuenta = new Map();
  filas.forEach((f) => cuenta.set(f.clave, (cuenta.get(f.clave) || 0) + 1));
  filas.forEach((f) => {
    f.duplicada = cuenta.get(f.clave) > 1;
  });
}

async function marcarExistentes(filas) {
  if (!navigator.onLine) throw new Error('Necesitas internet para validar la carga contra la base de datos.');
  const claves = [...new Set(filas.filter((f) => !f.invalida).map((f) => f.clave))];
  const existentes = new Set();
  for (let i = 0; i < claves.length; i += 1000) {
    const data = await rpc('ciclico_existentes', { p_claves: claves.slice(i, i + 1000) });
    (data || []).forEach((c) => existentes.add(c));
  }
  filas.forEach((f) => {
    f.existe = existentes.has(f.clave);
  });
}

export function asignarEstados(filas) {
  filas.forEach((f) => {
    const motivos = f.motivos.filter((x) => x !== 'Ya existe en base' && x !== 'Duplicada en archivo');
    if (f.existe) motivos.push('Ya existe en base');
    if (f.duplicada) motivos.push('Duplicada en archivo');
    f.motivos = motivos;
    f.status = f.invalida ? 'INVALIDA' : f.existe ? 'EXISTENTE' : f.duplicada ? 'DUPLICADA' : 'LISTA';
  });
  return filas;
}

/** Sube las filas LISTA (y DUPLICADA si se confirmó). Devuelve { insertadas, omitidas, invalidas, fichas }. */
export async function cargarFichas(filas) {
  if (!navigator.onLine) throw new Error('Necesitas internet para subir fichas.');
  const payload = filas.map((f) => ({
    ficha: f.ficha,
    ficha_key: normalizarClave(f.ficha),
    clave: f.clave,
    ubicacion: f.ubicacion,
    codigo: f.codigo,
    descripcion: f.descripcion,
    lote: f.lote,
    fecha_vencimiento: f.fechaVencimiento,
    um: f.um,
    factor: f.factor,
    cantidad: f.cantidad,
  }));
  const res = await rpc('ciclico_cargar', { p_filas: payload }, { tiempoMax: 120000 });
  await refrescarFichas({ forzar: true });
  return res;
}

export async function descargarPlantillaCiclico() {
  const XLSX = await import('xlsx');
  const hoja = XLSX.utils.aoa_to_sheet([
    ['Ficha', 'Ubicación', 'SKU', 'Descripción', 'Lote', 'Fecha Vencimiento', 'UM', 'Factor', 'Cantidad'],
    ['PASILLO A - NIVEL 1', 'A-01-01', '7010040059', 'PRODUCTO EJEMPLO 500 ML', 'B26234', '15/10/2027', 'CJ', 12, 40],
    ['PASILLO A - NIVEL 1', 'A-01-02', '7007070947', 'PRODUCTO EJEMPLO 1 KG', 'L9981', '28/03/2027', 'UND', 1, 250],
    ['PASILLO B - NIVEL 2', 'B-02-05', '7007031321', 'PRODUCTO EJEMPLO X 6', 'C55120', '-', 'PAQ', 6, 18],
  ]);
  hoja['!cols'] = [24, 12, 14, 36, 12, 18, 8, 8, 10].map((wch) => ({ wch }));
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Conteo Ciclico');
  XLSX.writeFile(libro, 'Plantilla_Conteo_Ciclico.xlsx');
}

// ---------------------------------------------------------------------------------------------
// Maestro de SKU (pantalla "Maestro SKU" y "Agregar línea")
// ---------------------------------------------------------------------------------------------
const COLUMNAS_MAESTRO = 'sku_code, sku_desc, sku_um, sku_fac, updated_at';
const COLUMNAS_MAESTRO_TRAZA = `${COLUMNAS_MAESTRO}, origen, updated_by_nombre`;
const COLUMNAS_MAESTRO_ADMIN = `${COLUMNAS_MAESTRO_TRAZA}, precio_unit, negocio, negocio_desc, commodity`;
const MAX_TEXTO_MAESTRO = 150;

/** Factor del maestro como número (> 0) o null. */
const factorMaestro = (v) => {
  const t = texto(v).replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : NaN;
};
const mismoFactor = (a, b) => (a === null || a === undefined || a === '' ? null : Number(a)) === (b === null || b === undefined || b === '' ? null : Number(b));

/**
 * Precio unitario: número >= 0 (0 es válido: SKU con valor 0). Acepta 1,234.50 / 1.234,50 / S/ 12.5 /
 * celdas numéricas de Excel. null = vacío · NaN = no es un número válido · -1 = negativo.
 */
export const precioMaestro = (v) => {
  let n;
  if (typeof v === 'number') n = v;
  else {
    let t = texto(v).replace(/^s\/\.?/i, '').replace(/\s/g, '');
    if (!t) return null;
    if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
    else if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
    else t = t.replace(',', '.');
    if (!/^-?\d+(\.\d+)?$/.test(t)) return NaN;
    n = Number(t);
  }
  if (!Number.isFinite(n)) return NaN;
  return n >= 0 ? Math.round(n * 1e6) / 1e6 : -1;
};
const precioValido = (p) => p !== null && !Number.isNaN(p) && p >= 0;
/** Texto opcional del maestro (negocio, commodity…): sin ".0" que deja Excel en los números. */
const textoMaestro = (v) => texto(v).replace(/^(\d+)\.0+$/, '$1');
/** SKU que Excel convirtió a notación científica (7.503E+09): ya perdió dígitos, no se puede usar. */
const esNotacionCientifica = (c) => /^[\d.]+E\+?\d+$/i.test(c);

/** Lista completa del maestro desde el servidor (solo admin; la pantalla necesita internet). */
export async function listarMaestro() {
  const filas = [];
  // Si aún no se corrió el SQL nuevo se lista con menos columnas (sin precio / sin trazabilidad)
  const opciones = [COLUMNAS_MAESTRO_ADMIN, COLUMNAS_MAESTRO_TRAZA, COLUMNAS_MAESTRO];
  let columnas = opciones.shift();
  for (let desde = 0; ; desde += 1000) {
    let { data, error } = await supabase.from(TABLA_MAESTRO).select(columnas).order('sku_code').range(desde, desde + 999);
    while (error && opciones.length && /origen|updated_by_nombre|precio_unit|negocio|commodity|column/i.test(error.message || '')) {
      columnas = opciones.shift();
      ({ data, error } = await supabase.from(TABLA_MAESTRO).select(columnas).order('sku_code').range(desde, desde + 999));
    }
    if (error) throw error;
    filas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  filas.sinPrecioSql = columnas !== COLUMNAS_MAESTRO_ADMIN;
  // De paso deja al día la copia local que usa "Agregar línea" sin internet
  await localDb.ciclico_maestro.bulkPut(filas.map(({ sku_code, sku_desc, sku_um, sku_fac, updated_at }) => ({ sku_code, sku_desc, sku_um, sku_fac, updated_at })));
  return filas;
}

const errorSqlFaltante = (err) =>
  /could not find the function|does not exist|schema cache/i.test(err?.message || '')
    ? new Error('Falta correr supabase/sql/ciclico_maestro_sku.sql en Supabase (SQL Editor).')
    : err;

const errorSqlPrecio = (err) =>
  /could not find the function|does not exist|schema cache|precio_unit|p_precio/i.test(err?.message || '')
    ? new Error('Falta correr supabase/sql/ciclico_maestro_precio.sql en Supabase (SQL Editor).')
    : err;

/** Precio como texto con punto decimal para el servidor ('' = sin precio). */
const precioTexto = (v) => {
  const p = precioMaestro(v);
  return precioValido(p) ? String(p) : '';
};

export async function guardarSkuMaestro({ codigo, descripcion, um, factor, precio, negocio, negocioDesc, commodity }, { nuevo = false } = {}) {
  try {
    const res = await rpc('ciclico_guardar_sku', {
      p_codigo: texto(codigo).toUpperCase(),
      p_descripcion: texto(descripcion),
      p_um: texto(um).toUpperCase(),
      p_factor: texto(factor),
      p_nuevo: nuevo,
      p_precio: precioTexto(precio),
      p_negocio: textoMaestro(negocio),
      p_negocio_desc: textoMaestro(negocioDesc),
      p_commodity: textoMaestro(commodity),
    });
    emitir(EVENTOS.MAESTRO_ACTUALIZADO, { codigos: [texto(codigo).toUpperCase()] });
    await refrescarMaestro();
    return res;
  } catch (err) {
    throw errorSqlPrecio(err);
  }
}

export async function eliminarSkuMaestro(codigo) {
  try {
    await rpc('ciclico_eliminar_sku', { p_codigo: codigo });
    await localDb.ciclico_maestro.delete(codigo);
    emitir(EVENTOS.MAESTRO_ACTUALIZADO, { codigos: [codigo] });
  } catch (err) {
    throw errorSqlFaltante(err);
  }
}

/** Cambios de un SKU (alta, ediciones, baja), del más reciente al más antiguo. */
export async function historialSku(codigo) {
  const { data, error } = await supabase
    .from('ciclico_maestro_historial')
    .select('id, accion, antes, despues, origen, usuario_nombre, fecha')
    .eq('sku_code', codigo)
    .order('fecha', { ascending: false })
    .limit(50);
  if (error) throw errorSqlFaltante(error);
  return data || [];
}

// Encabezados del maestro: además de tildes y puntos, se ignoran "(S/)", "/", "_", "-"…
const encMaestro = (h) => encabezado(h).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const ALIAS_MAESTRO = {
  codigo: [...ALIAS.codigo, 'codigo sku', 'cod sku'],
  descripcion: [...ALIAS.descripcion, 'descripcion sku', 'desc sku', 'descripcion articulo'],
  um: [...ALIAS.um],
  factor: [...ALIAS.factor],
  precio: ['precio unitario', 'precio', 'precio unit', 'p unitario', 'precio x uno', 'precio por uno', 'valor unitario', 'costo unitario', 'valorizado por uno', 'precio unitario s', 'precio s'],
  negocio: ['negocio', 'cod negocio', 'codigo negocio', 'id negocio'],
  negocioDesc: ['descripcion negocio', 'desc negocio', 'nombre negocio', 'negocio descripcion', 'descripcion del negocio'],
  commodity: ['commodity', 'comoditi', 'comodity', 'commoditi', 'comoditie', 'commodities', 'comodities'],
};
const CAMPOS_TEXTO = ['negocio', 'negocioDesc', 'commodity'];
const ETIQUETA_MAESTRO = { negocio: 'Negocio', negocioDesc: 'Descripción negocio', commodity: 'Commodity' };
/** Variación de precio que se considera sospechosa (posible error de digitación): ±50 %. */
export const ALERTA_PRECIO = 0.5;

/** Valores del SKU en el maestro, con los mismos nombres de campo que la fila del Excel. */
const valoresMaestro = (m) => ({
  descripcion: m.sku_desc,
  um: m.sku_um || '',
  factor: m.sku_fac ?? '',
  precio: m.precio_unit ?? '',
  negocio: m.negocio || '',
  negocioDesc: m.negocio_desc || '',
  commodity: m.commodity || '',
});

/**
 * Lee el Excel del maestro y lo compara con el maestro actual.
 * Columnas: SKU, Descripción, UM, Factor, Precio unitario, Negocio, Descripción negocio, Commodity
 * (las 4 últimas son opcionales: un Excel con el formato antiguo sigue funcionando).
 * status: NUEVO · CAMBIO · IGUAL · INVALIDA · DUPLICADA (el SKU se repite en el archivo: vale la
 * última fila). Un campo opcional vacío conserva el valor actual.
 * alerta: el precio cambia más de ±50 % → queda SIN marcar para que se revise antes de subir.
 */
export async function analizarMaestroExcel(archivo, maestro) {
  const matriz = await leerMatriz(archivo);
  let col = null;
  let filaEnc = -1;
  for (let i = 0; i < Math.min(15, matriz.length); i++) {
    const enc = matriz[i].map(encMaestro);
    const c = Object.fromEntries(Object.entries(ALIAS_MAESTRO).map(([k, al]) => [k, enc.findIndex((h) => al.includes(h))]));
    if (c.codigo >= 0 && c.descripcion >= 0) {
      col = c;
      filaEnc = i;
      break;
    }
  }
  if (!col) throw new Error('El maestro debe tener las columnas: SKU, Descripción, UM, Factor, Precio unitario, Negocio, Descripción negocio, Commodity.');
  const columnas = {
    precio: col.precio >= 0,
    negocio: col.negocio >= 0,
    negocioDesc: col.negocioDesc >= 0,
    commodity: col.commodity >= 0,
  };
  const val = (r, k) => (col[k] >= 0 ? r[col[k]] : '');

  const actual = new Map((maestro || []).map((m) => [m.sku_code, m]));
  const filas = [];
  const ultima = new Map();
  for (let i = filaEnc + 1; i < matriz.length; i++) {
    const r = matriz[i];
    const codigo = texto(val(r, 'codigo')).replace(/\.0+$/, '').toUpperCase();
    const descripcion = texto(val(r, 'descripcion'));
    const um = texto(val(r, 'um')).toUpperCase();
    const factorTxt = texto(val(r, 'factor'));
    const precioCelda = val(r, 'precio');
    const precioNum = precioMaestro(precioCelda);
    const extra = Object.fromEntries(CAMPOS_TEXTO.map((k) => [k, textoMaestro(val(r, k))]));
    if (!codigo && !descripcion && !um && !factorTxt && precioNum === null && CAMPOS_TEXTO.every((k) => !extra[k])) continue;
    const f = {
      uid: `m${i}`, filaExcel: i + 1, codigo, descripcion, um, factor: factorTxt,
      precio: precioValido(precioNum) ? precioNum : null, ...extra,
      motivos: [], avisos: [], cambios: [], status: '', alerta: false,
    };
    // Poka-yokes: lo que no se puede leer bien no se sube
    if (!codigo) f.motivos.push('Falta el SKU');
    else if (esNotacionCientifica(codigo)) f.motivos.push(`SKU en notación científica (${codigo}): formatee la columna como Texto`);
    else if (/\s/.test(codigo)) f.motivos.push('El SKU tiene espacios');
    if (!descripcion) f.motivos.push('Falta la descripción');
    if (Number.isNaN(factorMaestro(factorTxt))) f.motivos.push(`Factor inválido: "${factorTxt}"`);
    if (Number.isNaN(precioNum)) f.motivos.push(`Precio no es un número: "${texto(precioCelda)}"`);
    else if (precioNum === -1) f.motivos.push(`Precio negativo: "${texto(precioCelda)}"`);
    if (descripcion.length > 250) f.motivos.push('Descripción muy larga (máx. 250)');
    CAMPOS_TEXTO.forEach((k) => {
      if (f[k].length > MAX_TEXTO_MAESTRO) f.motivos.push(`${ETIQUETA_MAESTRO[k]} muy largo (máx. ${MAX_TEXTO_MAESTRO})`);
    });
    if (f.motivos.length) f.status = 'INVALIDA';
    filas.push(f);
    if (!f.status) {
      if (ultima.has(codigo)) {
        const previa = ultima.get(codigo);
        previa.status = 'DUPLICADA';
        previa.motivos.push(`Se repite en la fila ${f.filaExcel}: se usa esa`);
      }
      ultima.set(codigo, f);
    }
  }

  ultima.forEach((f) => {
    const m = actual.get(f.codigo);
    const fac = factorMaestro(f.factor);
    if (!m) {
      f.status = 'NUEVO';
      if (!f.um) f.avisos.push('Sin UM: no servirá para "Agregar línea"');
      if (fac === null) f.avisos.push('Sin factor: no servirá para "Agregar línea"');
      if (columnas.precio && f.precio === null) f.avisos.push('Sin precio: el Dashboard no lo podrá valorizar si el AS400 no trae valor');
      if (f.precio === 0) f.avisos.push('Precio 0: el Dashboard lo marcará como SKU con valor 0');
      return;
    }
    f.antes = valoresMaestro(m);
    if (texto(m.sku_desc) !== f.descripcion) f.cambios.push('descripcion');
    if (f.um && f.um !== texto(m.sku_um).toUpperCase()) f.cambios.push('um');
    if (fac !== null && !mismoFactor(fac, m.sku_fac)) f.cambios.push('factor');
    if (f.precio !== null && !mismoFactor(f.precio, m.precio_unit)) {
      f.cambios.push('precio');
      const antes = Number(m.precio_unit);
      if (antes > 0 && Math.abs(f.precio - antes) / antes > ALERTA_PRECIO) {
        f.alerta = true;
        const v = ((f.precio - antes) * 100) / antes;
        f.avisos.push(`Precio cambia ${v > 0 ? '+' : ''}${v.toLocaleString('es-PE', { maximumFractionDigits: 0 })}%: revise antes de subir`);
      }
    }
    if (f.precio === 0 && f.cambios.includes('precio')) f.avisos.push('Precio pasa a 0: el Dashboard lo marcará como SKU con valor 0');
    CAMPOS_TEXTO.forEach((k) => {
      if (f[k] && f[k] !== texto(f.antes[k])) f.cambios.push(k);
    });
    f.status = f.cambios.length ? 'CAMBIO' : 'IGUAL';
  });
  filas.columnas = columnas;
  return filas;
}

const TRAMO_MAESTRO = 1000;

/**
 * Sube las filas NUEVO / CAMBIO elegidas en la previsualización, en tramos de 1000 (7 000+ SKU
 * no caben en una llamada). onProgreso(subidas, total) para mostrar el avance.
 */
export async function subirMaestro(filas, { onProgreso } = {}) {
  const payload = filas.map((f) => ({
    codigo: f.codigo,
    descripcion: f.descripcion,
    um: f.um,
    factor: f.factor,
    precio: precioValido(f.precio) ? String(f.precio) : '',
    negocio: f.negocio || '',
    negocio_desc: f.negocioDesc || '',
    commodity: f.commodity || '',
  }));
  const total = { nuevos: 0, actualizados: 0, sin_cambios: 0, invalidos: 0 };
  try {
    for (let i = 0; i < payload.length; i += TRAMO_MAESTRO) {
      onProgreso?.(i, payload.length);
      const res = await rpc('ciclico_cargar_maestro', { p_filas: payload.slice(i, i + TRAMO_MAESTRO) }, { tiempoMax: 120000 });
      total.nuevos += res?.nuevos ?? res?.procesados ?? 0;
      total.actualizados += res?.actualizados || 0;
      total.sin_cambios += res?.sin_cambios || 0;
      total.invalidos += res?.invalidos || 0;
    }
    onProgreso?.(payload.length, payload.length);
  } finally {
    // Aunque falle a la mitad, lo que ya subió debe verse en las demás pantallas
    if (total.nuevos + total.actualizados) emitir(EVENTOS.MAESTRO_ACTUALIZADO, { codigos: null });
  }
  await refrescarMaestro();
  return total;
}

const ENCABEZADO_MAESTRO = ['SKU', 'Descripción', 'UM', 'Factor', 'Precio unitario', 'Negocio', 'Descripción negocio', 'Commodity'];
const ANCHOS_MAESTRO = [14, 40, 8, 8, 15, 12, 26, 20];

/** Hoja con SKU, negocio y commodity como TEXTO (Excel no los pasa a notación científica). */
function hojaMaestro(XLSX, filas, extra = [], anchosExtra = []) {
  const hoja = XLSX.utils.aoa_to_sheet([[...ENCABEZADO_MAESTRO, ...extra], ...filas]);
  const rango = XLSX.utils.decode_range(hoja['!ref']);
  for (let r = 1; r <= rango.e.r; r++) {
    [0, 5].forEach((c) => {
      const celda = hoja[XLSX.utils.encode_cell({ r, c })];
      if (celda) {
        celda.t = 's';
        celda.v = String(celda.v);
        celda.z = '@';
      }
    });
    const precio = hoja[XLSX.utils.encode_cell({ r, c: 4 })];
    if (precio && precio.t === 'n') precio.z = '#,##0.00####';
  }
  hoja['!cols'] = [...ANCHOS_MAESTRO, ...anchosExtra].map((wch) => ({ wch }));
  return hoja;
}

export async function descargarPlantillaMaestro() {
  const XLSX = await import('xlsx');
  const hoja = hojaMaestro(XLSX, [
    ['7010040059', 'PRODUCTO EJEMPLO 500 ML', 'CJ', 12, 25.5, '10', 'CONSUMO MASIVO', 'BEBIDAS'],
    ['7007070947', 'PRODUCTO EJEMPLO 1 KG', 'UND', 1, 4.1, '20', 'INDUSTRIAL', 'QUIMICOS'],
    ['7007031321', 'PRODUCTO EJEMPLO X 6', 'PAQ', 6, '', '', '', ''],
  ]);
  const ayuda = XLSX.utils.aoa_to_sheet([
    ['Columna', 'Obligatoria', 'Formato', 'Si se deja vacía'],
    ['SKU', 'Sí', 'Texto (formatee la columna como Texto para no perder dígitos)', 'La fila no se sube'],
    ['Descripción', 'Sí', 'Texto', 'La fila no se sube'],
    ['UM', 'Para "Agregar línea"', 'CJ, UND, PAQ…', 'Conserva la UM actual'],
    ['Factor', 'Para "Agregar línea"', 'Número mayor a 0', 'Conserva el factor actual'],
    ['Precio unitario', 'No', 'Número en soles, 0 o mayor (ej. 12.50). 0 = SKU con valor 0', 'Conserva el precio actual'],
    ['Negocio', 'No', 'Texto', 'Conserva el negocio actual'],
    ['Descripción negocio', 'No', 'Texto', 'Conserva la descripción actual'],
    ['Commodity', 'No', 'Texto', 'Conserva el commodity actual'],
    [],
    ['El Dashboard valorizado usa el precio del AS400; si el AS400 no trae valor para un SKU, usa este precio unitario.'],
    ['Si el precio cambia más de ±50 % respecto al actual (incluido pasar a 0), la fila queda sin marcar para que la revise antes de subir.'],
    ['Los SKU con precio 0 se suben en 0; el Dashboard los avisa como "SKU con valor en 0".'],
  ]);
  ayuda['!cols'] = [20, 20, 58, 30].map((wch) => ({ wch }));
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Maestro SKU');
  XLSX.utils.book_append_sheet(libro, ayuda, 'Instrucciones');
  XLSX.writeFile(libro, 'Plantilla_Maestro_SKU.xlsx');
}

/** Descarga el maestro (o lo filtrado) en el mismo formato de la plantilla: se edita y se vuelve a subir. */
export async function exportarMaestro(filas) {
  const XLSX = await import('xlsx');
  const hoja = hojaMaestro(
    XLSX,
    filas.map((m) => [
      m.sku_code, m.sku_desc, m.sku_um || '', m.sku_fac ?? '', m.precio_unit === null || m.precio_unit === undefined ? '' : Number(m.precio_unit),
      m.negocio || '', m.negocio_desc || '', m.commodity || '', m.origen || '', formatearFechaHora(m.updated_at), m.updated_by_nombre || '',
    ]),
    ['Origen', 'Actualizado', 'Actualizado por'],
    [10, 17, 24],
  );
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Maestro SKU');
  const hoy = new Date();
  XLSX.writeFile(libro, `Maestro_SKU_${hoy.getFullYear()}${pad2(hoy.getMonth() + 1)}${pad2(hoy.getDate())}.xlsx`);
}

export async function refrescarMaestro() {
  if (!navigator.onLine) return;
  try {
    await sincronizarTabla({
      tabla: TABLA_MAESTRO,
      columnas: COLUMNAS_MAESTRO,
      clave: 'sku_code',
      tablaLocal: localDb.ciclico_maestro,
      esPendiente: () => false,
      conEliminados: true,
    });
  } catch (err) {
    console.warn('No se pudo actualizar el maestro de SKU:', err);
  }
}

export async function buscarSkuMaestro(sku) {
  const codigo = texto(sku).toUpperCase();
  if (!codigo) return null;
  const local = await localDb.ciclico_maestro.get(codigo);
  if (local) return local;
  if (!navigator.onLine) return null;
  const { data } = await supabase.from(TABLA_MAESTRO).select('sku_code, sku_desc, sku_um, sku_fac').eq('sku_code', codigo).maybeSingle();
  if (data) await localDb.ciclico_maestro.put(data);
  return data || null;
}

// ---------------------------------------------------------------------------------------------
// Conteo ciego
// ---------------------------------------------------------------------------------------------
const claveMeta = (code) => `ciclico_meta_${code}`;
const leerMeta = (code) => {
  try {
    return JSON.parse(localStorage.getItem(claveMeta(code)) || 'null');
  } catch {
    return null;
  }
};

/**
 * Toma la ficha en el servidor (Pendiente → En progreso) y deja sus líneas en Dexie, sin pisar
 * lo que el contador escribió y aún no subió. Sin internet abre la copia local (si la tomó antes).
 * Devuelve { load_code, order_group, conteo, offline }.
 * Lanza { negocio: true, message } si el servidor la rechaza (cerrada, ocupada por otro...).
 */
export async function abrirFicha(loadCode) {
  const usuario = obtenerUsuarioCiclico();
  // Poka-yoke: si ya finalizó sin internet, no se puede volver a editar hasta que se suba
  const finalPendiente = await localDb.sync_queue
    .filter((i) => i.tabla === TABLA_COLA && i.operacion === 'FINALIZAR' && i.payload?.load_code === loadCode)
    .count();
  if (finalPendiente) {
    const e = new Error('Ya finalizaste este conteo sin internet. Se enviará solo cuando vuelva la conexión; no se puede volver a editar.');
    e.negocio = true;
    throw e;
  }
  try {
    if (!navigator.onLine) throw new TypeError('Failed to fetch');
    const res = await rpc('ciclico_tomar_ficha', { p_load_code: loadCode });
    await guardarLineasServidor(loadCode, res.conteo, res.lineas || []);
    const meta = { load_code: loadCode, order_group: res.order_group, conteo: res.conteo, dni: usuario.dni };
    localStorage.setItem(claveMeta(loadCode), JSON.stringify(meta));
    return { ...meta, offline: false };
  } catch (err) {
    if (esErrorNegocio(err)) {
      const e = new Error(mensajeError(err), { cause: err });
      e.negocio = true;
      throw e;
    }
    const meta = leerMeta(loadCode);
    const hay = meta && meta.dni === usuario.dni
      ? await localDb.ciclico_conteo.where('[load_code+conteo]').equals([loadCode, meta.conteo]).count()
      : 0;
    if (hay > 0) return { ...meta, offline: true };
    throw new Error('Sin conexión y esta ficha no está guardada en el celular. Ábrela una vez con internet.', { cause: err });
  }
}

async function guardarLineasServidor(loadCode, conteo, lineas) {
  await localDb.transaction('rw', localDb.ciclico_conteo, async () => {
    const locales = await localDb.ciclico_conteo.where('load_code').equals(loadCode).toArray();
    const porId = new Map(locales.map((l) => [l.uuid, l]));
    const servidor = new Set();
    const filas = lineas.map((l, i) => {
      servidor.add(l.uuid);
      const local = porId.get(l.uuid);
      const conservar = local && local.conteo === conteo && local._estado !== 'ok';
      return {
        ...l,
        load_code: loadCode, // el servidor no lo manda por línea; la pantalla busca por [load_code+conteo]
        conteo,
        _orden: i,
        qty: conservar ? local.qty : l.qty === null || l.qty === undefined ? '' : String(l.qty),
        coment: conservar ? local.coment : l.coment || '',
        t: conservar ? local.t : l.t || null,
        _estado: conservar ? local._estado : 'ok',
      };
    });
    // Se quitan las líneas que ya no aplican (otro conteo, eliminadas), salvo las que esperan subir
    const sobran = locales.filter((l) => !servidor.has(l.uuid) && (l._estado === 'ok' || l.conteo !== conteo)).map((l) => l.uuid);
    if (sobran.length) await localDb.ciclico_conteo.bulkDelete(sobran);
    await localDb.ciclico_conteo.bulkPut(filas);
  });
}

/** Lo que el contador escribe: se guarda en Dexie en el acto (nada se pierde). */
export async function registrarLineaLocal(uuid, cambios) {
  await localDb.ciclico_conteo.update(uuid, { ...cambios, t: new Date().toISOString(), _estado: 'pendiente' });
}

// Un envío a la vez por ficha; si llegan cambios mientras tanto, se hace otra vuelta al terminar
const enCurso = new Map();

const itemDeLinea = (l) => ({ id: l.uuid, qty: l.qty ?? '', coment: l.coment ?? '', t: l.t });

async function marcarEnviadas(items, estadoPrevio) {
  await localDb.transaction('rw', localDb.ciclico_conteo, async () => {
    const actuales = await localDb.ciclico_conteo.bulkGet(items.map((i) => i.id));
    const listas = actuales
      .map((l, k) => (l && l.t === items[k].t && estadoPrevio.includes(l._estado) ? { ...l, _estado: 'ok' } : null))
      .filter(Boolean);
    if (listas.length) await localDb.ciclico_conteo.bulkPut(listas);
  });
}

const hayColaCiclico = async () => (await localDb.sync_queue.filter((i) => i.tabla === TABLA_COLA).count()) > 0;

async function encolar(operacion, payload) {
  // AVANCE se fusiona con el último pendiente de la misma ficha (solo si es el último de la cola,
  // así se respeta el orden respecto de líneas agregadas y finalizaciones)
  if (operacion === 'AVANCE') {
    const cola = await localDb.sync_queue.filter((i) => i.tabla === TABLA_COLA).sortBy('id');
    const ultimo = cola[cola.length - 1];
    if (ultimo && ultimo.operacion === 'AVANCE' && ultimo.payload?.load_code === payload.load_code && ultimo.payload?.conteo === payload.conteo) {
      const porId = new Map(ultimo.payload.items.map((i) => [i.id, i]));
      payload.items.forEach((i) => porId.set(i.id, i));
      await localDb.sync_queue.update(ultimo.id, { payload: { ...ultimo.payload, items: [...porId.values()] } });
      return;
    }
  }
  await localDb.sync_queue.add({ tabla: TABLA_COLA, operacion, payload });
}

/**
 * Envía en segundo plano lo que el contador escribió (líneas en estado 'pendiente').
 * Devuelve { estado: 'ok' | 'offline' | 'nada', error? }. Lanza error de negocio (ficha ya no es tuya...).
 */
export async function enviarAvance(loadCode, conteo) {
  const clave = `${loadCode}|${conteo}`;
  if (enCurso.has(clave)) {
    enCurso.get(clave).otraVuelta = true;
    return enCurso.get(clave).promesa;
  }
  const control = { otraVuelta: false, promesa: null };
  control.promesa = (async () => {
    let resultado = { estado: 'nada' };
    do {
      control.otraVuelta = false;
      // Por el índice _estado: solo lee las pocas líneas pendientes, no las miles de la ficha
      const pendientes = await localDb.ciclico_conteo
        .where('_estado')
        .equals('pendiente')
        .filter((l) => l.load_code === loadCode && l.conteo === conteo)
        .toArray();
      if (!pendientes.length) break;
      const items = pendientes.map(itemDeLinea);
      let sinSesion = false;

      if (navigator.onLine && !(await hayColaCiclico())) {
        try {
          await rpc('ciclico_guardar_avance', { p_load_code: loadCode, p_conteo: conteo, p_items: items, p_finalizar: false });
          await marcarEnviadas(items, ['pendiente']);
          resultado = { estado: 'ok' };
          continue;
        } catch (err) {
          if (esErrorNegocio(err)) {
            // La ficha ya no es de este contador (liberada/reiniciada/cerrada): manda el servidor.
            // Antes de soltarla se guarda una copia de lo contado para poder recuperarlo.
            registrarRechazo({ operacion: 'AVANCE', payload: { load_code: loadCode } }, err, await lineasSinSubir(loadCode));
            await cerrarFichaLocal(loadCode);
            const e = new Error(mensajeError(err), { cause: err });
            e.negocio = true;
            throw e;
          }
          sinSesion = esErrorSesion(err);
          console.warn(sinSesion ? 'Sesión vencida al guardar avance, queda en el celular:' : 'Sin conexión al guardar avance, queda en cola:', err);
        }
      }
      await encolar('AVANCE', { load_code: loadCode, conteo, items });
      await localDb.ciclico_conteo.bulkPut(pendientes.map((l) => ({ ...l, _estado: 'cola' })));
      resultado = { estado: 'offline', sinSesion };
      if (sinSesion) break; // sin sesión no tiene sentido reintentar ahora
      if (navigator.onLine) sincronizarCiclicoPendientes().catch(() => {});
    } while (control.otraVuelta);
    return resultado;
  })();
  enCurso.set(clave, control);
  try {
    return await control.promesa;
  } finally {
    enCurso.delete(clave);
  }
}

/**
 * Finaliza el conteo. Valida que todas las líneas tengan cantidad. Devuelve { offline, estado }.
 */
export async function finalizarConteo(loadCode, conteo) {
  const lineas = await localDb.ciclico_conteo.where('[load_code+conteo]').equals([loadCode, conteo]).toArray();
  if (!lineas.length) throw new Error('No hay líneas en esta ficha.');
  const faltan = lineas.filter((l) => texto(l.qty) === '');
  if (faltan.length) throw new Error(`Faltan ${faltan.length} línea(s) por contar.`);
  const invalidas = lineas.filter((l) => !validarCantidad(l.qty).ok);
  if (invalidas.length) throw new Error(`Hay ${invalidas.length} cantidad(es) inválida(s). Corrígelas antes de finalizar.`);

  // Termina cualquier envío en curso antes de cerrar
  await enviarAvance(loadCode, conteo).catch((e) => {
    if (e.negocio) throw e;
  });

  const items = lineas.map(itemDeLinea);
  const payload = { load_code: loadCode, conteo, items, finalizado_en: new Date().toISOString() };

  if (navigator.onLine && !(await hayColaCiclico())) {
    try {
      const res = await rpc('ciclico_guardar_avance', {
        p_load_code: loadCode,
        p_conteo: conteo,
        p_items: items,
        p_finalizar: true,
        p_finalizado_en: payload.finalizado_en,
      });
      await cerrarFichaLocal(loadCode);
      refrescarFichas({ forzar: true });
      return { offline: false, estado: res?.estado };
    } catch (err) {
      if (esErrorNegocio(err)) throw new Error(mensajeError(err), { cause: err });
      console.warn('Sin conexión al finalizar, queda en cola:', err);
    }
  }
  await encolar('FINALIZAR', payload);
  await localDb.ciclico_conteo.bulkPut(lineas.map((l) => ({ ...l, _estado: 'cola' })));
  if (navigator.onLine) sincronizarCiclicoPendientes().catch(() => {});
  return { offline: true };
}

async function cerrarFichaLocal(loadCode) {
  await localDb.ciclico_conteo.where('load_code').equals(loadCode).delete();
  localStorage.removeItem(claveMeta(loadCode));
}

/**
 * Agrega una línea N. Se ve al instante (Dexie) y se sube (o queda en cola).
 * datos: { ubicacion, codigo, descripcion, lote, fechaVencimiento, um, factor, cantidad }
 */
export async function agregarLinea(loadCode, conteo, datos) {
  const ubi = texto(datos.ubicacion).toUpperCase();
  const sku = texto(datos.codigo).toUpperCase();
  const lote = texto(datos.lote).toUpperCase() || '-';
  const venc = texto(datos.fechaVencimiento) || '-';
  const lineas = await localDb.ciclico_conteo.where('load_code').equals(loadCode).toArray();
  // Mismo lote con otro vencimiento (otro día) es otra línea
  const repetida = lineas.find(
    (l) =>
      texto(l.ubic_code).toUpperCase() === ubi &&
      texto(l.sku_code).toUpperCase() === sku &&
      (texto(l.sku_lote).toUpperCase() || '-') === lote &&
      (texto(l.sku_fech_vencimiento) || '-') === venc,
  );
  if (repetida) throw new Error(`La ubicación ${ubi} con el código ${sku}, lote ${lote} y vencimiento ${venc} ya está en la ficha. Cuéntala en su línea.`);

  const uuid = nuevoUuid();
  const t = new Date().toISOString();
  const p = {
    ubicacion: ubi,
    codigo: sku,
    descripcion: texto(datos.descripcion),
    lote,
    fecha_vencimiento: texto(datos.fechaVencimiento),
    um: texto(datos.um).toUpperCase(),
    factor: texto(datos.factor),
    cantidad: texto(datos.cantidad),
  };
  const fila = {
    uuid,
    load_code: loadCode,
    conteo,
    line_status: 'N',
    ubic_code: ubi,
    sku_code: sku,
    sku_desc: p.descripcion,
    sku_lote: lote,
    sku_fech_vencimiento: p.fecha_vencimiento,
    sku_um: p.um,
    sku_fac: p.factor,
    qty: p.cantidad,
    coment: '',
    t,
    _orden: 100000 + lineas.length,
    _estado: 'cola',
  };
  await localDb.ciclico_conteo.put(fila);

  const payload = { load_code: loadCode, conteo, uuid, datos: p, t };
  if (navigator.onLine && !(await hayColaCiclico())) {
    try {
      await rpc('ciclico_agregar_linea', { p_uuid: uuid, p_load_code: loadCode, p_conteo: conteo, p_datos: p, p_t: t });
      await localDb.ciclico_conteo.update(uuid, { _estado: 'ok' });
      return { offline: false };
    } catch (err) {
      if (esErrorNegocio(err)) {
        await localDb.ciclico_conteo.delete(uuid);
        throw new Error(mensajeError(err), { cause: err });
      }
      console.warn('Sin conexión al agregar línea, queda en cola:', err);
    }
  }
  await encolar('AGREGAR', payload);
  if (navigator.onLine) sincronizarCiclicoPendientes().catch(() => {});
  return { offline: true };
}

// ---------------------------------------------------------------------------------------------
// Sincronizador de la cola (lo llama useSync al volver internet y al abrir la app)
// ---------------------------------------------------------------------------------------------
let sincronizando = null;

export function sincronizarCiclicoPendientes() {
  sincronizando ??= (async () => {
    if (!navigator.onLine) return { synced: 0, failed: 0 };
    // Sin sesión no se envía nada: la cola queda intacta en el celular hasta volver a iniciar sesión
    if (!(await haySesion())) return { synced: 0, failed: 0, sinSesion: true };
    let synced = 0;
    let failed = 0;
    const cola = await localDb.sync_queue.filter((i) => i.tabla === TABLA_COLA).sortBy('id');
    for (const item of cola) {
      const p = item.payload || {};
      try {
        if (item.operacion === 'AGREGAR') {
          await rpc('ciclico_agregar_linea', { p_uuid: p.uuid, p_load_code: p.load_code, p_conteo: p.conteo, p_datos: p.datos, p_t: p.t });
          await localDb.ciclico_conteo.where('uuid').equals(p.uuid).modify((l) => {
            if (l._estado === 'cola') l._estado = 'ok';
          });
        } else {
          const finalizar = item.operacion === 'FINALIZAR';
          await rpc('ciclico_guardar_avance', {
            p_load_code: p.load_code,
            p_conteo: p.conteo,
            p_items: p.items || [],
            p_finalizar: finalizar,
            p_finalizado_en: p.finalizado_en || null,
          });
          if (finalizar) await cerrarFichaLocal(p.load_code);
          else await marcarEnviadas(p.items || [], ['cola']);
        }
        await localDb.sync_queue.delete(item.id);
        synced++;
      } catch (err) {
        if (esErrorNegocio(err)) {
          // El servidor no lo acepta (ficha reiniciada, liberada, eliminada...): no se reintenta
          console.warn('Cíclico: el servidor rechazó un pendiente', item, err);
          registrarRechazo(item, err, p.load_code ? await lineasSinSubir(p.load_code) : []);
          await localDb.sync_queue.delete(item.id);
          if (p.uuid) await localDb.ciclico_conteo.delete(p.uuid);
          else if (p.load_code) await cerrarFichaLocal(p.load_code);
          failed++;
          continue;
        }
        console.error('Error sincronizando cíclico:', err);
        failed++;
        break; // se respeta el orden: lo demás espera al próximo intento
      }
    }
    return { synced, failed };
  })().finally(() => {
    sincronizando = null;
  });
  return sincronizando;
}

// ---------------------------------------------------------------------------------------------
// Administración (detalle, editar, liberar, habilitar, reiniciar, eliminar, exportar)
// ---------------------------------------------------------------------------------------------
export async function obtenerDetalleFicha(loadCode) {
  const [{ data: ficha, error: e1 }, { data: lineas, error: e2 }] = await Promise.all([
    supabase.from(TABLA_FICHAS).select(COLUMNAS_FICHAS).eq('load_code', loadCode).maybeSingle(),
    supabase.from('ciclico_lineas').select('*').eq('load_code', loadCode).order('line_status').order('id'),
  ]);
  if (e1) throw e1;
  if (e2) throw e2;
  if (!ficha) throw new Error('Ficha no encontrada.');
  return { ficha, lineas: lineas || [] };
}

const accionAdmin = async (fn, loadCode, extra = {}) => {
  try {
    const res = await rpc(fn, { p_load_code: loadCode, ...extra });
    refrescarFichas({ forzar: true });
    return res;
  } catch (err) {
    throw new Error(mensajeError(err), { cause: err });
  }
};
export const liberarFicha = (code) => accionAdmin('ciclico_liberar_ficha', code);
export const habilitarSiguienteConteo = (code) => accionAdmin('ciclico_habilitar_siguiente', code);
/**
 * Ejecuta una acción de administrador (RPC con p_load_code) en varias fichas a la vez. Va de a
 * pocas en paralelo y refresca la lista una sola vez al final. Una ficha que falla no detiene al resto.
 * Devuelve { ok: [{ load_code, ...respuesta }], errores: [{ load_code, mensaje }] }.
 */
async function accionEnLote(fn, loadCodes, onProgreso) {
  const ok = [];
  const errores = [];
  let i = 0;
  let hechas = 0;
  const trabajador = async () => {
    while (i < loadCodes.length) {
      const code = loadCodes[i++];
      try {
        const res = await rpc(fn, { p_load_code: code });
        ok.push({ ...(res || {}), load_code: code });
      } catch (err) {
        errores.push({ load_code: code, mensaje: mensajeError(err) });
      }
      onProgreso?.(++hechas, loadCodes.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, loadCodes.length) }, trabajador));
  await refrescarFichas({ forzar: true }).catch(() => {});
  return { ok, errores };
}
/** Habilita el siguiente conteo (2do o 3er) de varias fichas No conforme a la vez. */
export const habilitarSiguienteConteoVarios = (loadCodes, onProgreso) => accionEnLote('ciclico_habilitar_siguiente', loadCodes, onProgreso);
/** Deshace "Habilitar 2do/3er conteo": fichas Pendientes vuelven al conteo anterior (No conforme). */
export const revertirConteo = (code) => accionAdmin('ciclico_revertir_conteo', code);
export const revertirConteoVarios = (loadCodes, onProgreso) => accionEnLote('ciclico_revertir_conteo', loadCodes, onProgreso);
export const reiniciarFicha = (code) => accionAdmin('ciclico_reiniciar', code);
/** Borra solo el conteo vigente (1, 2 o 3): la ficha queda Pendiente en ese mismo conteo. */
export const borrarConteo = (code, conteo) => accionAdmin('ciclico_borrar_conteo', code, { p_conteo: conteo });
/** Corrige cantidades del último conteo (solo SUPERADMIN, ficha cerrada). cambios: [{ id: uuid, qty }] */
export const editarConteo = (code, conteo, cambios) => accionAdmin('ciclico_editar_conteo', code, { p_conteo: conteo, p_cambios: cambios });
/** Elimina una línea N agregada por error (solo SUPERADMIN, ficha no En progreso). */
export const eliminarLineaN = (code, uuid) => accionAdmin('ciclico_eliminar_linea', code, { p_uuid: uuid });
/** Agrega una línea N que no agregaron, en el último conteo (solo SUPERADMIN, ficha cerrada). */
export const agregarLineaAdmin = (code, datos) =>
  accionAdmin('ciclico_agregar_linea_admin', code, {
    p_datos: {
      ubicacion: texto(datos.ubicacion).toUpperCase(),
      codigo: texto(datos.codigo).toUpperCase(),
      descripcion: texto(datos.descripcion),
      lote: texto(datos.lote).toUpperCase() || '-',
      fecha_vencimiento: texto(datos.fechaVencimiento),
      um: texto(datos.um).toUpperCase(),
      factor: texto(datos.factor),
      cantidad: texto(datos.cantidad),
    },
  });
export const eliminarFicha = async (code) => {
  const res = await accionAdmin('ciclico_eliminar', code);
  await localDb.ciclico_fichas.delete(code);
  return res;
};
export const actualizarSistema = (code, cambios) => accionAdmin('ciclico_actualizar_sistema', code, { p_cambios: cambios });

/** Exporta las líneas de las fichas indicadas (columnas de la base). Solo administradores. */
export async function exportarFichas(loadCodes, nombreArchivo) {
  if (!loadCodes.length) throw new Error('No hay fichas para exportar.');
  const lineas = [];
  for (let i = 0; i < loadCodes.length; i += 100) {
    const tramo = loadCodes.slice(i, i + 100);
    for (let desde = 0; ; desde += 1000) {
      const { data, error } = await supabase
        .from('ciclico_lineas')
        .select('*')
        .in('load_code', tramo)
        .order('id')
        .range(desde, desde + 999);
      if (error) throw error;
      lineas.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
  }
  if (!lineas.length) throw new Error('No se encontraron líneas para exportar.');

  const XLSX = await import('xlsx');
  // Formato fijo: fila 1 vacía, cabecera en la fila 2 y datos desde la fila 3
  const enc = [
    'ID', 'load_code', 'registry_date', 'registry_by', 'line_status', 'order_group', 'ubic_code', 'sku_code',
    'sku_desc', 'sku_lote', 'sku_um', 'sku_fac', 'sku_qty', 'ubic_status',
    'check1_qty', 'date_time_1', 'check1_by', 'check2_qty', 'date_time_2', 'check2_by',
    'check3_qty', 'date_time_3', 'check3_by', 'check_coment',
  ];
  const f = formatearFechaHora;
  const filas = lineas.map((l) => [
    l.id, l.load_code, f(l.registry_date), l.registry_by, l.line_status, l.order_group, l.ubic_code, l.sku_code,
    l.sku_desc, l.sku_lote, l.sku_um, l.sku_fac, l.sku_qty, l.ubic_status || '',
    l.check1_qty, f(l.date_time_1), l.check1_by || '', l.check2_qty, f(l.date_time_2), l.check2_by || '',
    l.check3_qty, f(l.date_time_3), l.check3_by || '', l.check_coment || '',
  ]);
  const hoja = XLSX.utils.aoa_to_sheet([[], enc, ...filas]);
  hoja['!ref'] = `A1:${XLSX.utils.encode_col(enc.length - 1)}${filas.length + 2}`; // que la hoja empiece en A1 (fila 1 vacía)
  hoja['!cols'] = enc.map((h) => ({ wch: Math.max(10, Math.min(36, h.length + 4)) }));
  hoja['!cols'][enc.indexOf('sku_desc')] = { wch: 40 };
  hoja['!autofilter'] = { ref: `A2:${XLSX.utils.encode_col(enc.length - 1)}2` };
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Conteo Ciclico');
  const hoy = new Date();
  XLSX.writeFile(libro, nombreArchivo || `Conteo_Ciclico_${hoy.getFullYear()}${pad2(hoy.getMonth() + 1)}${pad2(hoy.getDate())}_${pad2(hoy.getHours())}${pad2(hoy.getMinutes())}.xlsx`);
  return lineas.length;
}

// Utilidades compartidas con la conciliación (conciliacionService.js)
export { rpc as rpcCiclico, leerMatriz, encabezado };
