import { supabase } from '../config/supabaseClient';
import { rpcCiclico as rpc, leerMatriz, encabezado, normalizarVencimiento, formatearFechaHora } from './ciclicoService';

/**
 * CONCILIACIÓN DE STOCK (Conteo Cíclico)
 * ------------------------------------------------------------------------------------------
 * - WMS: cada línea de las fichas del rango, con el conteo que vale (3ro, si no 2do, si no 1ro)
 *   contra la cantidad del sistema WMS (sku_qty) que se subió con la ficha.
 * - AS400: stock por SKU (suma de las bodegas) de cada fecha de descarga, contra lo contado en
 *   HCO por SKU en las fichas registradas ese mismo día.
 * Solo administradores (las cantidades del sistema no llegan a los contadores).
 */

export const BODEGAS_AS400 = ['PRINCIPAL', '72', '61', '99', '36', '79', '96'];

export const ESTADO_CONCILIACION = {
  ok: { texto: 'Conforme', simbolo: '✔', color: '#15803d', fondo: '#dcfce7' },
  fal: { texto: 'Faltante', simbolo: '▼', color: '#b91c1c', fondo: '#fee2e2' },
  sob: { texto: 'Sobrante', simbolo: '▲', color: '#b45309', fondo: '#fef3c7' },
  sin: { texto: 'Sin contar', simbolo: '•', color: '#475569', fondo: '#f1f5f9' },
  // Solo conciliación AS400
  noc: { texto: 'No contado', simbolo: '•', color: '#475569', fondo: '#e2e8f0' },
  nas: { texto: 'No en AS400', simbolo: '◆', color: '#6d28d9', fondo: '#ede9fe' },
};

const texto = (v) => String(v ?? '').trim();
const pad2 = (n) => String(n).padStart(2, '0');
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const redondear = (v) => Math.round(v * 1000) / 1000;

/** Día local AAAA-MM-DD de una fecha/hora. */
export const diaLocal = (f) => {
  const d = new Date(f);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
export const diaCorto = (iso) => (iso ? iso.split('-').reverse().join('/') : '');

const estadoDe = (dif) => (dif === null ? 'sin' : dif === 0 ? 'ok' : dif < 0 ? 'fal' : 'sob');

/** Conteo que vale de una línea: el último hecho. */
export function conteoVigente(l) {
  for (const n of [3, 2, 1]) {
    const q = num(l[`check${n}_qty`]);
    if (q !== null) return { cantidad: q, n };
  }
  return { cantidad: null, n: null };
}

/** Rango de días locales → límites ISO para filtrar registry_date. */
function limites(ini, fin) {
  const [a, b, c] = ini.split('-').map(Number);
  const [x, y, z] = fin.split('-').map(Number);
  return { desde: new Date(a, b - 1, c).toISOString(), hasta: new Date(x, y - 1, z + 1).toISOString() };
}

const PAGINA = 1000; // máximo de filas que devuelve Supabase por pedido
const PARALELO = 6; // pedidos simultáneos

/** Ejecuta las tareas (funciones async) de a `limite` a la vez, conservando el orden de los resultados. */
async function enParalelo(tareas, limite = PARALELO) {
  const res = new Array(tareas.length);
  let i = 0;
  const trabajador = async () => {
    while (i < tareas.length) {
      const k = i++;
      res[k] = await tareas[k]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limite, tareas.length) }, trabajador));
  return res;
}

/**
 * Lee todas las filas de una consulta de a 1000. La 1ª página trae también el total, así las
 * demás se piden EN PARALELO (antes iban una detrás de otra). `consulta(opciones)` debe armar la
 * consulta con `.select(columnas, opciones)` y un orden fijo.
 */
async function paginado(consulta) {
  const pagina = async (desde) => {
    const { data, error } = await consulta().range(desde, desde + PAGINA - 1);
    if (error) throw error;
    return data || [];
  };
  const { data, error, count } = await consulta({ count: 'exact' }).range(0, PAGINA - 1);
  if (error) throw error;
  const filas = [...(data || [])];
  if (filas.length < PAGINA) return filas;
  let desde = PAGINA;
  if (count > PAGINA) {
    const desdes = [];
    for (let d = PAGINA; d < count; d += PAGINA) desdes.push(d);
    const paginas = await enParalelo(desdes.map((d) => () => pagina(d)));
    paginas.forEach((p) => filas.push(...p));
    desde = desdes[desdes.length - 1] + PAGINA;
    if (paginas[paginas.length - 1].length < PAGINA) return filas;
  }
  // Sin total, o llegaron filas nuevas mientras se leía: sigue de a una página
  for (;;) {
    const p = await pagina(desde);
    filas.push(...p);
    if (p.length < PAGINA) return filas;
    desde += PAGINA;
  }
}

