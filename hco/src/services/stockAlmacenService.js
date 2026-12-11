import { supabase } from '../config/supabaseClient';
import { localDb } from './localDb';

// Stock del almacén (tabla stock_almacen). Ver supabase/sql/stock_almacen.sql.
//
// Para no gastar egress ni hacer esperar:
//   1. Se muestra al instante la copia guardada en el equipo (memoria → IndexedDB).
//   2. Se pregunta al servidor SOLO cuál es la última carga (1 fila, unos pocos bytes).
//   3. Si es la misma que ya tenemos, no se descarga nada. Si hay una carga nueva, se baja una vez.
//   4. En tiempo real, al subir un CSV nuevo (evento en stock_almacen_cargas) los demás equipos se actualizan solos.
const TABLA = 'stock_almacen';
const COLUMNAS = 'id, sku, descripcion, batch, location, location_csv, qty_on_hand, expiry_date, last_move_date, received_date, um, sku_fac, precio_unit, negocio, negocio_desc, commodity, en_maestro, carga_id';
const PAGINA = 1000;
const EN_PARALELO = 4;

let memoria = null; // { cargaId, filas } — reabrir el panel en la misma sesión es instantáneo

const errorSql = (e) =>
  /does not exist|schema cache|could not find|relation/i.test(e?.message || '')
    ? new Error('Falta correr supabase/sql/stock_almacen.sql en Supabase (SQL Editor).')
    : e;

/** Copia local (sin internet ni egress). Devuelve { cargaId, filas } o null. */
export async function stockLocal() {
  if (memoria) return memoria;
  try {
    const meta = await localDb.stock_meta.get('carga');
    if (!meta) return null;
    const filas = await localDb.stock_almacen.toArray();
    memoria = { cargaId: meta.id, filas };
    return memoria;
  } catch {
    return null;
  }
}

const guardarLocal = async (cargaId, filas) => {
  memoria = { cargaId, filas };
  try {
    await localDb.transaction('rw', localDb.stock_almacen, localDb.stock_meta, async () => {
      await localDb.stock_almacen.clear();
      await localDb.stock_almacen.bulkPut(filas);
      await localDb.stock_meta.put({ k: 'carga', id: cargaId });
    });
  } catch { /* sin espacio: se queda solo en memoria */ }
};

/** Todo el stock desde el servidor (páginas de 1000, 4 a la vez). */
async function descargarStock() {
  const { count, error: eC } = await supabase.from(TABLA).select('id', { count: 'exact', head: true });
  if (eC) throw errorSql(eC);
  const total = count || 0;
  const desdes = Array.from({ length: Math.ceil(total / PAGINA) }, (_, i) => i * PAGINA);
  const partes = new Array(desdes.length);
  for (let k = 0; k < desdes.length; k += EN_PARALELO) {
    await Promise.all(desdes.slice(k, k + EN_PARALELO).map(async (desde, j) => {
      const { data, error } = await supabase.from(TABLA).select(COLUMNAS).order('id').range(desde, desde + PAGINA - 1);
      if (error) throw errorSql(error);
      partes[k + j] = data || [];
    }));
  }
  return partes.flat();
}

/** Última carga (archivo, quién, cuándo). Es la "versión" del stock. */
export async function ultimaCargaStock() {
  const { data, error } = await supabase
    .from('stock_almacen_cargas')
    .select('id, archivo, filas_csv, filas, skus, sin_maestro, unidades, usuario_nombre, cargado_en')
    .not('filas', 'is', null) // solo cargas terminadas
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw errorSql(error);
  return data;
}

/**
 * Stock al día: usa la copia local si la versión coincide; si no, descarga una vez.
 * Devuelve { filas, carga, descargado } (descargado = true si se bajó del servidor).
 */
export async function stockAlDia() {
  const [local, carga] = await Promise.all([stockLocal(), ultimaCargaStock()]);
  if (!carga) return { filas: [], carga: null, descargado: false };
  if (local && local.cargaId === carga.id) return { filas: local.filas, carga, descargado: false };
  let filas = await descargarStock();
  // si alguien subió otro CSV mientras se descargaba, las páginas quedarían mezcladas: se baja otra vez
  if (filas.some((x) => x.carga_id !== carga.id)) return stockAlDia();
  await guardarLocal(carga.id, filas);
  return { filas, carga, descargado: true };
}

/** Reemplaza todo el stock (todo o nada, en el servidor). Devuelve el resumen. */
export async function cargarStock(filas, archivo, filasCsv) {
  // la sesión puede haber vencido: se renueva antes de una carga grande
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) {
    const { error: eR } = await supabase.auth.refreshSession();
    if (eR) throw new Error('Tu sesión venció. Vuelve a iniciar sesión para cargar el stock.');
  }
  const { data, error } = await supabase.rpc('stock_almacen_cargar', { p_filas: filas, p_archivo: archivo, p_filas_csv: filasCsv });
  if (error) throw errorSql(error);
  return data;
}
