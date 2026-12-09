/**
 * Interpretación de lecturas: códigos GS1 (GTIN, lote, vencimiento, serie) y texto libre de
 * etiquetas (LOTE / VENC / FAB). Independiente de "Toma de Lotes" para poder compararlos.
 */

export interface ParsedLabel {
  gtin: string | null;
  lote: string | null;
  vencimiento: string | null; // ISO yyyy-mm-dd o texto tal como se leyó
  fabricacion: string | null;
  serie: string | null;
  fuente: { lote?: 'gs1' | 'texto'; vencimiento?: 'gs1' | 'texto' };
}

const GS = '\u001d';

/** AAMMDD de GS1 → yyyy-mm-dd (DD = 00 significa último día del mes). */
export function gs1Date(v: string): string | null {
  if (!/^\d{6}$/.test(v)) return null;
  const yy = Number(v.slice(0, 2));
  const mm = Number(v.slice(2, 4));
  let dd = Number(v.slice(4, 6));
  if (mm < 1 || mm > 12) return null;
  const yyyy = yy >= 51 ? 1900 + yy : 2000 + yy;
  if (dd === 0) dd = new Date(yyyy, mm, 0).getDate();
  return `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

const FIXED: Record<string, number> = { '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2 };
const VARIABLE = new Set(['10', '21', '22', '240', '241', '250', '30', '37', '90', '91', '92', '93', '94', '95', '96', '97', '98', '99']);

/** Elementos GS1 de un código (formato "(01)…(17)…" o crudo con separador GS/FNC1). */
export function parseGs1(raw: string): Record<string, string> | null {
  let s = raw.trim().replace(/^\][A-Za-z]\d/, ''); // identificador de simbología (]C1, ]d2, ]Q3)
  const out: Record<string, string> = {};
  if (/^\(\d{2,4}\)/.test(s)) {
    const re = /\((\d{2,4})\)([^(]*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) out[m[1]] = m[2].trim();
    return Object.keys(out).length ? out : null;
  }
  if (!/^(01|02|10|11|17|21|00)\d/.test(s)) return null;
  s = s.replace(/[èñ]/g, GS); // algunos lectores devuelven FNC1 como è/ñ
  let guard = 0;
  while (s.length && guard++ < 20) {
    const ai2 = s.slice(0, 2);
    const ai3 = s.slice(0, 3);
    if (FIXED[ai2]) {
      out[ai2] = s.slice(2, 2 + FIXED[ai2]);
      s = s.slice(2 + FIXED[ai2]);
    } else if (VARIABLE.has(ai3) || VARIABLE.has(ai2)) {
      const ai = VARIABLE.has(ai3) ? ai3 : ai2;
      const rest = s.slice(ai.length);
      const end = rest.indexOf(GS);
      out[ai] = (end >= 0 ? rest.slice(0, end) : rest).slice(0, 30);
      s = end >= 0 ? rest.slice(end + 1) : '';
    } else break;
    if (s.startsWith(GS)) s = s.slice(1);
  }
  return Object.keys(out).length ? out : null;
}

const MESES: Record<string, number> = {
  ENE: 1, JAN: 1, FEB: 2, MAR: 3, ABR: 4, APR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8, AUG: 8,
  SEP: 9, SET: 9, OCT: 10, NOV: 11, DIC: 12, DEC: 12,
};

/** Normaliza fechas de etiqueta: 31/12/2027, 12/2027, 12-27, DIC 2027 → ISO (o null). */
export function normalizeDate(t: string): string | null {
  const s = t.trim().toUpperCase().replace(/\s+/g, ' ');
  let m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const mo = Number(m[2]);
    const d = Number(m[1]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  m = s.match(/^(\d{1,2})[/.\-](\d{2,4})$/);
  if (m) {
    const y = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
    const mo = Number(m[1]);
    if (mo >= 1 && mo <= 12) return `${y}-${String(mo).padStart(2, '0')}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}`;
  }
  m = s.match(/^([A-Z]{3})[/.\- ]?(\d{2,4})$/);
  if (m && MESES[m[1]]) {
    const y = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
    const mo = MESES[m[1]];
    return `${y}-${String(mo).padStart(2, '0')}-${String(new Date(y, mo, 0).getDate()).padStart(2, '0')}`;
  }
  return null;
}

const DATE_TOKEN = String.raw`(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}|\d{1,2}[/.\-]\d{2,4}|[A-Z]{3}[/.\- ]?\d{2,4})`;
const RE_LOTE = /(?:\bLOTE\b|\bLOT\b|\bLT\b|\bBATCH\b|\bL\s*[:#])\s*[:#.\-NO°º]*\s*([A-Z0-9][A-Z0-9\-/]{2,19})/i;
const RE_VENC = new RegExp(String.raw`(?:VENC\w*|VTO|V\.?\s?TO|EXP\w*|CAD\w*|F\.?\s?V\.?|USE BEFORE|BEST BEFORE)\s*[:.\-]?\s*` + DATE_TOKEN, 'i');
const RE_FAB = new RegExp(String.raw`(?:FAB\w*|F\.?\s?F\.?|MFG|MFD|ELAB\w*)\s*[:.\-]?\s*` + DATE_TOKEN, 'i');

export function parseText(text: string): Pick<ParsedLabel, 'lote' | 'vencimiento' | 'fabricacion'> {
  const t = text.replace(/[|]/g, 'I').replace(/\s+/g, ' ').toUpperCase();
  const lote = t.match(RE_LOTE)?.[1]?.replace(/[.\-/]+$/, '') ?? null;
  const v = t.match(RE_VENC)?.[1] ?? null;
  const f = t.match(RE_FAB)?.[1] ?? null;
  return {
    lote,
    vencimiento: v ? normalizeDate(v) ?? v : null,
    fabricacion: f ? normalizeDate(f) ?? f : null,
  };
}

export function interpret(codes: { text: string; format: string }[], ocrText: string): ParsedLabel {
  const r: ParsedLabel = { gtin: null, lote: null, vencimiento: null, fabricacion: null, serie: null, fuente: {} };
  for (const c of codes) {
    const g = parseGs1(c.text);
    if (!g) continue;
    r.gtin ??= g['01'] ?? g['02'] ?? null;
    if (g['10'] && !r.lote) {
      r.lote = g['10'];
      r.fuente.lote = 'gs1';
    }
    if (g['17'] && !r.vencimiento) {
      r.vencimiento = gs1Date(g['17']);
      r.fuente.vencimiento = 'gs1';
    }
    r.fabricacion ??= g['11'] ? gs1Date(g['11']) : null;
    r.serie ??= g['21'] ?? null;
  }
  if (!r.gtin) {
    const ean = codes.find((c) => /^(EAN_13|EAN_8|UPC_A|UPC_E)$/.test(c.format));
    if (ean) r.gtin = ean.text;
  }
  if (ocrText) {
    const t = parseText(ocrText);
    if (!r.lote && t.lote) {
      r.lote = t.lote;
      r.fuente.lote = 'texto';
    }
    if (!r.vencimiento && t.vencimiento) {
      r.vencimiento = t.vencimiento;
      r.fuente.vencimiento = 'texto';
    }
    r.fabricacion ??= t.fabricacion;
  }
  return r;
}