const COLUMNAS_LINEA =
  'uuid, id, load_code, order_group, line_status, ubic_code, sku_code, sku_desc, sku_lote, sku_fech_vencimiento, ' +
  'sku_um, sku_fac, sku_qty, check1_qty, check2_qty, check3_qty, check_coment';

/** Línea de ficha → fila de la conciliación WMS (conteo vigente, diferencia y estado). */
export function lineaConciliacion(l, ficha) {
  const sistema = num(l.sku_qty);
  const { cantidad, n } = conteoVigente(l);
  const dif = cantidad === null ? null : redondear(cantidad - (sistema ?? 0));
  return {
    uuid: l.uuid,
    id: l.id,
    load_code: l.load_code,
    order_group: l.order_group,
    line_status: l.line_status,
    ubic_code: l.ubic_code,
    sku_code: l.sku_code,
    sku_desc: l.sku_desc,
    sku_lote: l.sku_lote,
    sku_fech_vencimiento: l.sku_fech_vencimiento,
    sku_um: l.sku_um,
    sku_fac: l.sku_fac,
    coment: l.check_coment || '',
    dia: diaLocal(ficha?.registry_date),
    sistema,
    conteo: cantidad,
    conteoN: n,
    dif,
    estado: estadoDe(dif),
  };
}

export const ordenarLineas = (lista) =>
  lista.sort((a, b) => a.dia.localeCompare(b.dia) || String(a.order_group).localeCompare(String(b.order_group), 'es', { numeric: true }) || a.id - b.id);

/**
 * Fichas registradas entre ini y fin (AAAA-MM-DD, días locales) y todas sus líneas ya
 * convertidas para la conciliación WMS. `fichas` (load_code → ficha) sirve para saber si un
 * cambio en vivo pertenece al rango.
 */
export async function lineasConciliacionWms(ini, fin) {
  const { desde, hasta } = limites(ini, fin);
  const lista = await paginado((op) =>
    supabase.from('ciclico_fichas').select('load_code, order_group, registry_date', op).gte('registry_date', desde).lt('registry_date', hasta).order('registry_date').order('load_code'),
  );
  const fichas = new Map(lista.map((f) => [f.load_code, f]));
  // Líneas de a 100 fichas; los tramos también van en paralelo (cada uno ya pide sus páginas en paralelo)
  const codigos = [...fichas.keys()];
  const tramos = [];
  for (let i = 0; i < codigos.length; i += 100) tramos.push(codigos.slice(i, i + 100));
  const partes = await enParalelo(
    tramos.map((tramo) => () => paginado((op) => supabase.from('ciclico_lineas').select(COLUMNAS_LINEA, op).in('load_code', tramo).order('id'))),
    3,
  );
  const lineas = partes.flat();
  return { fichas, lineas: ordenarLineas(lineas.map((l) => lineaConciliacion(l, fichas.get(l.load_code)))) };
}

/** ¿La fecha/hora cae dentro del rango de días ini..fin? */
export const enRango = (fecha, ini, fin) => {
  const d = diaLocal(fecha);
  return !!d && d >= ini && d <= fin;
};

/** Stock AS400 cargado entre ini y fin (fecha de descarga). */
export async function stockAs400(ini, fin) {
  return paginado((op) =>
    supabase
      .from('ciclico_as400')
      .select('id, fecha_descarga, sku_code, sku_desc, sku_um, sku_fac, stock, bodega, bodega_desc, valor_unit, valor_total, cargado_por_nombre, cargado_en', op)
      .gte('fecha_descarga', ini)
      .lte('fecha_descarga', fin)
      .order('fecha_descarga')
      .order('sku_code')
      .order('id'), // desempate: con páginas en paralelo el orden debe ser único
  );
}

/**
 * Precios unitarios del maestro de SKU (solo los que tienen precio): Map SKU → precio.
 * Respaldo del valorizado cuando el AS400 no trae valor. Si aún no se corrió
 * ciclico_maestro_precio.sql devuelve un Map vacío con `faltaSql = true`.
 */
export async function preciosMaestro() {
  try {
    const filas = await paginado((op) =>
      supabase.from('ciclico_maestro').select('sku_code, precio_unit', op).not('precio_unit', 'is', null).order('sku_code'),
    );
    return new Map(filas.filter((f) => f.precio_unit !== null && Number(f.precio_unit) >= 0).map((f) => [String(f.sku_code).toUpperCase(), Number(f.precio_unit)]));
  } catch (err) {
    if (/precio_unit|column/i.test(err?.message || '')) {
      const vacio = new Map();
      vacio.faltaSql = true;
      return vacio;
    }
    throw err;
  }
}

