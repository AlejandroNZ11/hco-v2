-- =================================================================================
-- CONTEO CÍCLICO · Conciliación calculada en el servidor (rápida y con poco egress)
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
-- Requiere haber corrido antes: conteo_ciclico.sql, ciclico_conciliacion.sql,
-- actualizar_ciclico_2026_12.sql y ciclico_maestro_precio.sql.
--
-- Antes la pantalla de Conciliación descargaba TODAS las líneas del rango (pueden ser millones)
-- para mostrar 100. Ahora Postgres filtra, cuenta, suma y ordena aquí y devuelve solo:
--   · la página que se ve (100 filas),
--   · los recuadros de estado (cuántas conformes, faltantes, sobrantes, sin contar…),
--   · los totales de la tabla (sistema, conteo, diferencia, diferencia valorizada),
--   · (AS400) las cargas del rango y los días con fichas sin stock AS400.
--
--   ciclico_conciliacion_wms  (ini, fin, q, estado, desde, cuantas, resumen)
--   ciclico_conciliacion_as400(ini, fin, q, estado, desde, cuantas, resumen)
--
--   q       → texto a buscar (WMS: ficha, ubicación, código, descripción, lote · AS400: código o descripción)
--   estado  → 'ok' 'fal' 'sob' 'sin' (WMS) · 'ok' 'fal' 'sob' 'noc' 'nas' (AS400) · null = todos
--   desde   → fila desde la que empieza la página (0, 100, 200…)
--   cuantas → filas de la página (máx. 5000, para exportar por tramos)
--   resumen → false al solo cambiar de página: no recalcula recuadros ni totales (más rápido)
--   fichas  → false en las actualizaciones en vivo: no repite la lista de fichas del rango (menos egress)
-- Los días son de Lima (America/Lima), igual que en la app. Solo administradores.
-- =================================================================================

-- Orden "natural" de los nombres de ficha (FICHA 2 antes que FICHA 10), igual que la app
do $$
begin
  if not exists (select 1 from pg_collation where collname = 'hco_natural') then
    create collation public.hco_natural (provider = icu, locale = 'es-u-kn-true');
  end if;
end;
$$;

-- Por si aún no se corrió ciclico_maestro_precio.sql (la valorización usa el precio del maestro)
alter table public.ciclico_maestro add column if not exists precio_unit numeric;

-- Versión anterior (sin p_fichas), por si se corrió una prueba de este archivo
drop function if exists public.ciclico_conciliacion_wms(date, date, text, text, int, int, boolean);
drop function if exists public.ciclico_conciliacion_as400(date, date, text, text, int, int, boolean);

