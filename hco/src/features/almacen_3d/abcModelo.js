import * as XLSX from 'xlsx';

// Clasificación ABC del almacén: Excel (A = SKU, B = categoría) cruzado con el stock (tabla stock_almacen).
// Todo es O(n) con Map/Set por SKU: el Excel se lee una vez y el cruce recorre el stock una vez.

// Categorías: letra A–E con "+" o "-" opcional (A+, A, A-, B, C…). Se toman las que traiga el Excel.
export const SIN_CAT = '-';
const COLOR_ABC = {
  'A+': '#9f1239', A: '#e11d48', 'A-': '#fb7185',
  'B+': '#c2410c', B: '#f59e0b', 'B-': '#fcd34d',
  'C+': '#0369a1', C: '#0ea5e9', 'C-': '#7dd3fc',
  D: '#8b5cf6', E: '#64748b', [SIN_CAT]: '#94a3b8',
};
export const colorAbc = (c) => COLOR_ABC[c] || COLOR_ABC[c?.[0]] || '#a3a3a3';
const ROTACION = { A: 'alta rotación', B: 'rotación media', C: 'baja rotación', D: 'muy baja rotación', E: 'sin rotación' };
export const nombreAbc = (c) => (c === SIN_CAT ? 'Sin categoría' : `${c} · ${ROTACION[c[0]] || ''}`);
/** Orden de prioridad: A+ < A < A- < B+ … < sin categoría (menor = más importante). */
export const rangoCat = (c) => (c === SIN_CAT || !c ? 999 : (c.charCodeAt(0) - 65) * 3 + (c[1] === '+' ? 0 : c[1] === '-' ? 2 : 1));
export const ordenarCats = (lista) => [...lista].sort((a, b) => rangoCat(a) - rangoCat(b));

/** Clave de SKU: texto, sin espacios, en mayúsculas. */
export const claveSku = (v) => String(v ?? '').trim().toUpperCase();
/** Misma clave sin ceros a la izquierda (Excel convierte 000123 en 123). */
const sinCeros = (k) => k.replace(/^0+(?=.)/, '');

/** "a", " A+ ", "Clase A", "CAT. B-", "A plus" → "A" / "A+" / "B-"; null si no es una categoría A–E. */
export const leerCategoria = (v) => {
  const t = String(v ?? '').trim().toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const m = /^(?:CLASE|CAT\.?|CATEGORIA|TIPO)?\s*([A-E])\s*(\+|-|PLUS|MAS|MENOS)?$/.exec(t);
  if (!m) return null;
  return m[1] + (!m[2] ? '' : m[2] === '-' || m[2] === 'MENOS' ? '-' : '+');
};

const MUESTRA = 5000; // ejemplos que se guardan de cada aviso (el total se cuenta siempre)
const empujar = (arr, x) => { if (arr.length < MUESTRA) arr.push(x); };

/**
 * Lee el Excel/CSV. Devuelve { mapa: Map<sku, cat>, info } con los poka-yokes del archivo.
 * Pensado para correr en un Web Worker (no toca el DOM).
 */