/**
 * Conciliación AS400: por fecha de descarga y SKU, stock AS400 (suma de bodegas) contra lo
 * contado en HCO (suma del conteo vigente de las líneas del SKU en las fichas de ese día).
 * Solo se concilian los días que tienen carga AS400. Estados:
 *   ok / fal / sob: está en el AS400 y se contó en HCO.
 *   noc "No contado": está en el AS400 pero no tiene conteo en HCO (no vino en las fichas WMS
 *        de ese día, o sus líneas aún no se cuentan).
 *   nas "No en AS400": está en las fichas HCO/WMS pero no en el AS400 (dif. contra 0).
 * Valor unitario: el del AS400 (valorizado por uno o total ÷ stock). Si el AS400 no lo trae, o el
 * SKU no está en el AS400, se usa el precio unitario del maestro (`precios`: Map SKU → precio).
 * `fuentePrecio`: 'AS400' · 'MAESTRO' · null (sin precio). `valorCero`: el valor unitario es 0.
 */
export function conciliarAs400(lineasWms, stock, precios = null) {
  const fechas = new Set(stock.map((s) => s.fecha_descarga));
  const filas = new Map();
  const fila = (dia, sku) => {
    const k = `${dia}|${sku}`;
    if (!filas.has(k)) {
      filas.set(k, {
        clave: k, dia, sku_code: sku, sku_desc: '', sku_um: '', sku_fac: null,
        stock: 0, bodegas: [], valorUnit: null, valorInv: null, enAs400: false, conteo: null, lineas: 0, sinContar: 0,
      });
    }
    return filas.get(k);
  };
  stock.forEach((s) => {
    const f = fila(s.fecha_descarga, s.sku_code);
    f.enAs400 = true;
    f.stock = redondear(f.stock + Number(s.stock || 0));
    f.bodegas.push(`${s.bodega}: ${Number(s.stock).toLocaleString('es-PE')}`);
    f.sku_desc = f.sku_desc || s.sku_desc || '';
    f.sku_um = f.sku_um || s.sku_um || '';
    f.sku_fac = f.sku_fac ?? num(s.sku_fac);
    const vu = num(s.valor_unit);
    const vt = num(s.valor_total);
    f.valorUnit = f.valorUnit ?? (vu ?? (vt !== null && Number(s.stock) ? vt / Number(s.stock) : null));
    const vInv = vt ?? (vu !== null ? vu * Number(s.stock || 0) : null);
    if (vInv !== null) f.valorInv = redondear((f.valorInv ?? 0) + vInv);
  });
  lineasWms.forEach((l) => {
    if (!fechas.has(l.dia)) return;
    const f = fila(l.dia, String(l.sku_code).toUpperCase());
    f.lineas++;
    if (l.conteo === null) f.sinContar++;
    else f.conteo = redondear((f.conteo ?? 0) + l.conteo);
    f.sku_desc = f.sku_desc || l.sku_desc || '';
    f.sku_um = f.sku_um || l.sku_um || '';
    f.sku_fac = f.sku_fac ?? num(l.sku_fac);
  });
  return cerrarConciliacion(filas, precios);
}

/** Estado, precio (AS400 o maestro) y diferencia valorizada de cada fila día + SKU. */
function cerrarConciliacion(filas, precios) {
  return [...filas.values()]
    .map((f) => {
      const dif = f.conteo === null ? null : redondear(f.conteo - f.stock);
      const estado = !f.enAs400 ? 'nas' : dif === null ? 'noc' : estadoDe(dif);
      let { valorUnit, valorInv } = f;
      let fuentePrecio = valorUnit !== null ? 'AS400' : null;
      const pm = valorUnit === null ? precios?.get(f.sku_code) : undefined;
      if (pm !== undefined && pm >= 0) {
        valorUnit = pm;
        fuentePrecio = 'MAESTRO';
        // Valor del inventario AS400 con el precio del maestro (los "No en AS400" no tienen inventario AS400)
        if (f.enAs400 && valorInv === null) valorInv = redondear(f.stock * pm);
      }
      return { ...f, valorUnit, valorInv, fuentePrecio, valorCero: valorUnit === 0, dif, estado, difValor: dif !== null && valorUnit !== null ? redondear(dif * valorUnit) : null };
    })
    .sort((a, b) => a.dia.localeCompare(b.dia) || a.sku_code.localeCompare(b.sku_code));
}

// ---------------------------------------------------------------------------------------------
// Conciliación calculada en el servidor (ciclico_conciliacion_servidor.sql)
// En lugar de descargar todas las líneas del rango (pueden ser millones), el servidor filtra,
// cuenta, suma y ordena, y devuelve solo la página que se ve + recuadros + totales.
// ---------------------------------------------------------------------------------------------
export const FILAS_POR_PAGINA = 100;
const TRAMO_EXPORTAR = 5000; // filas por pedido al exportar (máximo del servidor)

const bodegaTexto = ([bodega, cant]) => `${bodega}: ${Number(cant).toLocaleString('es-PE')}`;

/**
 * Una página de la conciliación WMS ('WMS') o AS400 ('AS400') calculada en el servidor.
 * `resumen` = true también trae recuadros de estado, totales, cargas AS400 y fichas del rango
 * (al solo cambiar de página va en false: más rápido). Si el SQL aún no se corrió, el error
 * trae `faltaSql = true` y la pantalla usa el modo anterior (descarga todo).
 */
