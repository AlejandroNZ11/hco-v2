// Lectura del CSV de inventario (INVENTORY_DETAILS…csv) para la tabla stock_almacen.
// Todo se lee como TEXTO (no se pierden ceros: 010011, 0000000039).
// Solo se toman 8 columnas; el resto se ignora.

export const COLUMNAS_CSV = {
  sku: 'SKU',
  desc: 'Description',
  batch: 'Batch',
  loc: 'Location',
  qty: 'Qty On Hand',
  exp: 'Expiry Date',
  mov: 'Last Move Date',
  rec: 'Received Date',
};

const MESES = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const MESES_TXT = Object.keys(MESES);

/**
 * "17-AUG-2036" / "31-mar-31" / "01-JAN-2028" → "2036-08-17" (ISO, para la base).
 * Igual que ParseFecha del VBA: año de 2 dígitos = 20xx; día, mes y año deben ser válidos.
 * Devuelve { iso } si se pudo, { iso: null } si viene vacía, { iso: null, malo: texto } si no se entiende.
 */
export const parseFecha = (valor) => {
  const s = String(valor ?? '').replace(/"/g, '').trim().toUpperCase();
  if (!s) return { iso: null };
  const p = s.split('-');
  if (p.length !== 3 || !MESES[p[1]] || !/^\d{1,2}$/.test(p[0]) || !/^\d{2}(\d{2})?$/.test(p[2])) return { iso: null, malo: s };
  const dd = +p[0];
  const mm = MESES[p[1]];
  let yy = +p[2];
  if (yy < 100) yy += 2000; // "24" → 2024
  const d = new Date(Date.UTC(yy, mm - 1, dd));
  // 31-FEB no existe (el Date lo pasaría a marzo): se rechaza
  if (yy < 1900 || yy > 2100 || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return { iso: null, malo: s };
  return { iso: `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}` };
};

/** "2036-08-17" → "17-AUG-2036" (formato uniforme para mostrar). */
export const fechaUniforme = (iso) => {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}-${MESES_TXT[+m - 1] || '???'}-${y}`;
};

/**
 * Ubicación del CSV → con guiones para hacer match con el almacén.
 *   010011 → 01-001-1   (rack 2 dígitos, profundidad 3, nivel 1)
 *   P50013 → P5-001-3   (peligrosos)   ·   M10013 → M1-001-3 (médicos)
 *   R05282 → R05-28-2   (rackbay: rack 2, posición 2, nivel 1)
 * Pisos (PISO02), BOD-081-FO, INSHIP…, RECEIVE01 y cualquier otro: se dejan tal cual.
 */
export const formatearUbicacion = (valor) => {
  const t = String(valor ?? '').trim().toUpperCase();
  let m = t.match(/^(\d{2})(\d{3})(\d)$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^([PM]\d)(\d{3})(\d)$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(R\d{2})(\d{2})(\d)$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return t;
};

/** Parser CSV (RFC 4180): comillas, comas y saltos de línea dentro de comillas. */
export const parseCsv = (texto) => {
  const filas = [];
  let fila = [];
  let campo = '';
  let enComillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (enComillas) {
      if (c === '"') {
        if (texto[i + 1] === '"') { campo += '"'; i++; } else enComillas = false;
      } else campo += c;
    } else if (c === '"') enComillas = true;
    else if (c === ',') { fila.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      fila.push(campo);
      if (fila.length > 1 || fila[0] !== '') filas.push(fila);
      fila = [];
      campo = '';
    } else campo += c;
  }
  if (campo !== '' || fila.length) { fila.push(campo); filas.push(fila); }
  return filas;
};

const normCab = (s) => String(s ?? '').replace(/^\uFEFF/, '').trim().toUpperCase().replace(/\s+/g, ' ');

/** Lee el archivo como texto: UTF-8 y, si trae caracteres raros, Windows-1252 (Excel en español). */
export const leerTextoArchivo = async (archivo) => {
  const buf = await archivo.arrayBuffer();
  const utf8 = new TextDecoder('utf-8').decode(buf);
  if (!utf8.includes('�')) return utf8;
  try { return new TextDecoder('windows-1252').decode(buf); } catch { return utf8; }
};

/**
 * Texto del CSV → { filas, resumen }.
 * filas: consolidadas por SKU + Batch + Location + Expiry (como el VBA), cantidades sumadas,
 * último movimiento = el más reciente, recepción = la más antigua.
 * Lanza Error si el archivo no es el reporte correcto (poka-yoke).
 */
export const procesarCsvStock = (texto) => {
  const tabla = parseCsv(texto);
  if (tabla.length < 2) throw new Error('El archivo está vacío o no tiene filas de datos.');
  const cab = tabla[0].map(normCab);
  const idx = {};
  const faltan = [];
  Object.entries(COLUMNAS_CSV).forEach(([k, nombre]) => {
    const i = cab.indexOf(normCab(nombre));
    if (i < 0) faltan.push(nombre);
    idx[k] = i;
  });
  if (faltan.length) {
    throw new Error(`No es el reporte de inventario esperado: faltan las columnas ${faltan.map((x) => `"${x}"`).join(', ')}.`);
  }

  const mapa = new Map();
  const r = {
    filasCsv: 0, sinSku: 0, sinUbicacion: 0, cantidadMala: 0, cantidadNegativa: 0,
    fechasMalas: [], ubicacionesFormateadas: 0, consolidadas: 0,
  };
  const malaFecha = (col, f, linea) => { if (f.malo && r.fechasMalas.length < 200) r.fechasMalas.push({ col, valor: f.malo, linea }); };

  for (let n = 1; n < tabla.length; n++) {
    const f = tabla[n];
    if (f.every((x) => !String(x).trim())) continue;
    r.filasCsv++;
    const sku = String(f[idx.sku] ?? '').trim();
    const locCsv = String(f[idx.loc] ?? '').trim().toUpperCase();
    if (!sku) { r.sinSku++; continue; }
    if (!locCsv) { r.sinUbicacion++; continue; }
    const qtyTxt = String(f[idx.qty] ?? '').trim().replace(/,/g, '');
    let qty = qtyTxt === '' ? 0 : Number(qtyTxt);
    const problemas = [];
    if (!Number.isFinite(qty)) { r.cantidadMala++; qty = 0; problemas.push(`Cantidad "${qtyTxt}" no numérica`); }
    if (qty < 0) { r.cantidadNegativa++; qty = 0; problemas.push('Cantidad negativa'); }

    const exp = parseFecha(f[idx.exp]);
    const mov = parseFecha(f[idx.mov]);
    const rec = parseFecha(f[idx.rec]);
    malaFecha('Expiry Date', exp, n + 1);
    malaFecha('Last Move Date', mov, n + 1);
    malaFecha('Received Date', rec, n + 1);
    [['Expiry Date', exp], ['Last Move Date', mov], ['Received Date', rec]].forEach(([c, x]) => { if (x.malo) problemas.push(`${c} "${x.malo}" no es fecha`); });

    const loc = formatearUbicacion(locCsv);
    if (loc !== locCsv) r.ubicacionesFormateadas++;
    const batch = String(f[idx.batch] ?? '').trim();
    // fecha no convertible: va en la llave como texto (no se mezcla con otra)
    const llave = `${sku}|${batch}|${loc}|${exp.iso ?? exp.malo ?? ''}`;
    const prev = mapa.get(llave);
    if (prev) {
      r.consolidadas++;
      prev.qty += qty;
      prev._filas.push(n + 1);
      problemas.forEach((p) => prev._problemas.includes(p) || prev._problemas.push(p));
      if (mov.iso && (!prev.mov || mov.iso > prev.mov)) prev.mov = mov.iso;
      if (rec.iso && (!prev.rec || rec.iso < prev.rec)) prev.rec = rec.iso;
      continue;
    }
    mapa.set(llave, {
      sku,
      desc: String(f[idx.desc] ?? '').trim(),
      batch,
      loc,
      loc_csv: locCsv,
      qty,
      exp: exp.iso,
      mov: mov.iso,
      rec: rec.iso,
      _filas: [n + 1], // filas del CSV (para la previsualización; no se suben)
      _problemas: problemas,
    });
  }
  const filas = [...mapa.values()];
  if (!filas.length) throw new Error('El archivo no tiene filas válidas (todas sin SKU o sin ubicación).');
  r.filas = filas.length;
  r.skus = new Set(filas.map((x) => x.sku)).size;
  r.unidades = filas.reduce((s, x) => s + x.qty, 0);
  r.conVencimiento = filas.filter((x) => x.exp).length;
  return { filas, resumen: r };
};

/** "INVENTORY_DETAILS_…_20261211_131222.csv" → Date del reporte (o null). */
export const fechaDelNombre = (nombre) => {
  const m = String(nombre || '').match(/_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
};

/** Color fijo por SKU (el mismo SKU siempre sale del mismo color, aunque cambien los filtros). */
const cacheColor = new Map();
export const colorSku = (sku) => {
  if (cacheColor.has(sku)) return cacheColor.get(sku);
  let h = 2166136261;
  for (let i = 0; i < sku.length; i++) { h ^= sku.charCodeAt(i); h = Math.imul(h, 16777619); }
  h >>>= 0;
  const hue = (h % 360) / 360;
  const s = 0.62 + ((h >> 9) % 30) / 100; // 0.62–0.91
  const l = 0.42 + ((h >> 17) % 20) / 100; // 0.42–0.61
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const canal = (t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    const v = x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  const c = `#${canal(hue + 1 / 3)}${canal(hue)}${canal(hue - 1 / 3)}`;
  cacheColor.set(sku, c);
  return c;
};

// fecha de hoy en hora local (Lima), no UTC
const hoyISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const DIA = 86400000;
export const diasHasta = (iso) => (iso ? Math.round((new Date(`${iso}T00:00:00`) - new Date(`${hoyISO()}T00:00:00`)) / DIA) : null);

/** Quita los campos de la previsualización (_filas, _problemas…) antes de subir. */
export const filaParaSubir = ({ sku, desc, batch, loc, loc_csv, qty, exp, mov, rec }) => ({ sku, desc, batch, loc, loc_csv, qty, exp, mov, rec });

/** Buscador de SKU: acepta varios términos separados por coma, punto y coma o salto de línea ("SKU1, SKU2, SKU3"). */
export const terminosBusqueda = (texto) =>
  String(texto || '').split(/[,;\r\n\t]+/).map((t) => t.trim().toUpperCase()).filter(Boolean);

/** true si el SKU contiene alguno de los términos (ya en mayúsculas). Solo mira el código, no la descripción. */
export const coincideTerminos = (terminos, sku) => {
  const s = String(sku || '').toUpperCase();
  return terminos.some((t) => s.includes(t));
};

/** Al pegar una columna copiada de Excel (un SKU por línea) la convierte en "SKU1, SKU2, …" en vez de juntarla. */
export const pegarListaSkus = (e, setValor) => {
  const txt = e.clipboardData?.getData('text') || '';
  if (!/[\r\n\t]/.test(txt)) return;
  e.preventDefault();
  const el = e.target;
  const lista = txt.split(/[\r\n\t]+/).map((t) => t.trim()).filter(Boolean).join(', ');
  setValor(el.value.slice(0, el.selectionStart ?? el.value.length) + lista + el.value.slice(el.selectionEnd ?? el.value.length));
};
