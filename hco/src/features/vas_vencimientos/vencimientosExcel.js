import * as XLSX from 'xlsx';
import { COLUMNAS } from './columnas';

// Lectura del Excel diario de vencimientos (corre dentro de un Web Worker: la pantalla no se traba).
//
//   1. Busca la fila de títulos (debe ser la 1ª; por poka-yoke revisa hasta la 10ª y todas las hojas).
//   2. Filtra "Receiving Country Name" = Peru (sin importar mayúsculas, tildes ni espacios).
//   3. Toma Legacy Stock Number + Batch + Shelf Life Expiration.
//   4. Descarta filas sin SKU, sin lote o con fecha inválida (y dice cuáles y por qué).
//   5. Elimina duplicados con la llave concatenada SKU|LOTE|FECHA.
//   6. Ordena y calcula la huella SHA-256 (la misma que calcula Supabase) para saber si ya se cargó.

export { COLUMNAS };
const PAIS = 'PERU';
const MAX_MUESTRA = 25;
const SEP = '\u0001'; // separador de la llave: nunca aparece en un código (se quitan los caracteres de control)

const normalizar = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

// SKU / lote: mayúsculas, sin espacios a los lados ni caracteres de control (TAB, saltos de línea…)
// eslint-disable-next-line no-control-regex
const limpiarCodigo = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().toUpperCase();

/** Texto de una celda de código. Números: sin notación científica y conservando ceros a la izquierda. */
function textoCelda(c) {
  if (!c || c.v === undefined || c.v === null) return '';
  if (c.t === 'n') {
    if (c.w && /^\d+$/.test(c.w)) return c.w; // formato "000123" → respeta los ceros
    return Number.isInteger(c.v) ? String(c.v) : String(c.w ?? c.v);
  }
  return String(c.w ?? c.v);
}

const MESES = {
  jan: 1, ene: 1, feb: 2, mar: 3, apr: 4, abr: 4, may: 5, jun: 6, jul: 7, aug: 8, ago: 8,
  sep: 9, set: 9, oct: 10, nov: 11, dec: 12, dic: 12,
};
const dos = (n) => String(n).padStart(2, '0');

function fechaValida(y, m, d) {
  if (y < 100) y += 2000;
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > ultimo) return null;
  return `${y}-${dos(m)}-${dos(d)}`;
}

/**
 * Celda de fecha → 'AAAA-MM-DD' o null.
 * ordenTexto: 'DMY' | 'MDY' para fechas escritas como texto "01/02/2027" (se detecta por columna).
 */
function aFecha(c, ordenTexto, fecha1904 = false) {
  if (!c || c.v === undefined || c.v === null || c.v === '') return null;
  if (c.t === 'n') {
    const v = c.v;
    if (v >= 20000101 && v <= 21001231 && Number.isInteger(v)) {
      // escrito como número 20271231
      return fechaValida(Math.floor(v / 10000), Math.floor(v / 100) % 100, v % 100);
    }
    // número de serie de Excel: días desde 30/12/1899 (o desde 1904 en libros de Mac); la hora se ignora
    const d = new Date(Date.UTC(1899, 11, 30) + (Math.floor(v) + (fecha1904 ? 1462 : 0)) * 86400000);
    return fechaValida(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  if (c.t === 'd' && c.v instanceof Date) {
    return fechaValida(c.v.getFullYear(), c.v.getMonth() + 1, c.v.getDate());
  }
  const s = String(c.v).trim();
  let m;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return fechaValida(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/))) {
    const a = +m[1];
    const b = +m[2];
    const y = +m[3];
    if (a > 12) return fechaValida(y, b, a);
    if (b > 12) return fechaValida(y, a, b);
    return ordenTexto === 'MDY' ? fechaValida(y, a, b) : fechaValida(y, b, a);
  }
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) return fechaValida(+m[1], +m[2], +m[3]);
  // 31-Dec-2027 · 31 dic 2027
  if ((m = s.match(/^(\d{1,2})[\s\-/.]+([a-zA-Z]{3})[a-zA-Z]*\.?[\s\-/.,]+(\d{2,4})/))) {
    const mes = MESES[m[2].toLowerCase()];
    return mes ? fechaValida(+m[3], mes, +m[1]) : null;
  }
  // Dec 31, 2027
  if ((m = s.match(/^([a-zA-Z]{3})[a-zA-Z]*\.?\s+(\d{1,2}),?\s+(\d{2,4})/))) {
    const mes = MESES[m[1].toLowerCase()];
    return mes ? fechaValida(+m[3], mes, +m[2]) : null;
  }
  return null;
}

/** ¿Las fechas escritas como texto vienen día/mes o mes/día? Se decide mirando toda la columna. */
function detectarOrden(hoja, col, filasPeru) {
  let dmy = 0;
  let mdy = 0;
  for (const r of filasPeru) {
    const c = hoja[col + (r + 1)];
    if (!c || c.t !== 's') continue;
    const m = String(c.v).trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/);
    if (!m) continue;
    if (+m[1] > 12) dmy++;
    else if (+m[2] > 12) mdy++;
  }
  return mdy > dmy ? 'MDY' : 'DMY';
}