export async function conciliacionServidor(vista, { ini, fin, q = '', estado = null, desde = 0, cuantas = FILAS_POR_PAGINA, resumen = true, fichas = true }) {
  const funcion = vista === 'WMS' ? 'ciclico_conciliacion_wms' : 'ciclico_conciliacion_as400';
  let r;
  try {
    r = await rpc(funcion, {
      p_ini: ini, p_fin: fin, p_q: q?.trim() || null, p_estado: estado && estado !== 'all' ? estado : null,
      p_desde: desde, p_cuantas: cuantas, p_resumen: resumen, p_fichas: resumen && fichas,
    }, { tiempoMax: 120000 });
  } catch (err) {
    if (/could not find the function|does not exist|schema cache/i.test(err?.message || '')) {
      const e = new Error('Falta correr supabase/sql/ciclico_conciliacion_servidor.sql en Supabase: la conciliación usa el modo lento (descarga todas las líneas).');
      e.faltaSql = true;
      throw e;
    }
    throw err;
  }
  const filas = (r?.filas || []).map((f) => (vista === 'WMS'
    ? { ...f, sistema: nOrNull(f.sistema), conteo: nOrNull(f.conteo), dif: nOrNull(f.dif), coment: f.coment || '' }
    : {
      ...f,
      stock: Number(f.stock) || 0,
      conteo: nOrNull(f.conteo),
      dif: nOrNull(f.dif),
      difValor: nOrNull(f.difValor),
      valorUnit: nOrNull(f.valorUnit),
      valorInv: nOrNull(f.valorInv),
      bodegas: (f.bodegas || []).map(bodegaTexto),
      valorCero: f.valorUnit !== null && Number(f.valorUnit) === 0,
    }));
  const s = r?.resumen;
  return {
    filas,
    resumen: s
      ? {
        total: Number(s.total) || 0,
        contadas: Number(s.contadas) || 0,
        estados: s.estados || {},
        contadasEstado: s.contadasEstado || {},
        filtradas: Number(s.filtradas) || 0,
        totales: {
          sistema: Number(s.sistema) || 0,
          conteo: Number(s.conteo) || 0,
          dif: Number(s.dif) || 0,
          difValor: nOrNull(s.difValor) ?? 0,
          hayValor: s.difValor !== null && s.difValor !== undefined,
        },
        cargas: (s.cargas || []).map((c) => ({ fecha: c.fecha, filas: Number(c.filas) || 0, skus: Number(c.skus) || 0, por: c.por, en: c.en })),
        diasSinAs400: s.diasSinAs400 || [],
        fichas: s.fichas ? new Map(Object.entries(s.fichas)) : null, // load_code → día (null: no se pidió)
      }
      : null,
  };
}

/** Todas las filas filtradas (para exportar), pedidas al servidor de a 5 000. */
export async function todasConciliacionServidor(vista, params, total, alAvanzar) {
  const filas = [];
  for (let desde = 0; desde < total; desde += TRAMO_EXPORTAR) {
    const { filas: p } = await conciliacionServidor(vista, { ...params, desde, cuantas: TRAMO_EXPORTAR, resumen: false });
    filas.push(...p);
    alAvanzar?.(Math.min(desde + TRAMO_EXPORTAR, total), total);
    if (p.length < TRAMO_EXPORTAR) break;
  }
  return filas;
}

// ---------------------------------------------------------------------------------------------
// Dashboard: resumen calculado en el servidor
// ---------------------------------------------------------------------------------------------
const nOrNull = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * Resumen del dashboard (ciclico_dashboard_resumen.sql): en lugar de todas las líneas, el servidor
 * devuelve 1 fila por día + SKU del WMS, 1 por fecha + SKU del AS400 y los totales del ERU.
 * `q` filtra el ERU por código o descripción (igual que el buscador). Si la función aún no existe
 * lanza un error con `faltaSql = true`.
 */
export async function resumenDashboard(ini, fin, q) {
  try {
    const r = await rpc('ciclico_dashboard_resumen', { p_ini: ini, p_fin: fin, p_q: q?.trim() || null }, { tiempoMax: 120000 });
    return {
      wms: (r?.wms || []).map((w) => ({
        dia: w.d, sku: w.s, desc: w.ds || '', um: w.um || '', fac: nOrNull(w.f), sistema: Number(w.si) || 0,
        conteo: nOrNull(w.c), lineas: Number(w.l) || 0, sinContar: Number(w.sc) || 0, enWms: !!w.w, conN: !!w.n,
      })),
      as400: (r?.as400 || []).map((a) => ({
        fecha: a.d, sku: a.s, desc: a.ds || '', um: a.um || '', fac: nOrNull(a.f), stock: redondear(Number(a.st) || 0),
        valorUnit: nOrNull(a.vu), valorInv: a.vi === null || a.vi === undefined ? null : redondear(Number(a.vi)),
      })),
      eru: { total: Number(r?.eru?.total) || 0, contadas: Number(r?.eru?.contadas) || 0, conformes: Number(r?.eru?.conformes) || 0, enConteo: Number(r?.eru?.en_conteo) || 0 },
    };
  } catch (err) {
    if (/could not find the function|does not exist|schema cache/i.test(err?.message || '')) {
      const e = new Error('Falta correr supabase/sql/ciclico_dashboard_resumen.sql en Supabase: el dashboard usa el modo lento (descarga todas las líneas).');
      e.faltaSql = true;
      throw e;
    }
    throw err;
  }
}

