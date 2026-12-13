-- =================================================================================
-- CONTEO CÍCLICO · Pasar el stock AS400 con fecha de descarga 11/12/2026 al 12/12/2026
-- Ejecutar UNA sola vez, en Supabase → SQL Editor, en 3 pasos.
--
-- Va junto con ciclico_mover_fichas_11_a_12.sql: las fichas del 11 ya son del 12, y el stock AS400
-- del 11 se quedó sin fichas (por eso el dashboard del 11 lo muestra todo como "SKU no contados WMS").
--
-- Regla por SKU (para no sumar dos descargas del mismo código):
--   · SKU que está solo en la descarga del 11 → sus filas (todas sus bodegas) pasan al 12.
--   · SKU que ya está en la descarga del 12  → vale la del 12 (la más reciente); las filas del 11 se quitan.
-- No toca las fichas ni los conteos.
-- =================================================================================

-- ---------------------------------------------------------------------------------
-- PASO 1 · Revisar (no cambia nada)
-- ---------------------------------------------------------------------------------
select count(distinct a.sku_code)                                                      as sku_del_11,
       count(distinct a.sku_code) filter (where b.sku_code is null)                    as pasan_al_12,
       count(distinct a.sku_code) filter (where b.sku_code is not null)                as ya_estan_en_el_12,
       count(*)                                                                         as filas_del_11
from public.ciclico_as400 a
left join (select distinct upper(sku_code) as sku_code from public.ciclico_as400 where fecha_descarga = date '2026-12-12') b
       on b.sku_code = upper(a.sku_code)
where a.fecha_descarga = date '2026-12-11';

-- Detalle por SKU: qué pasa con cada uno
select a.sku_code, max(a.sku_desc) as descripcion, sum(a.stock) as stock_del_11,
       string_agg(a.bodega, ' · ' order by a.bodega) as bodegas,
       case when b.sku_code is null then 'PASA AL 12' else 'YA ESTÁ EN EL 12 (se quita el del 11)' end as accion
from public.ciclico_as400 a
left join (select distinct upper(sku_code) as sku_code from public.ciclico_as400 where fecha_descarga = date '2026-12-12') b
       on b.sku_code = upper(a.sku_code)
where a.fecha_descarga = date '2026-12-11'
group by a.sku_code, b.sku_code
order by accion, a.sku_code;

-- ---------------------------------------------------------------------------------
-- PASO 2 · Mover (todo junto: si algo falla, no se cambia nada)
-- ---------------------------------------------------------------------------------
begin;

-- SKU que ya vienen en la descarga del 12: se queda la del 12
delete from public.ciclico_as400 a
 where a.fecha_descarga = date '2026-12-11'
   and exists (select 1 from public.ciclico_as400 b
                where b.fecha_descarga = date '2026-12-12' and upper(b.sku_code) = upper(a.sku_code));

-- El resto pasa al 12
update public.ciclico_as400
   set fecha_descarga = date '2026-12-12'
 where fecha_descarga = date '2026-12-11';

commit;

-- ---------------------------------------------------------------------------------
-- PASO 3 · Comprobar: el 11 debe quedar en 0
-- ---------------------------------------------------------------------------------
select fecha_descarga, count(distinct sku_code) as sku, count(*) as filas
from public.ciclico_as400
where fecha_descarga between date '2026-12-11' and date '2026-12-12'
group by 1 order by 1;