/** Busca la fila de títulos en una hoja. Devuelve { fila, cols:{pais,sku,lote,vence}, faltan, titulos }. */
function buscarTitulos(hoja) {
  if (!hoja?.['!ref']) return null;
  const rango = XLSX.utils.decode_range(hoja['!ref']);
  let mejor = null;
  for (let r = rango.s.r; r <= Math.min(rango.s.r + 9, rango.e.r); r++) {
    const titulos = [];
    for (let c = rango.s.c; c <= rango.e.c; c++) {
      const celda = hoja[XLSX.utils.encode_cell({ r, c })];
      if (celda && celda.v !== undefined && String(celda.v).trim() !== '') titulos.push({ c, texto: String(celda.v).trim(), n: normalizar(celda.v) });
    }
    if (!titulos.length) continue;
    const cols = {};
    const faltan = [];
    for (const [clave, nombre] of Object.entries(COLUMNAS)) {
      const objetivo = normalizar(nombre);
      // exacto primero; si no, el título que lo contiene ("Shelf Life Expiration Date")
      const t = titulos.find((x) => x.n === objetivo) || titulos.find((x) => x.n.includes(objetivo));
      if (t) cols[clave] = XLSX.utils.encode_col(t.c);
      else faltan.push(nombre);
    }
    const encontrado = { fila: r, cols, faltan, titulos: titulos.map((x) => x.texto), rango };
    if (!faltan.length) return encontrado;
    if (!mejor || faltan.length < mejor.faltan.length) mejor = encontrado;
  }
  return mejor;
}

async function sha256(texto) {
  const datos = new TextEncoder().encode(texto);
  const h = await crypto.subtle.digest('SHA-256', datos);
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
}

const comparar = (a, b) => (a < b ? -1 : a > b ? 1 : 0); // orden por código (= collate "C" de Postgres)

/**
 * Lee el archivo y devuelve el resultado listo para subir.
 * avisar(texto) informa el avance.
 */