export function parsearAbc(buffer, nombre = '') {
  if (!/\.(xlsx|xlsm|xls|csv|txt)$/i.test(nombre)) throw new Error('Formato no soportado: sube un Excel (.xlsx / .xls) o .csv.');
  let wb;
  try {
    // dense + sin estilos ni fórmulas: la lectura más liviana que ofrece la librería
    wb = XLSX.read(buffer, { type: 'array', dense: true, cellStyles: false, cellFormula: false, cellHTML: false, cellText: false, cellDates: false });
  } catch {
    throw new Error('El archivo está dañado o no es un Excel válido.');
  }
  const hoja = wb.SheetNames[0];
  const ws = wb.Sheets[hoja];
  if (!ws || !ws['!ref']) throw new Error('La primera hoja del archivo está vacía.');
  const rango = XLSX.utils.decode_range(ws['!ref']);
  const conColumnasExtra = rango.e.c > 1;
  // solo se leen las columnas A y B (aunque la hoja tenga más)
  const filas = XLSX.utils.sheet_to_json(ws, {
    header: 1, raw: true, blankrows: false, defval: '',
    range: { s: { r: rango.s.r, c: 0 }, e: { r: rango.e.r, c: 1 } },
  });
  if (!filas.length) throw new Error('La primera hoja del archivo está vacía.');

  const info = {
    hoja, otrasHojas: wb.SheetNames.length - 1, conColumnasExtra,
    encabezado: null, filas: 0, validas: 0,
    sinSku: 0, sinCategoria: [], nSinCategoria: 0, invalidas: [], nInvalidas: 0,
    repetidos: 0, conflictos: [], nConflictos: 0, numericos: 0,
    porCat: {},
  };
  let i0 = 0;
  // encabezado: la primera fila no trae una categoría válida en la columna B
  const [h0, h1] = filas[0];
  if (!leerCategoria(h1) && String(h0 ?? '').trim()) {
    info.encabezado = `${String(h0).trim()} | ${String(h1 ?? '').trim()}`;
    i0 = 1;
  }
  const mapa = new Map();
  const conflicto = new Map(); // sku → Set de categorías vistas
  for (let i = i0; i < filas.length; i++) {
    const [a, b] = filas[i];
    const fila = rango.s.r + i + 1; // número de fila tal como se ve en Excel
    const sku = claveSku(a);
    const bTxt = String(b ?? '').trim();
    if (!sku && !bTxt) continue;
    info.filas++;
    if (!sku) { info.sinSku++; continue; }
    if (typeof a === 'number') info.numericos++;
    if (!bTxt) { info.nSinCategoria++; empujar(info.sinCategoria, { fila, sku }); continue; }
    const cat = leerCategoria(b);
    if (!cat) { info.nInvalidas++; empujar(info.invalidas, { fila, sku, valor: bTxt }); continue; }
    const previa = mapa.get(sku);
    if (previa) {
      info.repetidos++;
      if (previa !== cat) (conflicto.get(sku) || conflicto.set(sku, new Set([previa])).get(sku)).add(cat);
      continue; // se queda la primera aparición
    }
    mapa.set(sku, cat);
    info.porCat[cat] = (info.porCat[cat] || 0) + 1;
    info.validas++;
  }
  info.nConflictos = conflicto.size;
  for (const [sku, s] of conflicto) {
    if (info.conflictos.length >= MUESTRA) break;
    info.conflictos.push({ sku, cats: [...s].join(' / '), usada: mapa.get(sku) });
  }
  if (!mapa.size) {
    throw new Error(
      info.nInvalidas
        ? `Ninguna fila tiene una categoría válida en la columna B (ej. fila ${info.invalidas[0].fila}: "${info.invalidas[0].valor}"). Usa A+, A, B, C… (letra A–E con + o - opcional).`
        : 'No se encontraron SKU con categoría: la columna A debe tener el SKU y la B la categoría (A+, A, B, C…).',
    );
  }
  return { mapa, info };
}

