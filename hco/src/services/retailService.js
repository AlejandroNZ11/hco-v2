import { supabase } from '../config/supabaseClient';
import { localDb } from './localDb';

/**
 * AUDITORÍA RETAIL (migrada desde el módulo propio de Auditoria Retail)
 * ------------------------------------------------------------------------------------------
 * - Clientes y reporte viven en Dexie: la pantalla abre al instante, con o sin internet, y se
 *   refresca en segundo plano.
 * - Conteo: cada escaneo se guarda AL INSTANTE en Dexie con un uuid generado en el celular y en
 *   segundo plano (~0,6 s) se sube con upsert por uuid (reintentar nunca duplica). Sin internet
 *   queda en cola (sync_queue) y se sube sola al volver (useSync → sincronizarRetailPendientes).
 * - El servidor llena auditor, lote y "usuario/fecha registra/actualiza" (ver
 *   sql/hco_auditoria_retail.sql). El navegador nunca los manda.
 */

export const TABLA_COLA = 'retail_conteo_items';
const TIEMPO_MAX_MS = 15000;

// ---------------------------------------------------------------------------------------------
// Usuario y permisos (mismos permisos que el módulo original + roles de HCO)
// ---------------------------------------------------------------------------------------------
const claveArea = (areaId) => `retail_area_${areaId ?? ''}`;

/** Guarda en el equipo el nombre del área del usuario (para saber si es OUTBOUND, también sin internet). */
export async function asegurarAreaUsuario() {
  const { areaId } = obtenerUsuarioRetail();
  if (!areaId || localStorage.getItem(claveArea(areaId)) || !navigator.onLine) return false;
  const { data } = await supabase.from('areas').select('nombre').eq('id', areaId).maybeSingle();
  if (!data?.nombre) return false;
  localStorage.setItem(claveArea(areaId), data.nombre);
  return true;
}

export function obtenerUsuarioRetail() {
  const raw = localStorage.getItem('authUser') || sessionStorage.getItem('authUser');
  let u;
  try {
    u = raw ? JSON.parse(raw) : null;
  } catch {
    u = null;
  }
  const rol = String(u?.rol || 'USUARIO').trim().toUpperCase();
  const todo = ['SUPERADMIN', 'ADMIN'].includes(rol);
  const area = String(u?.area_nombre || u?.area || localStorage.getItem(claveArea(u?.area_id)) || '').toUpperCase();
  return {
    id: u?.id || null,
    nombre: u?.nombre || u?.usuario || 'Usuario',
    rol,
    areaId: u?.area_id || null,
    // QUERY: ADMIN del área OUTBOUND (SUPERADMIN siempre). El servidor lo vuelve a validar.
    puedeCargarQuery: rol === 'SUPERADMIN' || (rol === 'ADMIN' && area.includes('OUTBOUND')),
    puedeAuditar: rol === 'SUPERADMIN' || ['USUARIO', 'ADMIN', 'SUPERVISOR'].includes(rol), // conteo, procesar, descargar, reiniciar, editar datos, forzar N1
    puedeEnVivo: todo || rol === 'SUPERVISOR',
    puedeMaestra: todo || rol === 'SUPERVISOR',
    comentaSiempre: todo, // el auditor solo comenta mientras no haya descargado
  };
}

