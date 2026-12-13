-- =================================================================================
-- CONTEO CÍCLICO · Pasar las fichas cargadas el 11/12/2026 al 12/12/2026 (hora Lima)
-- Ejecutar UNA sola vez, en Supabase → SQL Editor, en 3 pasos.
--
-- Mueve la fecha de registro (registry_date) de las fichas cargadas el 11/12/2026 (día de Lima)
-- 1 día adelante: misma hora, pero del 12/12/2026. Así la conciliación y el dashboard las toman
-- como cargadas el 12. Igual para sus líneas con fecha del 11 (las originales y las N agregadas ese día).
-- No toca cantidades, conteos, estados, quién contó ni el código de la ficha (CC-2026121...).
-- NO cambia el tipo de la columna: sigue siendo timestamptz (ver nota al final).
-- =================================================================================

set timezone to 'America/Lima';   -- solo para que el SQL Editor muestre las horas en hora Lima

-- ---------------------------------------------------------------------------------
-- PASO 1 · Revisar qué se va a mover (no cambia nada)
-- ---------------------------------------------------------------------------------
select (registry_date at time zone 'America/Lima')::date as dia_lima,
       count(*) as fichas
from public.ciclico_fichas
where registry_date >= '2026-12-11 00:00 America/Lima' and registry_date < '2026-12-13 00:00 America/Lima'
group by 1 order by 1;

select load_code, order_group,
       registry_date                       as ahora_hora_lima,
       registry_date + interval '1 day'    as quedara_hora_lima
from public.ciclico_fichas
where registry_date >= '2026-12-11 00:00 America/Lima' and registry_date < '2026-12-12 00:00 America/Lima'
order by registry_date;

-- ---------------------------------------------------------------------------------
-- PASO 2 · Mover (todo junto: si algo falla, no se cambia nada)
-- ---------------------------------------------------------------------------------
begin;

with fichas as (
  update public.ciclico_fichas
     set registry_date = registry_date + interval '1 day'
   where registry_date >= '2026-12-11 00:00 America/Lima' and registry_date < '2026-12-12 00:00 America/Lima'
  returning load_code
)
update public.ciclico_lineas l
   set registry_date = l.registry_date + interval '1 day'
  from fichas f
 where l.load_code = f.load_code
   and l.registry_date >= '2026-12-11 00:00 America/Lima' and l.registry_date < '2026-12-12 00:00 America/Lima';

commit;

-- ---------------------------------------------------------------------------------
-- PASO 3 · Comprobar: ya no debe quedar ninguna ficha del 11
-- ---------------------------------------------------------------------------------
select (registry_date at time zone 'America/Lima')::date as dia_lima,
       count(*) as fichas
from public.ciclico_fichas
where registry_date >= '2026-12-11 00:00 America/Lima' and registry_date < '2026-12-13 00:00 America/Lima'
group by 1 order by 1;

-- ---------------------------------------------------------------------------------
-- Nota: por qué NO se cambia timestamptz por timestamp
--   timestamptz guarda el momento exacto. Supabase lo MUESTRA en UTC (+00): una ficha cargada a
--   las 08:08 en Lima se ve como 13:08+00, pero es la misma hora. La app ya lo muestra en hora Lima.
--   Para verlo en hora Lima en el SQL Editor: set timezone to 'America/Lima';
--   o en una consulta: registry_date at time zone 'America/Lima'.
--   Si se cambiara a timestamp, la app y las funciones (rangos de fechas, dashboard, conciliación)
--   empezarían a correrse 5 horas y algunas fichas caerían en el día equivocado.
-- ---------------------------------------------------------------------------------
