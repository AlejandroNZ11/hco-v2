-- =================================================================================
-- CONTEO CÍCLICO · Dashboard valorizado calculado en el servidor
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
--
-- ciclico_dashboard_resumen(ini, fin, q): en lugar de mandar al navegador cada línea de las
-- fichas (pueden ser cientos de miles), agrupa aquí y devuelve solo el resumen:
--   wms   → 1 fila por día + SKU de las fichas registradas en el rango (sistema WMS, contado HCO,
--           líneas, líneas sin contar, si viene en el WMS y si tiene líneas N).
--   as400 → 1 fila por fecha de descarga + SKU (stock sumando bodegas, valor unitario y valor inventario).
--   eru   → totales de ubicaciones (día + ubicación): contadas, conformes y en conteo.
--           `q` filtra las líneas por código o descripción del SKU (mismo filtro del buscador).
-- Los días son de Lima (America/Lima), igual que en la app.
-- Solo administradores (ADMIN / SUPERVISOR / SUPERADMIN).
-- =================================================================================

create or replace function public.ciclico_dashboard_resumen(p_ini date, p_fin date, p_q text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  u       record;
  v_desde timestamptz;
  v_hasta timestamptz;
  v_q     text := nullif(lower(trim(coalesce(p_q, ''))), '');
  v_wms   jsonb;
  v_eru   jsonb;
  v_as400 jsonb;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede ver el dashboard valorizado.'; end if;
  if p_ini is null or p_fin is null or p_fin < p_ini then raise exception 'Rango de fechas inválido.'; end if;
  v_desde := p_ini::timestamp at time zone 'America/Lima';
  v_hasta := (p_fin + 1)::timestamp at time zone 'America/Lima';

  with l as materialized (
    select (f.registry_date at time zone 'America/Lima')::date          as dia,
           upper(li.sku_code)                                            as sku,
           li.sku_code                                                   as sku_orig,
           li.sku_desc, li.sku_um, li.sku_fac, li.id, li.line_status, li.ubic_code,
           coalesce(li.sku_qty, 0)                                       as sistema,
           coalesce(li.check3_qty, li.check2_qty, li.check1_qty)        as conteo
    from public.ciclico_fichas f
    join public.ciclico_lineas li on li.load_code = f.load_code
    where f.registry_date >= v_desde and f.registry_date < v_hasta
  ),
  w as (
    select dia, sku,
           (array_agg(sku_desc order by id) filter (where coalesce(sku_desc, '') <> ''))[1] as descr,
           (array_agg(sku_um order by id) filter (where coalesce(sku_um, '') <> ''))[1]     as um,
           (array_agg(sku_fac order by id) filter (where sku_fac is not null))[1]           as fac,
           sum(sistema)                                as sistema,
           sum(conteo)                                 as conteo,      -- null si no hay nada contado
           count(*)                                    as lineas,
           count(*) filter (where conteo is null)      as sin_contar,
           bool_or(line_status <> 'N')                 as en_wms,
           bool_or(line_status = 'N')                  as con_n
    from l
    group by dia, sku
  ),
  ub as (
    select dia, ubic_code,
           count(*) filter (where conteo is null)                                        as sin_contar,
           count(*) filter (where conteo is not null and round(conteo - sistema, 3) <> 0) as con_dif
    from l
    where v_q is null or position(v_q in lower(sku_orig || ' ' || coalesce(sku_desc, ''))) > 0
    group by dia, ubic_code
  )
  select
    (select coalesce(jsonb_agg(jsonb_build_object(
              'd', dia, 's', sku, 'ds', descr, 'um', um, 'f', fac, 'si', sistema, 'c', conteo,
              'l', lineas, 'sc', sin_contar, 'w', en_wms, 'n', con_n) order by dia, sku), '[]'::jsonb)
       from w),
    (select jsonb_build_object(
              'total',     count(*),
              'en_conteo', count(*) filter (where sin_contar > 0),
              'contadas',  count(*) filter (where sin_contar = 0),
              'conformes', count(*) filter (where sin_contar = 0 and con_dif = 0))
       from ub)
  into v_wms, v_eru;

  select coalesce(jsonb_agg(jsonb_build_object(
           'd', fecha, 's', sku, 'ds', descr, 'um', um, 'f', fac, 'st', stock, 'vu', valor_unit, 'vi', valor_inv
         ) order by fecha, sku), '[]'::jsonb)
    into v_as400
  from (
    select a.fecha_descarga as fecha, upper(a.sku_code) as sku,
           (array_agg(a.sku_desc order by a.id) filter (where coalesce(a.sku_desc, '') <> ''))[1] as descr,
           (array_agg(a.sku_um order by a.id) filter (where coalesce(a.sku_um, '') <> ''))[1]     as um,
           (array_agg(a.sku_fac order by a.id) filter (where a.sku_fac is not null))[1]           as fac,
           sum(coalesce(a.stock, 0)) as stock,
           -- valor unitario: el primero que se pueda leer (valorizado por uno, o total ÷ stock)
           (array_agg(coalesce(a.valor_unit, case when a.valor_total is not null and coalesce(a.stock, 0) <> 0 then a.valor_total / a.stock end) order by a.id)
              filter (where coalesce(a.valor_unit, case when a.valor_total is not null and coalesce(a.stock, 0) <> 0 then a.valor_total / a.stock end) is not null))[1] as valor_unit,
           -- valor del inventario: valorizado total, o por uno × stock (null si ninguna fila lo trae)
           sum(coalesce(a.valor_total, a.valor_unit * coalesce(a.stock, 0))) as valor_inv
    from public.ciclico_as400 a
    where a.fecha_descarga between p_ini and p_fin
    group by a.fecha_descarga, upper(a.sku_code)
  ) x;

  return jsonb_build_object('wms', v_wms, 'as400', v_as400, 'eru', v_eru);
end;
$$;

revoke all on function public.ciclico_dashboard_resumen(date, date, text) from public, anon;
grant execute on function public.ciclico_dashboard_resumen(date, date, text) to authenticated;