// ---------------------------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------------------------
export const texto = (v) => (v === null || v === undefined ? '' : String(v).replace(/\u00A0/g, ' ').trim());
export const limpiarCodigo = (v) => texto(v).replace(/^0+/, '');
export const numero = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/\u00A0/g, ' ').replace(',', '.').trim());
  return Number.isFinite(n) ? n : null;
};
const pad2 = (n) => String(n).padStart(2, '0');
export const formatearFechaHora = (f) => {
  if (!f) return '';
  const d = new Date(f);
  if (Number.isNaN(d.getTime())) return String(f);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
export const nuevoUuid = () =>
  crypto?.randomUUID
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

/** Logos del módulo viejo ("IMG/SODIMAC.jpg") → /img/retail/SODIMAC.jpg */
export function logoCliente(url) {
  const u = texto(url);
  if (!u) return '/img/logo.png';
  if (/^https?:\/\//i.test(u) || u.startsWith('/')) return u;
  return `/img/retail/${u.replace(/^\.?\/?IMG\//i, '')}`;
}

export const esPredistribuido = (cliente) => texto(cliente?.nombre).toUpperCase().includes('PREDISTRIBUIDO');

/** Etiquetas del conteo según el flujo (en Predistribuido: bulto = Paleta, tienda = LPN). */
export const etiquetasConteo = (predi) =>
  predi
    ? { primero: 'bulto', segundo: 'tienda', bulto: 'Paleta', tienda: 'LPN', unicos: 'LPN únicos' }
    : { primero: 'tienda', segundo: 'bulto', bulto: 'Pallet', tienda: 'Tienda', unicos: 'Pallets únicos' };

// ---------------------------------------------------------------------------------------------
// Errores y llamadas al servidor
// ---------------------------------------------------------------------------------------------
export const esErrorSesion = (e) =>
  ['28000', 'PGRST301', 'PGRST302'].includes(e?.code) || e?.status === 401 ||
  /sesi[oó]n no v[aá]lida|jwt|not authenticated|refresh token|permission denied for function/i.test(String(e?.message || ''));
const esErrorNegocio = (e) =>
  ['P0001', '22P02', '23514', '23503', '23505', '42501'].includes(e?.code) && !esErrorSesion(e);
export const esErrorRed = (e) =>
  !navigator.onLine || (!esErrorNegocio(e) && /fetch|network|load failed|timeout|aborted/i.test(String(e?.message || e)));
export const mensajeError = (e) => String(e?.message || e || 'Error desconocido').replace(/^TypeError:\s*/, '');

async function renovarSesion() {
  try {
    const { data } = await supabase.auth.refreshSession();
    return !!data?.session;
  } catch {
    return false;
  }
}

/** Ejecuta una consulta de supabase-js con tiempo máximo y un reintento si la sesión venció. */
async function ejecutar(crear, tiempoMax = TIEMPO_MAX_MS) {
  const llamar = () => crear().abortSignal(AbortSignal.timeout(tiempoMax));
  let { data, error } = await llamar();
  if (error && esErrorSesion(error) && (await renovarSesion())) ({ data, error } = await llamar());
  if (error) throw error;
  return data;
}

const rpc = (nombre, params, tiempoMax) => ejecutar(() => supabase.rpc(nombre, params), tiempoMax);

/** Descarga todas las filas (de a 1000) de una consulta. */
async function traerTodo(crear) {
  const filas = [];
  for (let desde = 0; ; desde += 1000) {
    const bloque = await ejecutar(() => crear().range(desde, desde + 999));
    filas.push(...(bloque || []));
    if (!bloque || bloque.length < 1000) break;
  }
  return filas;
}

// ---------------------------------------------------------------------------------------------
// Clientes (Dexie + refresco en segundo plano)
// ---------------------------------------------------------------------------------------------
export async function refrescarClientes() {
  if (!navigator.onLine) return { ok: false, offline: true };
  try {
    const [clientes, estados] = await Promise.all([
      rpc('retail_obtener_clientes', {}),
      ejecutar(() => supabase.from('vw_retail_estado_cliente').select('*')),
    ]);
    const porId = new Map((estados || []).map((e) => [e.client_id, e]));
    const filas = (clientes || []).map((c) => ({ ...c, estado: porId.get(c.id) || null }));
    await localDb.transaction('rw', localDb.retail_clientes, async () => {
      await localDb.retail_clientes.clear();
      await localDb.retail_clientes.bulkPut(filas);
    });
    return { ok: true };
  } catch (error) {
    console.warn('Retail: no se pudo actualizar clientes, usando caché local:', error);
    return { ok: false, error };
  }
}

export async function obtenerEstadoCliente(clientId) {
  const data = await ejecutar(() => supabase.from('vw_retail_estado_cliente').select('*').eq('client_id', clientId).maybeSingle());
  if (data) await localDb.retail_clientes.update(clientId, { estado: data });
  return data;
}

/** Nombres de los auditores que ya registraron conteo (para la burbuja de la línea de tiempo). */
export async function auditoresDelCliente(clientId) {
  const filas = await traerTodo(() =>
    supabase.from('retail_conteo_lotes').select('auditor_nombre, estado').eq('client_id', clientId),
  );
  const nombres = new Map();
  filas.forEach((l) => {
    const n = l.auditor_nombre || 'Auditor';
    nombres.set(n, nombres.get(n) === 'CERRADO' ? 'CERRADO' : l.estado);
  });
  return [...nombres.entries()].map(([nombre, estado]) => ({ nombre, estado }));
}

export async function obtenerLogs(clientId) {
  return ejecutar(() =>
    supabase.from('retail_logs').select('accion, usuario, fecha').eq('modulo', `CLIENTE_${clientId}`).order('fecha', { ascending: false }).limit(50),
  );
}

export async function registrarLog(clientId, accion) {
  try {
    await supabase.from('retail_logs').insert({ modulo: `CLIENTE_${clientId}`, accion });
  } catch {
    // el log nunca debe frenar la operación
  }
}

// ---------------------------------------------------------------------------------------------
// QUERY (carga por Excel)
// ---------------------------------------------------------------------------------------------
async function leerFilas(archivo) {
  const XLSX = await import('xlsx');
  const libro = XLSX.read(await archivo.arrayBuffer(), { type: 'array', cellDates: false });
  const nombre =
    libro.SheetNames.find((n) => n.toUpperCase() === 'QUERY') ||
    libro.SheetNames.find((n) => n.toUpperCase() === 'AUDIT') ||
    libro.SheetNames[0];
  const hoja = libro.Sheets[nombre];
  if (!hoja) throw new Error('No se encontró una hoja válida en el archivo Excel.');
  // raw:false → códigos largos como texto (no notación científica)
  return XLSX.utils.sheet_to_json(hoja, { header: 1, defval: '', raw: false });
}

/** Regular: columnas A-E = SKU, Descripción, UM, Cantidad, Pedido (desde la fila 2). */
export async function leerQueryRegular(archivo) {
  const filas = await leerFilas(archivo);
  const items = [];
  for (let i = 1; i < filas.length; i++) {
    const r = filas[i] || [];
    const sku = texto(r[0]);
    if (!sku) continue;
    items.push({ fila_excel: i + 1, sku, descripcion: texto(r[1]), um: texto(r[2]), cantidad: numero(r[3]), columna_e: texto(r[4]) });
  }
  return items;
}

// Predistribuido: SKU cuya cantidad viene en unidades de empaque y se divide (macro original)
const DIVIDIR_ENTRE_50 = new Set([
  'HB00460281', 'HB00477446', 'HB00477447', 'HB00477451', 'HB00460268', 'HB00460270', 'HB00477449',
  'HB00460266', 'HB00460269', 'HB00477452', 'HB00460267', 'HB00477457', 'HB00477448', 'HB00460272',
  'HB00477455', 'HB00477459', 'HB00477453', 'HB00477458', 'HB00477445', 'HB00460273', 'HB00460271',
  'HB00460274', 'HB00477450', 'HB00460278', 'HB00460276', 'HB00460277',
]);
const DIVIDIR_ENTRE_4 = new Set(['7000698940']);

/** Predistribuido: columnas LPN, SN, Descripción, Cantidad. Agrupa LPN+SN sumando (macro VBA). */
export async function leerQueryPredistribuido(archivo) {
  const filas = await leerFilas(archivo);
  const mapa = new Map();
  for (const r of filas) {
    if (!r || !r.length) continue;
    const lpn = texto(r[0]);
    if (!lpn || lpn.toUpperCase() === 'LPN') continue;
    const sn = texto(r[1]);
    const qty = r[3] !== undefined && r[3] !== '' ? Number(String(r[3]).replace(/,/g, '')) || 0 : 0;
    const clave = `${lpn}|${sn}`;
    if (mapa.has(clave)) mapa.get(clave).cantidad += qty;
    else mapa.set(clave, { lpn, sn, descripcion: texto(r[2]), cantidad: qty });
  }
  return [...mapa.values()].map((r, i) => {
    const sn = r.sn.toUpperCase();
    let cantidad = Number(r.cantidad) || 0;
    if (DIVIDIR_ENTRE_50.has(sn)) cantidad /= 50;
    else if (DIVIDIR_ENTRE_4.has(sn)) cantidad /= 4;
    return { fila_excel: i + 2, columna_e: r.lpn, sku: r.sn, descripcion: r.descripcion, um: 'EACH', cantidad };
  });
}

export async function cargarQuery(clientId, archivoNombre, items) {
  if (!navigator.onLine) throw new Error('Necesitas internet para cargar el QUERY.');
  const res = await rpc('retail_cargar_query', { p_client_id: clientId, p_archivo: archivoNombre, p_items: items }, 120000);
  await localDb.retail_reporte.where('client_id').equals(clientId).delete();
  return res;
}

export const obtenerQueryItems = (clientId) =>
  traerTodo(() => supabase.from('retail_query_items').select('*').eq('client_id', clientId).order('fila_excel').order('id'));

export const obtenerConteoItems = (clientId) =>
  traerTodo(() => supabase.from('retail_conteo_items').select('*').eq('client_id', clientId).order('id'));

// ---------------------------------------------------------------------------------------------
// Reporte
// ---------------------------------------------------------------------------------------------
/** Plan según UM mínima (misma fórmula que la tabla original). */
export function planDe(r, predi) {
  const qty = Number(r.cantidad) || 0;
  if (predi && Number(r.plan) > 0) return Number(r.plan);
  if (r.um_min === 'N2') return qty * (Number(r.valor_inner) || 1);
  if (r.um_min === 'N3') return qty * (Number(r.valor_ean_14) || 1);
  return qty;
}
export const diferenciaDe = (r, predi) => (Number(r.real) || 0) - planDe(r, predi);

/** Reporte en el formato de pantalla. En Predistribuido: LPN = columna_b, comentario = comentario_2. */
function aPantalla(d, predi) {
  if (!predi) return d;
  return {
    ...d,
    lpn: d.columna_b,
    paleta: d.ubicacion,
    condicion: d.comentario,
    key: d.columna_b && d.columna_b.length > 10 ? d.columna_b.slice(-10) : d.columna_b,
  };
}

export async function reporteLocal(clientId, predi) {
  const filas = await localDb.retail_reporte.where('client_id').equals(clientId).toArray();
  return filas.sort((a, b) => (a.nro ?? 0) - (b.nro ?? 0) || a.id - b.id).map((d) => aPantalla(d, predi));
}

export async function obtenerReporte(clientId, predi) {
  const filas = await traerTodo(() =>
    supabase.from('retail_reporte_items').select('*').eq('client_id', clientId).order('nro').order('id'),
  );
  await localDb.transaction('rw', localDb.retail_reporte, async () => {
    await localDb.retail_reporte.where('client_id').equals(clientId).delete();
    await localDb.retail_reporte.bulkPut(filas);
  });
  return filas.map((d) => aPantalla(d, predi));
}

/** KPIs: efectividad híbrida 50 % avance + 50 % exactitud (Predistribuido: solo PRIORIDAD AUDITAR). */
export function calcularKpis(reporte, predi) {
  let plan = 0;
  let real = 0;
  let universo = 0;
  let avance = 0;
  let exactos = 0;
  reporte.forEach((r) => {
    const p = planDe(r, predi);
    const re = Number(r.real) || 0;
    const dif = re - p;
    if (p > 0) plan++;
    if (re > 0) real++;
    const cuenta = predi ? r.condicion === 'PRIORIDAD AUDITAR' : p > 0 || re > 0;
    if (cuenta) {
      universo++;
      if (re > 0) {
        avance++;
        if (dif === 0) exactos++;
      }
    }
  });
  let efectividad = universo > 0 ? (avance / universo) * 50 + (exactos / universo) * 50 : 0;
  if (predi && universo === 0) efectividad = plan > 0 ? (real / plan) * 100 : 0;
  return { plan, real, efectividad };
}

/** Regular: el cruce lo hace el servidor (retail_procesar_cliente). Devuelve alertas. */
export async function procesarRegular(cliente) {
  if (!navigator.onLine) throw new Error('Necesitas internet para procesar.');
  const resultado = await rpc('retail_procesar_cliente', { p_codigo_cliente: cliente.codigo }, 120000);
  const [reporte, conteo] = await Promise.all([obtenerReporte(cliente.id, false), obtenerConteoItems(cliente.id)]);
  const validos = new Set();
  const esValido = (v) => v && v !== 'AGREGAR EN BD' && v !== '-';
  reporte.forEach((r) => [r.ean_13, r.inner_code, r.ean_14, r.sku].forEach((c) => esValido(limpiarCodigo(c)) && validos.add(limpiarCodigo(c))));
  const intrusos = conteo.filter((c) => {
    const e = limpiarCodigo(c.ean);
    return e && validos.size > 0 && !validos.has(e);
  }).length;
  const sobrantes = reporte.filter((r) => diferenciaDe(r, false) > 0).length;
  return { resultado, reporte, conteo: conteo.length, intrusos, cruces: 0, sobrantes };
}

/** Predistribuido: cruce LPN + código escaneado (misma lógica que el módulo original). */
export async function procesarPredistribuido(cliente, reporteAnterior = []) {
  if (!navigator.onLine) throw new Error('Necesitas internet para procesar.');
  const [query, conteo, maestra] = await Promise.all([
    obtenerQueryItems(cliente.id),
    obtenerConteoItems(cliente.id),
    traerTodo(() => supabase.from('retail_maestra_sku').select('stock_number, descripcion, ean_13, valor_ean_13, inner_code, valor_inner, ean_14, valor_ean_14').order('id')),
  ]);

  const comentariosPrevios = new Map();
  reporteAnterior.forEach((p) => {
    if (p.comentario_2) comentariosPrevios.set(`${texto(p.lpn)}|${texto(p.sku)}`, p.comentario_2);
  });

  const esValido = (v) => v && v !== 'AGREGAR EN BD';
  const dictMaestra = new Map();
  maestra.forEach((m) => {
    const k = limpiarCodigo(m.stock_number);
    if (k && !dictMaestra.has(k)) dictMaestra.set(k, m);
  });

  // Query agrupado por LPN + SKU (por si se editó en "Editar datos")
  const agrupado = new Map();
  query.forEach((q) => {
    const lpn = texto(q.columna_e);
    const sn = texto(q.sku);
    const k = `${limpiarCodigo(lpn)}|${limpiarCodigo(sn)}`;
    const qty = Number(q.cantidad) || 0;
    if (agrupado.has(k)) agrupado.get(k).cantidad += qty;
    else agrupado.set(k, { lpn, sku: sn, descripcion: q.descripcion || '', um: q.um || '', cantidad: qty });
  });

  const reporte = [...agrupado.values()].map((q) => {
    const m = dictMaestra.get(limpiarCodigo(q.sku)) || {};
    const um = texto(q.um).toUpperCase();
    const umMin = ['EACH', 'UN', 'PZA', 'UNIDAD', 'CJ', 'PCS'].includes(um) ? 'N1' : 'N2';
    const vInner = Number(m.valor_inner) || 1;
    const plan = umMin === 'N1' ? q.cantidad : q.cantidad * vInner;
    return {
      lpn: q.lpn,
      sku: q.sku,
      descripcion: m.descripcion || q.descripcion,
      um,
      cantidad: q.cantidad,
      ean_13: m.ean_13 || 'AGREGAR EN BD',
      valor_ean_13: Number(m.valor_ean_13) || 1,
      inner_code: m.inner_code || 'AGREGAR EN BD',
      valor_inner: Number(m.valor_inner) || 1,
      ean_14: m.ean_14 || 'AGREGAR EN BD',
      valor_ean_14: Number(m.valor_ean_14) || 1,
      um_min: umMin,
      plan,
      real: 0,
      paletas: new Set(),
      paleta: '',
      comentario_2: comentariosPrevios.get(`${q.lpn}|${q.sku}`) || '',
      key: q.lpn.length > 10 ? q.lpn.slice(-10) : q.lpn,
      condicion: '',
    };
  });

  const repetidas = {};
  reporte.forEach((r) => (repetidas[r.key] = (repetidas[r.key] || 0) + 1));
  reporte.forEach((r) => {
    if (repetidas[r.key] > 1) r.condicion = 'PRIORIDAD AUDITAR';
  });

  // Códigos limpios de cada fila (se calculan una vez, no por cada línea de conteo)
  const codigos = reporte.map((r) => ({
    e13: esValido(r.ean_13) ? limpiarCodigo(r.ean_13) : '',
    inn: esValido(r.inner_code) ? limpiarCodigo(r.inner_code) : '',
    e14: esValido(r.ean_14) ? limpiarCodigo(r.ean_14) : '',
    sku: limpiarCodigo(r.sku),
    lpn: limpiarCodigo(r.lpn),
  }));

  const soloEanSinLpn = new Set();
  conteo.forEach((c) => {
    const ean = limpiarCodigo(c.ean);
    if (!ean) return;
    const lpn = limpiarCodigo(c.tienda);
    const qty = c.cantidad === null || c.cantidad === undefined || c.cantidad === '' ? 1 : Number.isFinite(Number(c.cantidad)) ? Number(c.cantidad) : 0;
    const paleta = texto(c.bulto);
    let encontrado = false;
    const soloEan = [];
    for (let i = 0; i < reporte.length; i++) {
      const k = codigos[i];
      if (!((k.e13 && ean === k.e13) || (k.inn && ean === k.inn) || (k.e14 && ean === k.e14) || (k.sku && ean === k.sku))) continue;
      const r = reporte[i];
      let factor = 1;
      if (k.e13 && ean === k.e13) factor = Number(r.valor_ean_13) || 1;
      else if (k.inn && ean === k.inn) factor = Number(r.valor_inner) || 1;
      else if (k.e14 && ean === k.e14) factor = Number(r.valor_ean_14) || 1;
      if (lpn && lpn === k.lpn) {
        r.real += qty * factor;
        if (paleta) r.paletas.add(paleta);
        encontrado = true;
        break;
      }
      soloEan.push(i);
    }
    if (!encontrado && soloEan.length === 1) soloEanSinLpn.add(soloEan[0]);
  });

  reporte.forEach((r, i) => {
    if (r.paletas.size) r.paleta = [...r.paletas].join(', ');
    else if (soloEanSinLpn.has(i)) r.paleta = 'LPN NO COINCIDE';
    delete r.paletas;
  });

  // Intrusos, cruces LPN/EAN inválidos y sobrantes
  const eans = new Set();
  const lpns = new Set();
  const pares = new Set();
  reporte.forEach((r, i) => {
    const l = codigos[i].lpn;
    if (l) lpns.add(l);
    [r.ean_13, r.inner_code, r.ean_14, r.sku].forEach((c) => {
      const x = limpiarCodigo(c);
      if (esValido(x)) {
        eans.add(x);
        if (l) pares.add(`${l}|${x}`);
      }
    });
  });
  let intrusos = 0;
  let cruces = 0;
  conteo.forEach((c) => {
    const e = limpiarCodigo(c.ean);
    const l = limpiarCodigo(c.tienda);
    if (!e && !l) return;
    if ((e && eans.size && !eans.has(e)) || (l && lpns.size && !lpns.has(l))) intrusos++;
    else if (e && pares.size && (!l || !pares.has(`${l}|${e}`))) cruces++;
  });
  const sobrantes = reporte.filter((r) => r.real - r.plan > 0).length;

  const payload = reporte.map((r, i) => ({
    nro: i + 1,
    columna_b: r.lpn,
    sku: r.sku,
    descripcion: r.descripcion,
    um: r.um,
    cantidad: Number(r.cantidad) || 0,
    ean_13: r.ean_13,
    valor_ean_13: r.valor_ean_13,
    inner_code: r.inner_code,
    valor_inner: r.valor_inner,
    ean_14: r.ean_14,
    valor_ean_14: r.valor_ean_14,
    um_min: r.um_min,
    plan: Number(r.plan) || 0,
    real: Number(r.real) || 0,
    ubicacion: r.paleta,
    comentario: r.condicion,
    comentario_2: r.comentario_2 || '',
  }));
  await rpc('retail_guardar_reporte', { p_client_id: cliente.id, p_items: payload }, 120000);
  const guardado = await obtenerReporte(cliente.id, true);
  return { reporte: guardado, conteo: conteo.length, intrusos, cruces, sobrantes };
}

/**
 * Comentario de una fila del reporte. Se ve al instante (Dexie) y se sube; sin internet queda en
 * la cola genérica de useSync (UPDATE por id). Regular → comentario · Predistribuido → comentario_2.
 */
export async function guardarComentario(id, campo, valor) {
  const cambio = { id, [campo]: valor };
  await localDb.retail_reporte.update(id, { [campo]: valor });
  try {
    if (!navigator.onLine) throw new TypeError('Failed to fetch');
    await ejecutar(() => supabase.from('retail_reporte_items').update({ [campo]: valor }).eq('id', id));
    return { offline: false };
  } catch (err) {
    if (!esErrorRed(err) && !esErrorSesion(err)) throw err;
    await localDb.sync_queue.add({ tabla: 'retail_reporte_items', operacion: 'UPDATE', payload: cambio });
    return { offline: true };
  }
}

/**
 * "Forzar N1": toda la columna UM Min pasa a N1 y se recalcula plan/diferencia.
 * Igual que el módulo original: solo en pantalla y en el Excel (Procesar lo vuelve a calcular).
 */
export const forzarN1 = (reporte) =>
  reporte.map((r) => {
    const plan = Number(r.cantidad) || 0;
    return { ...r, um_min: 'N1', plan, diferencia: (Number(r.real) || 0) - plan };
  });

export async function reiniciarCliente(clientId) {
  if (!navigator.onLine) throw new Error('Necesitas internet para reiniciar.');
  await rpc('retail_reiniciar_cliente', { p_client_id: clientId }, 60000);
  await localDb.retail_reporte.where('client_id').equals(clientId).delete();
}

/** Excel de 3 hojas (QUERY, CONTEO, Reporte), siempre con TODAS las filas. */
export async function descargarExcel(cliente, reporte, predi) {
  const XLSX = await import('xlsx');
  const [query, conteo] = await Promise.all([obtenerQueryItems(cliente.id), obtenerConteoItems(cliente.id)]);
  const libro = XLSX.utils.book_new();

  const hojaQuery = predi
    ? query.map((q) => ({ LPN: texto(q.columna_e), 'SKU (SN)': texto(q.sku), Descripción: q.descripcion || '', UM: q.um || '', Cantidad: Number(q.cantidad) || 0 }))
    : query.map((q) => ({ SKU: texto(q.sku), Descripción: q.descripcion || '', UM: q.um || '', Cantidad: Number(q.cantidad) || 0, 'Pedido (E)': texto(q.columna_e) }));
  XLSX.utils.book_append_sheet(libro, XLSX.utils.json_to_sheet(hojaQuery), 'QUERY');

  const hojaConteo = predi
    ? conteo.map((c) => ({ Auditor: c.auditor_nombre || '', Paleta: texto(c.bulto), LPN: texto(c.tienda), EAN: texto(c.ean), Cantidad: Number(c.cantidad) || 0 }))
    : conteo.map((c) => ({ Auditor: c.auditor_nombre || '', Tienda: c.tienda || '', Pallet: texto(c.bulto), EAN: texto(c.ean), Cantidad: Number(c.cantidad) || 0 }));
  XLSX.utils.book_append_sheet(libro, XLSX.utils.json_to_sheet(hojaConteo), 'CONTEO');

  const filas = reporte.map((r) => {
    const plan = planDe(r, predi);
    const real = Number(r.real) || 0;
    const dif = real - plan;
    return predi
      ? {
          LPN: texto(r.lpn), 'SKU (SN)': texto(r.sku), Descripción: texto(r.descripcion), UM: texto(r.um),
          'Cant. Predist': Number(r.cantidad) || 0, EAN13: texto(r.ean_13), 'Val. E13': Number(r.valor_ean_13) || 1,
          Inner: texto(r.inner_code), 'Val. Inner': Number(r.valor_inner) || 1, EAN14: texto(r.ean_14),
          'Val. E14': Number(r.valor_ean_14) || 1, 'UM Min': texto(r.um_min) || 'N1', Plan: plan, Real: real,
          Paleta: texto(r.paleta), Diferencia: dif, Comentario: texto(r.comentario_2), 'Comentario 2': '',
          Key: texto(r.key), Condición: texto(r.condicion),
        }
      : {
          'N°': r.nro || '', '': texto(r.columna_b), SKU: texto(r.sku), Descripción: texto(r.descripcion), UM: texto(r.um),
          Cantidad: Number(r.cantidad) || 0, EAN13: texto(r.ean_13), 'Valor E13': Number(r.valor_ean_13) || 1,
          Inner: texto(r.inner_code), 'Valor Inner': Number(r.valor_inner) || 1, EAN14: texto(r.ean_14),
          'Valor E14': Number(r.valor_ean_14) || 1, 'UM Min': texto(r.um_min) || 'N1', Plan: plan > 0 ? plan : '',
          Real: real > 0 ? real : '', Ubicación: texto(r.ubicacion), Diferencia: dif, Comentario: texto(r.comentario),
          'Comentario 2': texto(r.comentario_2),
        };
  });
  const hoja = XLSX.utils.json_to_sheet(filas);
  // Códigos largos como texto (sin notación científica)
  const colsTexto = predi ? [0, 1, 5, 7, 9, 14, 18, 19] : [1, 2, 6, 8, 10, 15];
  const rango = XLSX.utils.decode_range(hoja['!ref'] || 'A1:T1');
  for (let R = 1; R <= rango.e.r; R++) {
    colsTexto.forEach((C) => {
      const celda = hoja[XLSX.utils.encode_cell({ r: R, c: C })];
      if (celda) celda.t = 's';
    });
  }
  XLSX.utils.book_append_sheet(libro, hoja, 'Reporte');

  const hoy = new Date();
  const nombre = predi
    ? `${pad2(hoy.getDate())}-${pad2(hoy.getMonth() + 1)} Reporte Predistribuido ${cliente.nombre}.xlsx`
    : `${pad2(hoy.getDate())}-${pad2(hoy.getMonth() + 1)} Verificación de Picking Regular ${cliente.nombre}.xlsx`;
  XLSX.writeFile(libro, nombre);
  registrarLog(cliente.id, 'DESCARGAR');
}

// ---------------------------------------------------------------------------------------------
// Editar datos (Query + Conteo de todos los auditores)
// ---------------------------------------------------------------------------------------------
/**
 * cambiosQuery: [{id, ...campos}] · cambiosConteo: [{id?, uuid?, ...campos}] · eliminados: [id]
 * Las filas nuevas (sin id) se crean a nombre del usuario de la sesión.
 */
export async function guardarEdicion(clientId, { cambiosQuery = [], cambiosConteo = [], eliminados = [] }) {
  if (!navigator.onLine) throw new Error('Necesitas internet para guardar la edición.');
  for (let i = 0; i < cambiosQuery.length; i += 100) {
    await Promise.all(
      cambiosQuery.slice(i, i + 100).map(({ id, ...campos }) => ejecutar(() => supabase.from('retail_query_items').update(campos).eq('id', id))),
    );
  }
  if (eliminados.length) {
    for (let i = 0; i < eliminados.length; i += 500) {
      await ejecutar(() => supabase.from('retail_conteo_items').delete().in('id', eliminados.slice(i, i + 500)));
    }
  }
  const existentes = cambiosConteo.filter((c) => c.id);
  const nuevos = cambiosConteo.filter((c) => !c.id).map(({ tienda, bulto, ean, cantidad }) => ({ uuid: nuevoUuid(), client_id: clientId, tienda, bulto, ean, cantidad }));
  for (let i = 0; i < existentes.length; i += 100) {
    await Promise.all(
      existentes.slice(i, i + 100).map(({ id, tienda, bulto, ean, cantidad }) =>
        ejecutar(() => supabase.from('retail_conteo_items').update({ tienda, bulto, ean, cantidad }).eq('id', id)),
      ),
    );
  }
  for (let i = 0; i < nuevos.length; i += 500) {
    await ejecutar(() => supabase.from('retail_conteo_items').insert(nuevos.slice(i, i + 500)));
  }
  registrarLog(clientId, 'EDITAR_CONTEO');
}

// ---------------------------------------------------------------------------------------------
// CONTEO (offline-first)
// ---------------------------------------------------------------------------------------------
/** Trae del servidor las líneas del auditor y las mezcla con lo que aún no subió. */
export async function abrirConteo(clientId) {
  const usuario = obtenerUsuarioRetail();
  if (!usuario.id) throw new Error('Sesión no válida. Vuelve a iniciar sesión.');
  if (!navigator.onLine) return { offline: true };
  try {
    const servidor = await traerTodo(() =>
      supabase.from('retail_conteo_items').select('id, uuid, tienda, bulto, ean, cantidad, fecha_registra').eq('client_id', clientId).eq('auditor_id', usuario.id).order('id'),
    );
    await localDb.transaction('rw', localDb.retail_conteo, async () => {
      const locales = await localDb.retail_conteo.where('[client_id+auditor_id]').equals([clientId, usuario.id]).toArray();
      const porUuid = new Map(locales.map((l) => [l.uuid, l]));
      const enServidor = new Set();
      const filas = servidor.map((s, i) => {
        enServidor.add(s.uuid);
        const local = porUuid.get(s.uuid);
        if (local && local._estado !== 'ok') return { ...local, id: s.id };
        return { ...s, client_id: clientId, auditor_id: usuario.id, orden: local?.orden ?? i, cantidad: s.cantidad ?? '', _estado: 'ok' };
      });
      // Se quitan las que ya no existen en el servidor (eliminadas en "Editar datos"), salvo pendientes
      const sobran = locales.filter((l) => !enServidor.has(l.uuid) && l._estado === 'ok').map((l) => l.uuid);
      if (sobran.length) await localDb.retail_conteo.bulkDelete(sobran);
      await localDb.retail_conteo.bulkPut(filas);
    });
    return { offline: false };
  } catch (err) {
    console.warn('Retail: sin conexión al abrir el conteo, usando lo guardado en el celular:', err);
    return { offline: true };
  }
}

export const lineasConteo = (clientId, auditorId) =>
  localDb.retail_conteo.where('[client_id+auditor_id]').equals([clientId, auditorId]).sortBy('orden');

/** Agrega una o varias líneas escaneadas. datos: [{tienda, bulto, ean, cantidad}] */
export async function agregarLineas(clientId, datos) {
  const usuario = obtenerUsuarioRetail();
  const t = new Date().toISOString();
  const ultimo = await localDb.retail_conteo.where('[client_id+auditor_id]').equals([clientId, usuario.id]).toArray();
  let orden = ultimo.reduce((m, l) => Math.max(m, Number(l.orden) || 0), 0);
  const filas = datos.map((d) => ({
    uuid: nuevoUuid(),
    id: null,
    client_id: clientId,
    auditor_id: usuario.id,
    orden: ++orden,
    tienda: texto(d.tienda),
    bulto: texto(d.bulto),
    ean: texto(d.ean),
    cantidad: d.cantidad === null || d.cantidad === undefined ? '' : String(d.cantidad),
    t,
    _estado: 'pendiente',
  }));
  await localDb.retail_conteo.bulkPut(filas);
  return filas;
}

export async function actualizarLinea(uuid, cambios) {
  await localDb.retail_conteo.update(uuid, { ...cambios, t: new Date().toISOString(), _estado: 'pendiente' });
}

export async function eliminarLinea(uuid) {
  await localDb.retail_conteo.delete(uuid);
  try {
    if (!navigator.onLine) throw new TypeError('Failed to fetch');
    await ejecutar(() => supabase.from('retail_conteo_items').delete().eq('uuid', uuid));
  } catch (err) {
    if (!esErrorRed(err) && !esErrorSesion(err)) throw err;
    await localDb.sync_queue.add({ tabla: TABLA_COLA, operacion: 'ELIMINAR', payload: { uuid } });
  }
}

const filaServidor = (l) => {
  const cant = numero(l.cantidad);
  return { uuid: l.uuid, client_id: l.client_id, tienda: l.tienda || null, bulto: l.bulto || null, ean: l.ean, cantidad: cant !== null && cant > 0 ? cant : null };
};

async function marcarSubidas(lineas) {
  await localDb.transaction('rw', localDb.retail_conteo, async () => {
    const actuales = await localDb.retail_conteo.bulkGet(lineas.map((l) => l.uuid));
    const listas = actuales.map((a, i) => (a && a.t === lineas[i].t ? { ...a, _estado: 'ok' } : null)).filter(Boolean);
    if (listas.length) await localDb.retail_conteo.bulkPut(listas);
  });
}

const hayColaRetail = async () => (await localDb.sync_queue.filter((i) => i.tabla === TABLA_COLA).count()) > 0;

async function subirLineas(lineas) {
  for (let i = 0; i < lineas.length; i += 500) {
    const bloque = lineas.slice(i, i + 500);
    await ejecutar(() => supabase.from('retail_conteo_items').upsert(bloque.map(filaServidor), { onConflict: 'uuid' }), 30000);
    await marcarSubidas(bloque);
  }
}

const enCurso = new Map();

/**
 * Sube en segundo plano las líneas pendientes del cliente (solo las que tienen EAN).
 * Devuelve { estado: 'ok' | 'offline' | 'nada' }.
 */
export async function enviarConteo(clientId) {
  if (enCurso.has(clientId)) {
    enCurso.get(clientId).otraVuelta = true;
    return enCurso.get(clientId).promesa;
  }
  const control = { otraVuelta: false, promesa: null };
  control.promesa = (async () => {
    let resultado = { estado: 'nada' };
    do {
      control.otraVuelta = false;
      const pendientes = await localDb.retail_conteo
        .where('_estado')
        .equals('pendiente')
        .filter((l) => l.client_id === clientId && texto(l.ean) !== '')
        .toArray();
      if (!pendientes.length) break;
      if (navigator.onLine && !(await hayColaRetail())) {
        try {
          await subirLineas(pendientes);
          resultado = { estado: 'ok' };
          continue;
        } catch (err) {
          if (esErrorNegocio(err)) throw new Error(mensajeError(err), { cause: err });
          console.warn('Retail: sin conexión al subir conteo, queda en cola:', err);
        }
      }
      await localDb.retail_conteo.bulkPut(pendientes.map((l) => ({ ...l, _estado: 'cola' })));
      const yaEnCola = await localDb.sync_queue.filter((i) => i.tabla === TABLA_COLA && i.operacion === 'SUBIR' && i.payload?.client_id === clientId).count();
      if (!yaEnCola) await localDb.sync_queue.add({ tabla: TABLA_COLA, operacion: 'SUBIR', payload: { client_id: clientId } });
      resultado = { estado: 'offline' };
      if (navigator.onLine) sincronizarRetailPendientes().catch(() => {});
    } while (control.otraVuelta);
    return resultado;
  })();
  enCurso.set(clientId, control);
  try {
    return await control.promesa;
  } finally {
    enCurso.delete(clientId);
  }
}

/** Cierra el lote del auditor. Sin internet queda en cola y se cierra al volver. */
export async function finalizarConteo(clientId) {
  await enviarConteo(clientId);
  if (navigator.onLine && !(await hayColaRetail())) {
    try {
      const res = await rpc('retail_finalizar_conteo', { p_client_id: clientId });
      return { offline: false, ...res };
    } catch (err) {
      if (esErrorNegocio(err)) throw new Error(mensajeError(err), { cause: err });
    }
  }
  await localDb.sync_queue.add({ tabla: TABLA_COLA, operacion: 'FINALIZAR', payload: { client_id: clientId } });
  return { offline: true };
}

/** Cuántas líneas del cliente faltan subir. */
export const conteoSinSubir = (clientId) =>
  localDb.retail_conteo.where('_estado').anyOf('pendiente', 'cola').filter((l) => l.client_id === clientId && texto(l.ean) !== '').count();

// ---------------------------------------------------------------------------------------------
// Sincronizador de la cola (lo llama useSync al volver internet y al abrir la app)
// ---------------------------------------------------------------------------------------------
let sincronizando = null;

export function sincronizarRetailPendientes() {
  sincronizando ??= (async () => {
    if (!navigator.onLine) return { synced: 0, failed: 0 };
    let synced = 0;
    let failed = 0;
    const cola = await localDb.sync_queue.filter((i) => i.tabla === TABLA_COLA).sortBy('id');
    for (const item of cola) {
      const p = item.payload || {};
      try {
        if (item.operacion === 'SUBIR') {
          const lineas = await localDb.retail_conteo
            .where('_estado')
            .anyOf('pendiente', 'cola')
            .filter((l) => l.client_id === p.client_id && texto(l.ean) !== '')
            .toArray();
          if (lineas.length) await subirLineas(lineas);
        } else if (item.operacion === 'ELIMINAR') {
          await ejecutar(() => supabase.from('retail_conteo_items').delete().eq('uuid', p.uuid));
        } else if (item.operacion === 'FINALIZAR') {
          await rpc('retail_finalizar_conteo', { p_client_id: p.client_id });
        }
        await localDb.sync_queue.delete(item.id);
        synced++;
      } catch (err) {
        if (esErrorNegocio(err)) {
          console.warn('Retail: el servidor rechazó un pendiente', item, err);
          await localDb.sync_queue.delete(item.id);
          failed++;
          continue;
        }
        failed++;
        break; // sin red / sin sesión: se respeta el orden, se reintenta luego
      }
    }
    return { synced, failed };
  })().finally(() => {
    sincronizando = null;
  });
  return sincronizando;
}

// ---------------------------------------------------------------------------------------------
// Maestra SKU
// ---------------------------------------------------------------------------------------------
export const CAMPOS_MAESTRA = ['stock_number', 'descripcion', 'unid_medida', 'ean_13', 'valor_ean_13', 'inner_code', 'valor_inner', 'ean_14', 'valor_ean_14', 'valor_fisico'];

export async function refrescarMaestra() {
  const filas = await traerTodo(() =>
    supabase.from('retail_maestra_sku').select(`id, ${CAMPOS_MAESTRA.join(', ')}, usuario_actualiza, fecha_actualiza`).order('stock_number').order('id'),
  );
  await localDb.transaction('rw', localDb.retail_maestra, async () => {
    await localDb.retail_maestra.clear();
    await localDb.retail_maestra.bulkPut(filas);
  });
  return filas;
}

/** cambios: [{id, ...campos}] · nuevos: [{...campos}] · eliminados: [id] */
export async function guardarMaestra({ cambios = [], nuevos = [], eliminados = [] }) {
  if (!navigator.onLine) throw new Error('Necesitas internet para guardar la maestra.');
  const limpiarFila = (f) => Object.fromEntries(CAMPOS_MAESTRA.map((c) => [c, texto(f[c]) || null]));
  if (eliminados.length) await ejecutar(() => supabase.from('retail_maestra_sku').delete().in('id', eliminados));
  for (let i = 0; i < cambios.length; i += 100) {
    await Promise.all(cambios.slice(i, i + 100).map((f) => ejecutar(() => supabase.from('retail_maestra_sku').update(limpiarFila(f)).eq('id', f.id))));
  }
  const validos = nuevos.map(limpiarFila).filter((f) => f.stock_number);
  for (let i = 0; i < validos.length; i += 500) {
    await ejecutar(() => supabase.from('retail_maestra_sku').insert(validos.slice(i, i + 500)));
  }
  return refrescarMaestra();
}

export async function exportarMaestra(filas) {
  const XLSX = await import('xlsx');
  const hoja = XLSX.utils.json_to_sheet(
    filas.map((f) => ({
      'Stock Number': texto(f.stock_number), Descripción: texto(f.descripcion), 'U.M.': texto(f.unid_medida),
      'EAN 13': texto(f.ean_13), 'Val. EAN 13': texto(f.valor_ean_13), 'Inner Code': texto(f.inner_code),
      'Val. Inner': texto(f.valor_inner), 'EAN 14': texto(f.ean_14), 'Val. EAN 14': texto(f.valor_ean_14),
      'Val. Físico': texto(f.valor_fisico), 'Actualizado por': texto(f.usuario_actualiza), 'Fecha actualiza': formatearFechaHora(f.fecha_actualiza),
    })),
  );
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Maestra SKU');
  XLSX.writeFile(libro, 'Maestra_SKU_Retail.xlsx');
}
