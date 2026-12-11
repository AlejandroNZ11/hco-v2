import { supabase } from '../config/supabaseClient';

// Stock del almacén (tabla stock_almacen). Ver supabase/sql/stock_almacen.sql.
const TABLA = 'stock_almacen';
const COLUMNAS = 'id, sku, descripcion, batch, location, location_csv, qty_on_hand, expiry_date, last_move_date, received_date, um, sku_fac, precio_unit, negocio, negocio_desc, commodity, en_maestro';

const errorSql = (e) =>
  /does not exist|schema cache|could not find|relation/i.test(e?.message || '')
    ? new Error('Falta correr supabase/sql/stock_almacen.sql en Supabase (SQL Editor).')
    : e;

/** Todo el stock (en páginas de 1000). */
export async function listarStock() {
  const filas = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabase.from(TABLA).select(COLUMNAS).order('id').range(desde, desde + 999);
    if (error) throw errorSql(error);
    filas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return filas;
}

/** Última carga (archivo, quién, cuándo). */
export async function ultimaCargaStock() {
  const { data, error } = await supabase
    .from('stock_almacen_cargas')
    .select('id, archivo, filas_csv, filas, skus, sin_maestro, unidades, usuario_nombre, cargado_en')
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw errorSql(error);
  return data;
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
