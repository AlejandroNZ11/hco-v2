-- =====================================================================
-- Tarjetas de Anomalías: pasos DESPUÉS de importar el histórico (CSV)
-- Correr una sola vez en el SQL Editor, luego de importar
-- tarjetas_anomalias_import.csv en la tabla tarjetas_anomalias.
-- =====================================================================

-- 1) Celdas vacías importadas como texto '' → null
update public.tarjetas_anomalias set
  nivel_riesgo            = nullif(nivel_riesgo, ''),
  estado_seguridad        = nullif(estado_seguridad, ''),
  validado_por            = nullif(validado_por, ''),
  responsable_cierre      = nullif(responsable_cierre, ''),
  comentario_segunda_fecha_planificada            = nullif(comentario_segunda_fecha_planificada, ''),
  comentario_tercera_fecha_planificada_elevacion  = nullif(comentario_tercera_fecha_planificada_elevacion, ''),
  foto_cierre             = nullif(foto_cierre, ''),
  cerrado_por             = nullif(cerrado_por, ''),
  comentario_cancelacion  = nullif(comentario_cancelacion, '');

-- 2) Descripción del reason desde la tabla reason_code
--    (en el Excel la de ENFILADO NO ESTANDAR está cortada)
update public.tarjetas_anomalias t
set descripcion_reason = r.descripcion
from public.reason_code r
where r.reason_code = t.reason_code
  and coalesce(r.descripcion, '') <> ''
  and t.descripcion_reason is distinct from r.descripcion;

-- 3) El correlativo sigue después del último A-n importado
select setval(
  'public.tarjetas_anomalias_correlativo_seq',
  greatest(
    (select coalesce(max(nullif(regexp_replace(id_anomalia, '\D', '', 'g'), '')::bigint), 0)
       from public.tarjetas_anomalias),
    1
  )
);

-- 4) Recalcular ATRASADO con la fecha de hoy
select public.actualizar_anomalias_atrasadas();

-- =====================================================================
-- Revisiones (solo consultan, no cambian nada)
-- =====================================================================

-- Ubicaciones cuyo id no coincide con el nombre en ubicaciones_almacen
select t.id_anomalia, t.id_ubicacion, t.ubicacion as en_tarjeta, u.ubicacion as en_catalogo
from public.tarjetas_anomalias t
left join public.ubicaciones_almacen u on u.id_ubicacion = t.id_ubicacion
where u.id_ubicacion is null or u.ubicacion <> t.ubicacion
order by t.id_anomalia;

-- Personas cuyo id no existe en empleados
select 'registro' as campo, id_anomalia, usuario_registro_id::text as id, usuario_registro as nombre
from public.tarjetas_anomalias t where usuario_registro_id is not null
  and not exists (select 1 from public.empleados e where e.id = t.usuario_registro_id)
union all
select 'asignado', id_anomalia, usuario_asignado_id::text, usuario_asignado
from public.tarjetas_anomalias t where usuario_asignado_id is not null
  and not exists (select 1 from public.empleados e where e.id = t.usuario_asignado_id)
union all
select 'responsable_cierre', id_anomalia, responsable_cierre_id::text, responsable_cierre
from public.tarjetas_anomalias t where responsable_cierre_id is not null
  and not exists (select 1 from public.empleados e where e.id = t.responsable_cierre_id);

-- Totales por estado
select estado, count(*) from public.tarjetas_anomalias group by estado order by 2 desc;