/**
 * Mismo resumen que el servidor, armado en el navegador desde las líneas y el stock descargados.
 * Respaldo mientras no se corra el SQL (y referencia para comprobar que el servidor da lo mismo).
 */
export function resumirLocal(lineasWms, stock, q) {
  const qn = (q || '').trim().toLowerCase();
  const wms = new Map();
  const ubic = new Map();
  lineasWms.forEach((l) => {
    const sku = String(l.sku_code).toUpperCase();
    const k = `${l.dia}|${sku}`;
    const w = wms.get(k) || { dia: l.dia, sku, desc: '', um: '', fac: null, sistema: 0, conteo: null, lineas: 0, sinContar: 0, enWms: false, conN: false };
    w.desc = w.desc || l.sku_desc || '';
    w.um = w.um || l.sku_um || '';
    w.fac = w.fac ?? num(l.sku_fac);
    w.sistema = redondear(w.sistema + (l.sistema ?? 0));
    w.lineas++;
    if (l.conteo === null) w.sinContar++;
    else w.conteo = redondear((w.conteo ?? 0) + l.conteo);
    if (l.line_status === 'N') w.conN = true;
    else w.enWms = true;
    wms.set(k, w);
    if (qn && !`${l.sku_code} ${l.sku_desc || ''}`.toLowerCase().includes(qn)) return;
    const ku = `${l.dia}|${l.ubic_code}`;
    const u = ubic.get(ku) || { sinContar: 0, conDif: 0 };
    if (l.conteo === null) u.sinContar++;
    else if (l.dif !== 0) u.conDif++;
    ubic.set(ku, u);
  });
  const as400 = new Map();
  stock.forEach((s) => {
    const sku = String(s.sku_code).toUpperCase();
    const k = `${s.fecha_descarga}|${sku}`;
    const a = as400.get(k) || { fecha: s.fecha_descarga, sku, desc: '', um: '', fac: null, stock: 0, valorUnit: null, valorInv: null };
    a.desc = a.desc || s.sku_desc || '';
    a.um = a.um || s.sku_um || '';
    a.fac = a.fac ?? num(s.sku_fac);
    a.stock = redondear(a.stock + Number(s.stock || 0));
    const vu = num(s.valor_unit);
    const vt = num(s.valor_total);
    a.valorUnit = a.valorUnit ?? (vu ?? (vt !== null && Number(s.stock) ? vt / Number(s.stock) : null));
    const vInv = vt ?? (vu !== null ? vu * Number(s.stock || 0) : null);
    if (vInv !== null) a.valorInv = redondear((a.valorInv ?? 0) + vInv);
    as400.set(k, a);
  });
  const eru = { total: ubic.size, contadas: 0, conformes: 0, enConteo: 0 };
  ubic.forEach((u) => {
    if (u.sinContar) eru.enConteo++;
    else {
      eru.contadas++;
      if (!u.conDif) eru.conformes++;
    }
  });
  return { wms: [...wms.values()], as400: [...as400.values()], eru };
}

/** Conciliación AS400 (mismas filas que conciliarAs400) a partir del resumen día + SKU. */
export function conciliarResumen(resumen, precios = null) {
  const fechas = new Set(resumen.as400.map((a) => a.fecha));
  const filas = new Map();
  const fila = (dia, sku) => {
    const k = `${dia}|${sku}`;
    if (!filas.has(k)) {
      filas.set(k, {
        clave: k, dia, sku_code: sku, sku_desc: '', sku_um: '', sku_fac: null,
        stock: 0, bodegas: [], valorUnit: null, valorInv: null, enAs400: false, conteo: null, lineas: 0, sinContar: 0,
      });
    }
    return filas.get(k);
  };
  resumen.as400.forEach((a) => {
    const f = fila(a.fecha, a.sku);
    f.enAs400 = true;
    f.stock = a.stock;
    f.sku_desc = a.desc;
    f.sku_um = a.um;
    f.sku_fac = a.fac;
    f.valorUnit = a.valorUnit;
    f.valorInv = a.valorInv;
  });
  resumen.wms.forEach((w) => {
    if (!fechas.has(w.dia)) return;
    const f = fila(w.dia, w.sku);
    f.lineas = w.lineas;
    f.sinContar = w.sinContar;
    f.conteo = w.conteo;
    f.sku_desc = f.sku_desc || w.desc;
    f.sku_um = f.sku_um || w.um;
    f.sku_fac = f.sku_fac ?? w.fac;
  });
  return cerrarConciliacion(filas, precios);
}

