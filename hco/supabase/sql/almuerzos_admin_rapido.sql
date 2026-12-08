-- Panel Admin más rápido: almuerzo_dashboard() ya trae la lista "No enviaron".
-- Correr en Supabase → SQL Editor (se puede correr varias veces). Ya incluido en almuerzos.sql.

create or replace function public.almuerzo_dashboard()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_config jsonb;
  v_fecha  date;
  v_total  int;
  v_res    jsonb;
  v_lista  jsonb;
begin
  if not public.almuerzo_es_gestor() then
    raise exception 'No tienes permisos para el panel de almuerzos.' using errcode = '42501';
  end if;

  v_config := public.almuerzo_config_json();
  v_fecha  := nullif(v_config->>'fechaActiva', '')::date;

  select count(*) into v_total from public.empleados e where public.almuerzo_es_comensal(e.estado, e.rol);

  select jsonb_build_object(
           'totalEnviados', count(*),
           'fondo1',    count(*) filter (where p.plato = 'FONDO_1'),
           'fondo2',    count(*) filter (where p.plato = 'FONDO_2'),
           'dieta',     count(*) filter (where p.plato = 'DIETA'),
           'adicional', count(*) filter (where p.plato = 'ADICIONAL'),
           'pendientes', (
             select count(*) from public.empleados e
             where public.almuerzo_es_comensal(e.estado, e.rol)
               and not exists (select 1 from public.almuerzo_pedidos x where x.empleado_id = e.id and x.fecha = v_fecha)
           )
         ),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'empleadoId', e.id, 'nombre', e.nombre, 'dni', e.dni, 'foto', e.foto_url,
           'plato', p.plato, 'esAdicional', p.es_adicional,
           'fecha', to_char(p.actualizado_en at time zone 'America/Lima', 'DD/MM/YYYY HH24:MI:SS')
         ) order by p.actualizado_en) filter (where p.id is not null), '[]'::jsonb)
    into v_res, v_lista
  from public.almuerzo_pedidos p
  join public.empleados e on e.id = p.empleado_id
  where p.fecha = v_fecha;

  return jsonb_build_object(
    'config', v_config,
    'totalUsuarios', v_total,
    'resumen', v_res,
    'pedidos', v_lista,
    -- Lista "No enviaron" ya incluida: el modal se abre al instante, sin otra consulta
    'pendientesLista', coalesce((select jsonb_agg(to_jsonb(x) order by x.nombre) from public.almuerzo_pendientes() x), '[]'::jsonb)
  );
end;
$$;