export async function leerExcelVencimientos(buffer, nombreArchivo, avisar = () => {}) {
  const t0 = performance.now();
  avisar('Abriendo el archivo…');
  const opciones = { type: 'array', cellFormula: false, cellHTML: false, cellStyles: false, raw: /\.csv$/i.test(nombreArchivo) };
  let libro = XLSX.read(buffer, { ...opciones, sheets: 0 });

  avisar('Buscando las columnas…');
  let hojaNombre = libro.SheetNames[0];
  let titulos = buscarTitulos(libro.Sheets[hojaNombre]);
  if ((!titulos || titulos.faltan.length) && libro.SheetNames.length > 1) {
    // poka-yoke: las columnas pueden estar en otra hoja
    libro = XLSX.read(buffer, opciones);
    for (const n of libro.SheetNames) {
      const t = buscarTitulos(libro.Sheets[n]);
      if (t && (!titulos || t.faltan.length < titulos.faltan.length)) {
        titulos = t;
        hojaNombre = n;
      }
      if (t && !t.faltan.length) break;
    }
  }
  if (!titulos) throw new Error('El archivo está vacío: no tiene filas ni títulos.');
  if (titulos.faltan.length) {
    throw new Error(
      `No se encontraron las columnas: ${titulos.faltan.join(', ')}.\n` +
        `La primera fila debe tener los títulos. Títulos encontrados: ${titulos.titulos.slice(0, 30).join(' · ') || '(ninguno)'}`,
    );
  }

  const hoja = libro.Sheets[hojaNombre];
  const { fila, cols, rango } = titulos;
  const desde = fila + 1;
  const hasta = rango.e.r;

  avisar('Filtrando Perú…');
  const paises = new Map();
  const filasPeru = [];
  let filasExcel = 0;
  for (let r = desde; r <= hasta; r++) {
    const fila1 = r + 1;
    const cP = hoja[cols.pais + fila1];
    const cS = hoja[cols.sku + fila1];
    if (!cP && !cS && !hoja[cols.lote + fila1] && !hoja[cols.vence + fila1]) continue; // fila vacía
    filasExcel++;
    const pais = normalizar(cP?.v).toUpperCase();
    if (pais === PAIS) filasPeru.push(r);
    else paises.set(pais || '(vacío)', (paises.get(pais || '(vacío)') || 0) + 1);
  }

  const otrosPaises = [...paises.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([p, n]) => `${p} (${n})`);
  if (!filasPeru.length) {
    throw new Error(
      `El archivo no tiene filas de Perú en "${COLUMNAS.pais}" (${filasExcel} filas leídas).` +
        (otrosPaises.length ? `\nPaíses encontrados: ${otrosPaises.join(', ')}` : ''),
    );
  }

  avisar(`Validando ${filasPeru.length.toLocaleString('es-PE')} filas de Perú…`);
  const ordenTexto = detectarOrden(hoja, cols.vence, filasPeru);
  const fecha1904 = !!libro.Workbook?.WBProps?.date1904;
  const unicos = new Map(); // SKU|LOTE|FECHA → fila
  const fechasPorLote = new Map(); // SKU|LOTE → Set(fechas)
  const descartes = { sinSku: 0, sinLote: 0, sinFecha: 0, fechaInvalida: 0, muyLargo: 0 };
  const muestraDescartes = [];
  const duplicadas = [];
  let duplicados = 0;

  for (const r of filasPeru) {
    const f1 = r + 1;
    const sku = limpiarCodigo(textoCelda(hoja[cols.sku + f1]));
    const lote = limpiarCodigo(textoCelda(hoja[cols.lote + f1]));
    const cV = hoja[cols.vence + f1];
    const fecha = aFecha(cV, ordenTexto, fecha1904);

    let motivo = null;
    if (!sku) { descartes.sinSku++; motivo = 'Sin Legacy Stock Number'; }
    else if (!lote) { descartes.sinLote++; motivo = 'Sin Batch'; }
    else if (!cV || cV.v === '' || cV.v === undefined) { descartes.sinFecha++; motivo = 'Sin fecha de vencimiento'; }
    else if (!fecha) { descartes.fechaInvalida++; motivo = `Fecha no válida: "${cV.w ?? cV.v}"`; }
    else if (sku.length > 80 || lote.length > 80) { descartes.muyLargo++; motivo = 'SKU o lote de más de 80 caracteres'; }
    if (motivo) {
      if (muestraDescartes.length < MAX_MUESTRA) muestraDescartes.push({ fila: f1, sku, lote, motivo });
      continue;
    }

    const llave = `${sku}${SEP}${lote}${SEP}${fecha}`; // llave concatenada para quitar duplicados
    if (unicos.has(llave)) {
      duplicados++;
      if (duplicadas.length < MAX_MUESTRA) duplicadas.push({ fila: f1, primera: unicos.get(llave), sku, lote, fecha });
      continue;
    }
    unicos.set(llave, f1);
    const kl = `${sku}${SEP}${lote}`;
    let set = fechasPorLote.get(kl);
    if (!set) fechasPorLote.set(kl, (set = new Set()));
    set.add(fecha);
  }

  if (!unicos.size) {
    throw new Error('Ninguna fila de Perú tiene SKU, lote y fecha válidos. Revisa las columnas del archivo.');
  }

  // Poka-yoke: el mismo SKU + lote con fechas distintas (se cargan todas, pero se avisa)
  const conflictos = [];
  for (const [kl, set] of fechasPorLote) {
    if (set.size > 1) {
      const [sku, lote] = kl.split(SEP);
      conflictos.push({ sku, lote, fechas: [...set].sort() });
    }
  }

  avisar('Ordenando y calculando la huella…');
  const filas = [...unicos.keys()].map((k) => k.split(SEP));
  filas.sort((a, b) => comparar(a[0], b[0]) || comparar(a[1], b[1]) || comparar(a[2], b[2]));
  const sku = new Array(filas.length);
  const lote = new Array(filas.length);
  const vence = new Array(filas.length);
  const lineas = new Array(filas.length);
  for (let i = 0; i < filas.length; i++) {
    const [s, l, v] = filas[i];
    sku[i] = s;
    lote[i] = l;
    vence[i] = v;
    lineas[i] = `${s}\t${l}\t${v}`;
  }
  const hash = await sha256(lineas.join('\n'));

  const hoy = new Date();
  const hoyIso = `${hoy.getFullYear()}-${dos(hoy.getMonth() + 1)}-${dos(hoy.getDate())}`;
  let vencidos = 0;
  let minFecha = vence[0];
  let maxFecha = vence[0];
  for (const v of vence) {
    if (v < hoyIso) vencidos++;
    if (v < minFecha) minFecha = v;
    if (v > maxFecha) maxFecha = v;
  }

  const totalDescartados = Object.values(descartes).reduce((a, b) => a + b, 0);
  return {
    archivo: nombreArchivo,
    hoja: hojaNombre,
    sku,
    lote,
    vence,
    hash,
    resumen: {
      filasExcel,
      filasPeru: filasPeru.length,
      otrosPaises,
      descartados: totalDescartados,
      descartes,
      duplicados,
      unicos: sku.length,
      skus: new Set(sku).size,
      conflictos: conflictos.length,
      vencidos,
      minFecha,
      maxFecha,
      ordenTexto,
      ms: Math.round(performance.now() - t0),
    },
    muestraDescartes,
    duplicadas,
    conflictos: conflictos.slice(0, MAX_MUESTRA),
  };
}