/** Parseo fuera del hilo principal para archivos grandes; los pequeños se leen directo (sin costo de arrancar el worker). */
export async function leerArchivoAbc(archivo) {
  const buffer = await archivo.arrayBuffer();
  if (archivo.size < 256 * 1024 || typeof Worker === 'undefined') return parsearAbc(buffer, archivo.name);
  return new Promise((ok, mal) => {
    const w = new Worker(new URL('./abcWorker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => { w.terminate(); e.data.error ? mal(new Error(e.data.error)) : ok(e.data); };
    w.onerror = (e) => { w.terminate(); mal(new Error(e.message || 'No se pudo leer el archivo.')); };
    w.postMessage({ buffer, nombre: archivo.name }, [buffer]); // el buffer se transfiere (sin copiarlo)
  });
}

/**
 * Cruza la clasificación con el stock. Índices:
 *   mapa (Map sku→cat) + variante sin ceros → búsqueda O(1) por línea de stock.
 * porDefecto: categoría que toman los SKU con stock que no están en el Excel (ej. 'C'); null = quedan sin categoría.
 * Devuelve por ubicación su categoría (la del SKU con más cantidad) y los poka-yokes del cruce.
 */
export function cruzarAbc(stock, mapa, validas, separar, porDefecto = null) {
  const t0 = performance.now();
  // índice secundario: SKU sin ceros → clave original del Excel ("000123" en el Excel, "123" en el stock)
  const sinCerosIdx = new Map();
  for (const k of mapa.keys()) { const z = sinCeros(k); if (z !== k && !mapa.has(z) && !sinCerosIdx.has(z)) sinCerosIdx.set(z, k); }
  const usadas = new Set(); // claves del Excel encontradas en el stock
  const porSku = new Map(); // sku → { sku, desc, cat, qty, ubic:Set }
  const porUbic = new Map(); // ubic → { lineas, cats:Set, principal }
  let fueraMapa = 0;

  for (let i = 0; i < stock.length; i++) {
    const s = stock[i];
    const sku = s.sku;
    // la categoría se resuelve una sola vez por SKU (cache en porSku), no en cada línea
    let ks = porSku.get(sku);
    if (!ks) {
      const k = claveSku(sku);
      let clave = mapa.has(k) ? k : null;
      if (!clave) { const z = sinCeros(k); clave = mapa.has(z) ? z : sinCerosIdx.get(z) ?? null; }
      let cat = porDefecto || SIN_CAT;
      if (clave) { cat = mapa.get(clave); usadas.add(clave); }
      // asumida = no está en el Excel (tomó la categoría por defecto o quedó sin categoría)
      porSku.set(sku, (ks = { sku, desc: s.descripcion, cat, asumida: !clave, qty: 0, um: s.um, ubic: new Set() }));
    }
    const cat = ks.cat;
    ks.qty += Number(s.qty_on_hand) || 0;
    const u = s._ubic;
    if (!u || !validas.has(u)) { fueraMapa++; continue; }
    ks.ubic.add(u);
    let d = porUbic.get(u);
    if (!d) porUbic.set(u, (d = { lineas: [], cats: new Set(), principal: null }));
    // línea liviana (solo lo que usan el tooltip y la ficha), sin copiar todas las columnas del stock
    const linea = { sku, descripcion: s.descripcion, qty_on_hand: s.qty_on_hand, um: s.um, batch: s.batch, location: s.location, cat, asumida: ks.asumida };
    d.lineas.push(linea);
    d.cats.add(cat);
    if (!d.principal || linea.qty_on_hand > d.principal.qty_on_hand) d.principal = linea;
  }

  // ----- poka-yokes del cruce -----
  const excelSinStock = [];
  let nExcelSinStock = 0;
  const enExcel = new Set();
  for (const [k, c] of mapa) { enExcel.add(c); if (!usadas.has(k)) { nExcelSinStock++; empujar(excelSinStock, { sku: k, cat: c }); } }
  const stockSinCat = [];
  let nStockSinCat = 0;
  const skus = porDefecto ? { [porDefecto]: 0 } : { [SIN_CAT]: 0 };
  for (const c of enExcel) skus[c] = 0;
  for (const ks of porSku.values()) {
    skus[ks.cat] = (skus[ks.cat] || 0) + 1;
    if (ks.asumida) { nStockSinCat++; empujar(stockSinCat, ks); }
  }
  stockSinCat.sort((a, b) => b.qty - a.qty);

  const ubicaciones = new Map(); // ubic → { cat, mixta, nivel, rack, prof }
  const mixtas = [];
  for (const [u, d] of porUbic) {
    const sp = separar(u);
    const mixta = d.cats.size - (d.cats.has(SIN_CAT) ? 1 : 0) > 1; // A y C juntas en la misma ubicación
    const r = { cod: u, cat: d.principal.cat, mixta, cats: ordenarCats(d.cats).join(' / '), nivel: sp.nivel, rack: sp.rack, prof: sp.prof, lineas: d.lineas, principal: d.principal };
    ubicaciones.set(u, r);
    if (mixta) mixtas.push(r);
  }
  return {
    ubicaciones, skus, porSku, fueraMapa,
    excelSinStock, nExcelSinStock, stockSinCat, nStockSinCat, mixtas,
    cobertura: porSku.size ? 1 - nStockSinCat / porSku.size : 0,
    categorias: ordenarCats(Object.keys(skus)), // las del Excel + sin categoría
    tCruce: performance.now() - t0,
  };
}

// ---- Persistencia local (para no volver a subir el Excel en cada visita) ----
const LS = 'almacen3d.abc';
export function guardarAbcLocal(mapa, archivo) {
  try {
    let t = '';
    for (const [k, c] of mapa) t += `${k}\t${c}\n`;
    localStorage.setItem(LS, JSON.stringify({ archivo, fecha: Date.now(), datos: t }));
    return true;
  } catch {
    return false; // excede el espacio del navegador: queda solo en esta sesión
  }
}
export function leerAbcLocal() {
  try {
    const j = JSON.parse(localStorage.getItem(LS) || 'null');
    if (!j?.datos) return null;
    const mapa = new Map();
    for (const l of j.datos.split('\n')) { const t = l.indexOf('\t'); if (t > 0) mapa.set(l.slice(0, t), l.slice(t + 1)); }
    return { mapa, archivo: j.archivo, fecha: j.fecha };
  } catch {
    return null;
  }
}
export const borrarAbcLocal = () => { try { localStorage.removeItem(LS); } catch { /* nada */ } };