/**
 * ERI HCO vs WMS desde el resumen día + SKU: SKU conformes ÷ total de SKU (los del WMS + los
 * nuevos que solo están en líneas N). Conforme = lo contado coincide con el sistema WMS y no le
 * quedan líneas sin contar. `q` filtra por código o descripción.
 */
export function eriWmsDe(wms, q) {
  const qn = (q || '').trim().toLowerCase();
  const r = { total: 0, conformes: 0, conDif: 0, enConteo: 0, soloN: 0, conN: 0 };
  (wms || []).forEach((s) => {
    if (qn && !`${s.sku} ${s.desc || ''}`.toLowerCase().includes(qn)) return;
    r.total++;
    if (!s.enWms) r.soloN++;
    else if (s.conN) r.conN++;
    if (s.sinContar) r.enConteo++;
    else if (Math.abs((s.conteo ?? 0) - s.sistema) < 1e-9) r.conformes++;
    else r.conDif++;
  });
  r.eri = r.total ? (r.conformes * 100) / r.total : null;
  return r;
}

// ---------------------------------------------------------------------------------------------
// Carga del Excel AS400
// ---------------------------------------------------------------------------------------------
const ALIAS_AS400 = {
  codigo: ['codigo', 'sku', 'cod', 'codigo o sku', 'sku code', 'sku_code', 'material', 'articulo'],
  descripcion: ['descripcion', 'desc', 'sku desc', 'sku_desc', 'descripcion articulo'],
  um: ['um', 'unidad', 'unidad medida', 'unidad de medida', 'sku um'],
  factor: ['factor', 'fac', 'facto', 'sku fac'],
  stock: ['stock', 'cantidad', 'saldo', 'qty', 'existencia'],
  bodega: ['bodega', 'almacen', 'cod bodega', 'codigo bodega'],
  bodegaDesc: ['desc bodega', 'descripcion bodega', 'desc  bodega', 'nombre bodega'],
  valorUnit: ['valorizado por uno', 'valorizado x uno', 'valor unitario', 'costo unitario', 'valorizado unitario', 'valor por uno'],
  valorTotal: ['valorizado total', 'valor total', 'total valorizado', 'costo total'],
  fecha: ['fecha de descarga', 'fecha descarga', 'f descarga', 'fecha', 'fecha_descarga'],
};
const OBLIGATORIAS = ['codigo', 'stock', 'bodega', 'fecha'];
const ETIQUETA = { codigo: 'Código', stock: 'Stock', bodega: 'Bodega', fecha: 'Fecha de descarga' };