-- ---------------------------------------------------------------------------------
-- 1. Conciliación WMS: una fila por línea de ficha
-- ---------------------------------------------------------------------------------
create or replace function public.ciclico_conciliacion_wms(
  p_ini date, p_fin date, p_q text default null, p_estado text default null,
  p_desde int default 0, p_cuantas int default 100, p_resumen boolean default true, p_fichas boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  u        record;
  v_desde  timestamptz;
  v_hasta  timestamptz;
  v_q      text := nullif(lower(trim(coalesce(p_q, ''))), '');
  v_estado text := nullif(trim(coalesce(p_estado, '')), '');
  v_out    jsonb;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede ver la conciliación.'; end if;
  if p_ini is null or p_fin is null or p_fin < p_ini then raise exception 'Rango de fechas inválido.'; end if;
  v_desde := p_ini::timestamp at time zone 'America/Lima';
  v_hasta := (p_fin + 1)::timestamp at time zone 'America/Lima';

  -- fr: fichas del rango ordenadas una sola vez (son pocas) → las líneas se ordenan por números.
  -- be: solo las columnas que hacen falta para contar, sumar y ordenar (liviano aunque sean millones).
  -- El detalle (descripción, lote, etc.) se lee solo para las filas de la página.
  with fr as materialized (
    select f.load_code, (f.registry_date at time zone 'America/Lima')::date as dia,
           dense_rank() over (order by (f.registry_date at time zone 'America/Lima')::date, f.order_group collate public.hco_natural) as rk
    from public.ciclico_fichas f
    where f.registry_date >= v_desde and f.registry_date < v_hasta
  ),
  be as materialized (
    select li.id, fr.rk, fr.dia, li.sku_qty as sistema, x.conteo, x.dif,
           case when x.dif is null then 'sin' when x.dif = 0 then 'ok' when x.dif < 0 then 'fal' else 'sob' end as estado
    from fr
    join public.ciclico_lineas li on li.load_code = fr.load_code
    cross join lateral (
      select coalesce(li.check3_qty, li.check2_qty, li.check1_qty) as conteo,
             round(coalesce(li.check3_qty, li.check2_qty, li.check1_qty) - coalesce(li.sku_qty, 0), 3) as dif
    ) x
    where v_q is null or position(v_q in lower(concat_ws(' ', li.order_group, li.ubic_code, li.sku_code, li.sku_desc, li.sku_lote))) > 0
  ),
  pg as (
    select * from be
    where v_estado is null or estado = v_estado
    order by rk, id
    offset greatest(coalesce(p_desde, 0), 0)
    limit least(greatest(coalesce(p_cuantas, 100), 1), 5000)
  )
  select jsonb_build_object(
    'filas', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'uuid', li.uuid, 'id', li.id, 'load_code', li.load_code, 'order_group', li.order_group,
               'line_status', li.line_status, 'ubic_code', li.ubic_code, 'sku_code', li.sku_code, 'sku_desc', li.sku_desc,
               'sku_lote', li.sku_lote, 'sku_fech_vencimiento', li.sku_fech_vencimiento, 'sku_um', li.sku_um,
               'sku_fac', li.sku_fac, 'coment', coalesce(li.check_coment, ''), 'dia', pg.dia, 'sistema', pg.sistema,
               'conteo', pg.conteo,
               'conteoN', case when li.check3_qty is not null then 3 when li.check2_qty is not null then 2
                               when li.check1_qty is not null then 1 end,
               'dif', pg.dif, 'estado', pg.estado
             ) order by pg.rk, pg.id), '[]'::jsonb)
      from pg join public.ciclico_lineas li on li.id = pg.id),
    'resumen', case when p_resumen then (
      select jsonb_build_object(
        'total',    count(*),
        'contadas', count(conteo),
        'estados',  jsonb_build_object('ok', count(*) filter (where estado = 'ok'), 'fal', count(*) filter (where estado = 'fal'),
                                       'sob', count(*) filter (where estado = 'sob'), 'sin', count(*) filter (where estado = 'sin')),
        'contadasEstado', jsonb_build_object('ok', count(*) filter (where estado = 'ok'), 'fal', count(*) filter (where estado = 'fal'),
                                             'sob', count(*) filter (where estado = 'sob'), 'sin', 0),
        'filtradas', count(*) filter (where v_estado is null or estado = v_estado),
        'sistema',   coalesce(sum(sistema) filter (where v_estado is null or estado = v_estado), 0),
        'conteo',    coalesce(sum(conteo) filter (where v_estado is null or estado = v_estado), 0),
        'dif',       coalesce(sum(dif) filter (where v_estado is null or estado = v_estado), 0),
        -- fichas del rango: los cambios en vivo de otras fichas no recargan nada
        'fichas',    case when p_fichas then (select coalesce(jsonb_object_agg(load_code, dia), '{}'::jsonb) from fr) end
      )
      from be) end
  )
  into v_out;

  return v_out;
end;
$$;

revoke all on function public.ciclico_conciliacion_wms(date, date, text, text, int, int, boolean, boolean) from public, anon;
grant execute on function public.ciclico_conciliacion_wms(date, date, text, text, int, int, boolean, boolean) to authenticated;

