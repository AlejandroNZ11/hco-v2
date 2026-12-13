-- =================================================================================
-- CONTEO CÍCLICO · Pasar la última carga AS400 (subida el 13/12/2026) al 12/12/2026
-- Ejecutar en Supabase → SQL Editor, en 3 pasos.
--
-- Qué se considera "la última carga": todas las filas que se subieron en ese mismo momento
-- (un archivo = una sola llamada = el mismo cargado_en). No hace falta saber su fecha_descarga.
--
-- Qué hace:
--   · Borra lo que ya había con fecha_descarga 12/12 (igual que si volvieras a subir el archivo
--     con fecha 12: la app reemplaza la fecha completa).
--   · Cambia la última carga a fecha_descarga 12/12 (cargado_en se queda con la hora real de carga).
-- No toca las fichas ni los conteos. Las personas que están contando no se ven afectadas;
-- solo cambia el stock AS400 que usan el Dashboard y la Conciliación.
-- =================================================================================

-- ---------------------------------------------------------------------------------
-- PASO 1 · Revisar (no cambia nada)
-- ---------------------------------------------------------------------------------
-- 1a. La última carga: debe salir UNA fila con tu archivo de hoy
select fecha_descarga, cargado_en at time zone 'America/Lima' as cargado_lima, cargado_por_nombre,
       count(distinct sku_code) as sku, count(*) as filas
from public.ciclico_as400
where cargado_en = (select max(cargado_en) from public.ciclico_as400)
group by 1, 2, 3;

-- 1b. Lo que hay hoy en el 12/12 y lo que se quitará
select count(distinct a.sku_code)                                          as sku_actuales_del_12,
       count(*)                                                            as filas_actuales_del_12,
       count(distinct a.sku_code) filter (where n.sku_code is null)        as sku_del_12_que_no_vienen_en_la_carga_nueva
from public.ciclico_as400 a
left join (select distinct upper(sku_code) as sku_code from public.ciclico_as400
           where cargado_en = (select max(cargado_en) from public.ciclico_as400)) n
       on n.sku_code = upper(a.sku_code)
where a.fecha_descarga = date '2026-12-12'
  and a.cargado_en <> (select max(cargado_en) from public.ciclico_as400);

-- ---------------------------------------------------------------------------------
-- PASO 2 · Mover (todo junto: si algo falla, no se cambia nada)
-- ---------------------------------------------------------------------------------
-- Seguro contra correrlo dos veces: si la última carga ya está en el 12/12, no hace nada.
-- (cargado_en NO se cambia: así la "última carga" sigue siendo la misma si se vuelve a correr)
begin;

-- Lo anterior del 12/12 se reemplaza por la carga nueva (solo si la carga nueva aún no está en el 12)
delete from public.ciclico_as400
 where fecha_descarga = date '2026-12-12'
   and cargado_en <> (select max(cargado_en) from public.ciclico_as400)
   and exists (select 1 from public.ciclico_as400
                where cargado_en = (select max(cargado_en) from public.ciclico_as400)
                  and fecha_descarga <> date '2026-12-12');

-- La carga nueva pasa al 12/12
update public.ciclico_as400
   set fecha_descarga = date '2026-12-12'
 where cargado_en = (select max(cargado_en) from public.ciclico_as400)
   and fecha_descarga <> date '2026-12-12';

commit;

-- ---------------------------------------------------------------------------------
-- PASO 3 · Comprobar: el 12/12 debe tener solo la carga nueva y el 13/12 quedar en 0
-- ---------------------------------------------------------------------------------
select fecha_descarga, cargado_en at time zone 'America/Lima' as cargado_lima,
       count(distinct sku_code) as sku, count(*) as filas
from public.ciclico_as400
where fecha_descarga between date '2026-12-11' and date '2026-12-13'
group by 1, 2 order by 1, 2;