/** Número del AS400: acepta 1,620 / 1.620,5 / -12 / 3.5. null = vacío, NaN = no es número. */
export function numeroAs400(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  let t = texto(v).replace(/\s/g, '');
  if (!t) return null;
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  else if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(',', '.');
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

/** Bodega normalizada: "principal" → PRINCIPAL, 72.0 → 72. */
const bodegaNormal = (v) => texto(v).replace(/\.0+$/, '').toUpperCase();

/** Fecha de descarga → AAAA-MM-DD (o '' si no es una fecha con día). */
function fechaDescarga(v) {
  const r = normalizarVencimiento(v);
  if (!r.ok || r.valor === '-' || r.valor.length !== 10) return '';
  const [d, m, a] = r.valor.split('/');
  return `${a}-${m}-${d}`;
}

/**
 * Lee el Excel AS400. Devuelve { filas, cargadas }:
 *   filas: { uid, filaExcel, fecha, codigo, ..., motivos, status, clave }
 *          status: LISTA · INVALIDA · DUPLICADA (misma fecha + código + bodega repetida en el archivo)
 *   cargadas: [{ fecha, filas }] fechas del archivo que YA tienen stock cargado (se reemplazarán)
 */
export async function analizarExcelAs400(archivo) {
  const matriz = await leerMatriz(archivo);
  let col = null;
  let filaEnc = -1;
  for (let i = 0; i < Math.min(15, matriz.length); i++) {
    const enc = matriz[i].map(encabezado);
    const c = Object.fromEntries(Object.entries(ALIAS_AS400).map(([k, alias]) => [k, enc.findIndex((h) => alias.includes(h))]));
    if (OBLIGATORIAS.filter((k) => c[k] >= 0).length >= 3) {
      const faltan = OBLIGATORIAS.filter((k) => c[k] < 0);
      if (faltan.length) throw new Error(`Falta la columna: ${faltan.map((k) => ETIQUETA[k]).join(', ')}.`);
      col = c;
      filaEnc = i;
      break;
    }
  }
  if (!col) {
    throw new Error('No se encontraron las columnas del AS400: Código, Descripción, UM, Factor, Stock, Bodega, Desc. Bodega, Valorizado por uno, Valorizado total, Fecha de descarga.');
  }
  const val = (r, k) => (col[k] >= 0 ? r[col[k]] : '');

  const filas = [];
  for (let i = filaEnc + 1; i < matriz.length; i++) {
    const r = matriz[i];
    if (r.every((c) => texto(c) === '')) continue;
    const f = {
      uid: `a${i}`,
      filaExcel: i + 1,
      codigo: texto(val(r, 'codigo')).replace(/\.0+$/, '').toUpperCase(),
      descripcion: texto(val(r, 'descripcion')),
      um: texto(val(r, 'um')).toUpperCase(),
      factor: numeroAs400(val(r, 'factor')),
      stock: numeroAs400(val(r, 'stock')),
      bodega: bodegaNormal(val(r, 'bodega')),
      bodegaDesc: texto(val(r, 'bodegaDesc')),
      valorUnit: numeroAs400(val(r, 'valorUnit')),
      valorTotal: numeroAs400(val(r, 'valorTotal')),
      fecha: fechaDescarga(val(r, 'fecha')),
      fechaTexto: val(r, 'fecha') instanceof Date ? '' : texto(val(r, 'fecha')),
      motivos: [],
      seleccionada: false,
    };
    filas.push(f);
  }
  validarFilasAs400(filas);
  return { filas, cargadas: await fechasCargadas(filas) };
}

export const claveAs400 = (f) => `${f.fecha}|${f.codigo}|${f.bodega}`;

/** Fechas del archivo que ya tienen stock AS400 cargado, con cuántas filas tienen. */
export async function fechasCargadas(filas) {
  const fechas = [...new Set(filas.filter((f) => f.status !== 'INVALIDA').map((f) => f.fecha).filter(Boolean))].sort();
  const res = [];
  for (const fecha of fechas) {
    const { count, error } = await supabase.from('ciclico_as400').select('id', { count: 'exact', head: true }).eq('fecha_descarga', fecha);
    if (error) throw error;
    if (count) res.push({ fecha, filas: count });
  }
  return res;
}

/** (Re)calcula estado y motivos de cada fila. Se llama también después de quitar filas. */
export function validarFilasAs400(filas) {
  const vistos = new Map();
  filas.forEach((f) => {
    const m = [];
    if (!f.codigo) m.push('Falta el código');
    if (f.stock === null) m.push('Falta el stock');
    else if (Number.isNaN(f.stock)) m.push('Stock no es un número');
    if (!f.bodega) m.push('Falta la bodega');
    else if (!BODEGAS_AS400.includes(f.bodega)) m.push(`Bodega "${f.bodega}" no permitida (solo ${BODEGAS_AS400.join(', ')})`);
    if (!f.fecha) m.push(f.fechaTexto ? `Fecha de descarga inválida: "${f.fechaTexto}"` : 'Falta la fecha de descarga');
    if (Number.isNaN(f.factor)) m.push('Factor no es un número');
    if (Number.isNaN(f.valorUnit)) m.push('Valorizado por uno no es un número');
    if (Number.isNaN(f.valorTotal)) m.push('Valorizado total no es un número');
    f.motivos = m;
    f.clave = claveAs400(f);
    if (m.length) f.status = 'INVALIDA';
    else if (vistos.has(f.clave)) {
      f.status = 'DUPLICADA';
      f.motivos = [`Repetida: igual a la fila ${vistos.get(f.clave)}`];
    } else {
      f.status = 'LISTA';
      vistos.set(f.clave, f.filaExcel);
    }
  });
  return filas;
}

export async function subirAs400(filas) {
  const payload = filas.map((f) => ({
    fecha: f.fecha,
    codigo: f.codigo,
    descripcion: f.descripcion,
    um: f.um,
    factor: f.factor === null || Number.isNaN(f.factor) ? '' : String(f.factor),
    stock: String(f.stock),
    bodega: f.bodega,
    bodega_desc: f.bodegaDesc,
    valor_unit: f.valorUnit === null || Number.isNaN(f.valorUnit) ? '' : String(f.valorUnit),
    valor_total: f.valorTotal === null || Number.isNaN(f.valorTotal) ? '' : String(f.valorTotal),
  }));
  // Una sola llamada: el servidor borra las fechas del archivo e inserta todo en una transacción
  // (si se partiera en tramos, el segundo tramo borraría lo que subió el primero).
  try {
    const r = await rpc('ciclico_cargar_as400', { p_filas: payload }, { tiempoMax: 300000 });
    return { insertadas: r?.insertadas || 0, omitidas: r?.omitidas || 0, invalidas: r?.invalidas || 0, reemplazadas: r?.reemplazadas || 0 };
  } catch (err) {
    throw errorSql(err);
  }
}

export async function eliminarCargaAs400(fecha) {
  try {
    return await rpc('ciclico_eliminar_as400', { p_fecha: fecha });
  } catch (err) {
    throw errorSql(err);
  }
}

const errorSql = (err) =>
  /could not find the function|does not exist|schema cache|relation .* does not exist/i.test(err?.message || '')
    ? new Error('Falta correr supabase/sql/ciclico_conciliacion.sql en Supabase (SQL Editor).')
    : err;
export const mensajeErrorSql = (err) => errorSql(err)?.message || String(err);

export async function descargarPlantillaAs400() {
  const XLSX = await import('xlsx');
  const hoja = XLSX.utils.aoa_to_sheet([
    ['Código', 'Descripción', 'UM', 'Factor', 'Stock', 'Bodega', 'Desc. Bodega', 'Valorizado por uno', 'Valorizado total', 'Fecha de descarga'],
    ['7010040059', 'PRODUCTO EJEMPLO 500 ML', 'CJ', 12, 480, 'PRINCIPAL', 'ALMACÉN PRINCIPAL', 2.5, 1200, '04/12/2026'],
    ['7010040059', 'PRODUCTO EJEMPLO 500 ML', 'CJ', 12, 24, '72', 'BODEGA 72', 2.5, 60, '04/12/2026'],
    ['7007070947', 'PRODUCTO EJEMPLO 1 KG', 'UND', 1, 250, '61', 'BODEGA 61', 4.1, 1025, '04/12/2026'],
  ]);
  hoja['!cols'] = [14, 36, 8, 8, 10, 12, 22, 18, 16, 18].map((wch) => ({ wch }));
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Stock AS400');
  XLSX.writeFile(libro, 'Plantilla_Stock_AS400.xlsx');
}

// ---------------------------------------------------------------------------------------------
// Exportar a Excel lo que se ve
// ---------------------------------------------------------------------------------------------
const NOMBRE_CONTEO = { 1: '1er conteo', 2: '2do conteo', 3: '3er conteo' };

export async function exportarConciliacionWms(filas, ini, fin) {
  const XLSX = await import('xlsx');
  const hoja = XLSX.utils.aoa_to_sheet([
    ['N°', 'Fecha', 'Ficha', 'Ubicación', 'Código', 'Descripción', 'Lote', 'F. Venc.', 'UM', 'Factor', 'Sistema WMS', 'Conteo HCO', 'Conteo', 'Dif.', 'Est.', 'Comentario'],
    ...filas.map((l, i) => [
      i + 1, diaCorto(l.dia), l.order_group, l.ubic_code, l.sku_code, l.sku_desc, l.sku_lote, l.sku_fech_vencimiento, l.sku_um, num(l.sku_fac),
      l.sistema, l.conteo, NOMBRE_CONTEO[l.conteoN] || '', l.dif, ESTADO_CONCILIACION[l.estado].texto, l.coment || '',
    ]),
  ]);
  hoja['!cols'] = [6, 11, 26, 12, 14, 40, 12, 11, 7, 7, 12, 12, 12, 9, 11, 40].map((wch) => ({ wch }));
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Conciliación WMS');
  XLSX.writeFile(libro, `Conciliacion_WMS_${ini}_${fin}.xlsx`);
}

export async function exportarConciliacionAs400(filas, ini, fin) {
  const XLSX = await import('xlsx');
  const hoja = XLSX.utils.aoa_to_sheet([
    ['N°', 'Fecha descarga', 'Código', 'Descripción', 'UM', 'Factor', 'Sistema AS400', 'Bodegas', 'Conteo HCO', 'Dif.', 'Est.', 'Dif. valorizada', 'Observación'],
    ...filas.map((f, i) => [
      i + 1, diaCorto(f.dia), f.sku_code, f.sku_desc, f.sku_um, f.sku_fac, f.stock, f.bodegas.join(' · '), f.conteo, f.dif,
      ESTADO_CONCILIACION[f.estado].texto, f.difValor, observacionAs400(f),
    ]),
  ]);
  hoja['!cols'] = [6, 13, 14, 40, 7, 7, 13, 26, 12, 9, 11, 14, 36].map((wch) => ({ wch }));
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Conciliación AS400');
  XLSX.writeFile(libro, `Conciliacion_AS400_${ini}_${fin}.xlsx`);
}

export function observacionAs400(f) {
  const o = [];
  if (!f.enAs400) o.push('Está en las fichas HCO, no en el AS400');
  if (f.enAs400 && !f.lineas) o.push('No está en las fichas HCO/WMS del día');
  if (f.sinContar && f.conteo !== null) o.push(`${f.sinContar} de ${f.lineas} línea(s) aún sin contar`);
  if (f.lineas && f.conteo === null) o.push(`${f.lineas} línea(s) aún sin contar`);
  return o.join(' · ');
}

export { formatearFechaHora };