-- ---------------------------------------------------------------------------------
-- 2. Conciliación AS400: una fila por fecha de descarga + SKU
--    (stock AS400 sumando bodegas contra lo contado en HCO en las fichas de ese día)
-- ---------------------------------------------------------------------------------
create or replace function public.ciclico_conciliacion_as400(
  p_ini date, p_fin date, p_q text default null, p_estado text default null,
  p_desde int default 0, p_cuantas int default 100, p_resumen boolean default true, p_fichas boolean default true
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  u        record;
  v_desde  timestamptz;
  v_hasta  timestamptz;
  v_q      text := nullif(lower(trim(coalesce(p_q, ''))), '');
  v_estado text := nullif(trim(coalesce(p_estado, '')), '');
  v_out    jsonb;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede ver la conciliación.'; end if;
  if p_ini is null or p_fin is null or p_fin < p_ini then raise exception 'Rango de fechas inválido.'; end if;
  v_desde := p_ini::timestamp at time zone 'America/Lima';
  v_hasta := (p_fin + 1)::timestamp at time zone 'America/Lima';

  with a as materialized (
    select s.fecha_descarga as dia, upper(s.sku_code) as sku,
           (array_agg(s.sku_desc order by s.id) filter (where coalesce(s.sku_desc, '') <> ''))[1] as descr,
           (array_agg(s.sku_um order by s.id) filter (where coalesce(s.sku_um, '') <> ''))[1]     as um,
           (array_agg(s.sku_fac order by s.id) filter (where s.sku_fac is not null))[1]           as fac,
           round(sum(coalesce(s.stock, 0)), 3) as stock,
           jsonb_agg(jsonb_build_array(s.bodega, s.stock) order by s.id) as bodegas,
           -- valor unitario: el primero que se pueda leer (valorizado por uno, o total ÷ stock)
           (array_agg(coalesce(s.valor_unit, case when s.valor_total is not null and coalesce(s.stock, 0) <> 0 then s.valor_total / s.stock end) order by s.id)
              filter (where coalesce(s.valor_unit, case when s.valor_total is not null and coalesce(s.stock, 0) <> 0 then s.valor_total / s.stock end) is not null))[1] as valor_unit,
           -- valor del inventario: valorizado total, o por uno × stock (null si ninguna fila lo trae)
           round(sum(coalesce(s.valor_total, s.valor_unit * coalesce(s.stock, 0))), 3) as valor_inv
    from public.ciclico_as400 s
    where s.fecha_descarga between p_ini and p_fin
    group by s.fecha_descarga, upper(s.sku_code)
  ),
  w as (
    select (f.registry_date at time zone 'America/Lima')::date as dia, upper(li.sku_code) as sku,
           -- solo se usan si el SKU no está en el AS400 (max: mucho más liviano que ordenar)
           max(nullif(li.sku_desc, '')) as descr,
           max(nullif(li.sku_um, ''))   as um,
           max(li.sku_fac)              as fac,
           round(sum(coalesce(li.check3_qty, li.check2_qty, li.check1_qty)), 3)                      as conteo,
           count(*)                                                                                 as lineas,
           count(*) filter (where coalesce(li.check3_qty, li.check2_qty, li.check1_qty) is null)    as sin_contar
    from public.ciclico_fichas f
    join public.ciclico_lineas li on li.load_code = f.load_code
    where f.registry_date >= v_desde and f.registry_date < v_hasta
      -- solo se concilian los días que tienen carga AS400
      and (f.registry_date at time zone 'America/Lima')::date in (select distinct dia from a)
    group by 1, 2
  ),
  j as (
    select coalesce(a.dia, w.dia) as dia, coalesce(a.sku, w.sku) as sku,
           coalesce(nullif(a.descr, ''), w.descr, '') as descr,
           coalesce(nullif(a.um, ''), w.um, '') as um,
           coalesce(a.fac, w.fac) as fac,
           coalesce(a.stock, 0) as stock, coalesce(a.bodegas, '[]'::jsonb) as bodegas,
           a.sku is not null as en_as400, a.valor_unit, a.valor_inv,
           w.conteo, coalesce(w.lineas, 0) as lineas, coalesce(w.sin_contar, 0) as sin_contar
    from a full join w on w.dia = a.dia and w.sku = a.sku
  ),
  pm as (
    -- precio del maestro solo cuando el AS400 no trae valorizado
    select j.*,
           (select mm.precio_unit from public.ciclico_maestro mm
             where j.valor_unit is null and upper(mm.sku_code) = j.sku and mm.precio_unit >= 0
             limit 1) as precio_maestro,
           case when j.conteo is null then null else round(j.conteo - j.stock, 3) end as dif
    from j
    where v_q is null or position(v_q in lower(j.sku || ' ' || coalesce(j.descr, ''))) > 0
  ),
  b as materialized (
    select pm.dia || '|' || pm.sku as clave, pm.dia, pm.sku as sku_code, pm.descr as sku_desc, pm.um as sku_um, pm.fac as sku_fac,
           pm.stock, pm.bodegas, pm.en_as400, pm.conteo, pm.lineas, pm.sin_contar, pm.dif,
           coalesce(pm.valor_unit, pm.precio_maestro) as valor_unit,
           case when pm.valor_inv is null and pm.en_as400 and pm.precio_maestro is not null
                then round(pm.stock * pm.precio_maestro, 3) else pm.valor_inv end as valor_inv,
           case when pm.valor_unit is not null then 'AS400' when pm.precio_maestro is not null then 'MAESTRO' end as fuente_precio,
           case when not pm.en_as400 then 'nas' when pm.dif is null then 'noc' when pm.dif = 0 then 'ok'
                when pm.dif < 0 then 'fal' else 'sob' end as estado,
           case when pm.dif is not null and coalesce(pm.valor_unit, pm.precio_maestro) is not null
                then round(pm.dif * coalesce(pm.valor_unit, pm.precio_maestro), 3) end as dif_valor
    from pm
  ),
  fl as materialized (select * from b where v_estado is null or estado = v_estado)
  select jsonb_build_object(
    'filas', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'clave', clave, 'dia', dia, 'sku_code', sku_code, 'sku_desc', sku_desc, 'sku_um', sku_um, 'sku_fac', sku_fac,
               'stock', stock, 'bodegas', bodegas, 'enAs400', en_as400, 'valorUnit', valor_unit, 'valorInv', valor_inv,
               'fuentePrecio', fuente_precio, 'conteo', conteo, 'lineas', lineas, 'sinContar', sin_contar,
               'dif', dif, 'estado', estado, 'difValor', dif_valor
             ) order by dia, sku_code), '[]'::jsonb)
      from (
        select * from fl
        order by dia, sku_code
        offset greatest(coalesce(p_desde, 0), 0)
        limit least(greatest(coalesce(p_cuantas, 100), 1), 5000)
      ) pg),
    'resumen', case when p_resumen then jsonb_build_object(
      'total',          (select count(*) from b),
      'contadas',       (select count(*) from b where conteo is not null),
      'estados',        (select coalesce(jsonb_object_agg(estado, n), '{}'::jsonb) from (select estado, count(*) n from b group by estado) e),
      'contadasEstado', (select coalesce(jsonb_object_agg(estado, n), '{}'::jsonb) from (select estado, count(*) n from b where conteo is not null group by estado) e),
      'filtradas',      (select count(*) from fl),
      'sistema',        (select coalesce(sum(stock), 0) from fl),
      'conteo',         (select coalesce(sum(conteo), 0) from fl),
      'dif',            (select coalesce(sum(dif), 0) from fl),
      'difValor',       (select sum(dif_valor) from fl),
      -- cargas AS400 del rango y días con fichas sin stock AS400 (no dependen del buscador)
      'cargas', (select coalesce(jsonb_agg(c order by c->>'fecha'), '[]'::jsonb) from (
                   select jsonb_build_object(
                            'fecha', s.fecha_descarga, 'filas', count(*), 'skus', count(distinct s.sku_code),
                            'por', (array_agg(s.cargado_por_nombre order by s.sku_code, s.id))[1],
                            'en',  (array_agg(s.cargado_en order by s.sku_code, s.id))[1]) c
                   from public.ciclico_as400 s
                   where s.fecha_descarga between p_ini and p_fin
                   group by s.fecha_descarga) x),
      'diasSinAs400', (select coalesce(jsonb_agg(d order by d), '[]'::jsonb) from (
                   select distinct (f.registry_date at time zone 'America/Lima')::date d
                   from public.ciclico_fichas f
                   where f.registry_date >= v_desde and f.registry_date < v_hasta
                     and not exists (select 1 from public.ciclico_as400 s
                                     where s.fecha_descarga = (f.registry_date at time zone 'America/Lima')::date)) y),
      -- fichas del rango (código → día): los cambios en vivo de otras fichas no recargan nada
      'fichas', case when p_fichas then (select coalesce(jsonb_object_agg(f.load_code, (f.registry_date at time zone 'America/Lima')::date), '{}'::jsonb)
                 from public.ciclico_fichas f
                 where f.registry_date >= v_desde and f.registry_date < v_hasta) end
    ) end
  )
  into v_out;

  return v_out;
end;
$$;

revoke all on function public.ciclico_conciliacion_as400(date, date, text, text, int, int, boolean, boolean) from public, anon;
grant execute on function public.ciclico_conciliacion_as400(date, date, text, text, int, int, boolean, boolean) to authenticated;

-- Cruce con el maestro por SKU en mayúsculas (SKU sin valorizado AS400 y los "No en AS400")
create index if not exists idx_ciclico_maestro_sku_upper on public.ciclico_maestro (upper(sku_code)) where precio_unit is not null;

-- Las líneas se buscan por ficha (ya existe idx_ciclico_lineas_ficha) y las fichas por fecha
-- (idx_ciclico_fichas_fecha): no hace falta ningún índice más.
