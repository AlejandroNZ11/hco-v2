-- =========================================================================================
-- ALMUERZOS: "Adicionar almuerzo" también para SUPERVISORES del área de RR.HH.
-- =========================================================================================
-- El SUPERADMIN lo mantiene. "Almuerzo con fecha y hora" sigue siendo solo de SUPERADMIN.
-- Correr en Supabase → SQL Editor. Se puede correr varias veces. Ya incluido en almuerzos.sql.
-- =========================================================================================

-- ¿Puede usar "Adicionar almuerzo" (ADICIONAL)? SUPERADMIN, o SUPERVISOR del área de RR.HH.
-- Reconoce el área como "RR.HH.", "RRHH", "RR. HH." o "Recursos Humanos".
create or replace function public.almuerzo_puede_adicionar()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select public.almuerzo_es_superadmin() or exists (
    select 1
    from public.empleados e
    join public.areas a on a.id = e.area_id
    where e.id = auth.uid()
      and public.almuerzo_rol_actual() = 'SUPERVISOR'
      and upper(regexp_replace(a.nombre::text, '[^[:alpha:]]', '', 'g')) ~ '(RRHH|RECURSOSHUMANOS)'
  )
$$;

create or replace function public.almuerzo_registrar_adicional(p_empleados uuid[])
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_fecha     date;
  v_insertados int;
  v_omitidos  text[];
begin
  if not public.almuerzo_puede_adicionar() then
    raise exception 'No tienes permisos para registrar adicionales.' using errcode = '42501';
  end if;

  if coalesce(array_length(p_empleados, 1), 0) = 0 then
    raise exception 'Debe seleccionar al menos una persona.' using errcode = '22023';
  end if;

  if array_length(p_empleados, 1) > 100 then
    raise exception 'Máximo 100 personas por registro.' using errcode = '22023';
  end if;

  select fecha_activa into v_fecha from public.almuerzo_config where id = 1;
  if v_fecha is null then
    raise exception 'No hay un día activo. Configura el día antes de registrar adicionales.' using errcode = 'P0001';
  end if;

  select coalesce(array_agg(e.nombre order by e.nombre), '{}') into v_omitidos
  from public.almuerzo_pedidos p join public.empleados e on e.id = p.empleado_id
  where p.fecha = v_fecha and p.empleado_id = any (p_empleados);

  insert into public.almuerzo_pedidos (empleado_id, fecha, plato, es_adicional, registrado_por)
  select distinct x, v_fecha, 'ADICIONAL', true, auth.uid()
  from unnest(p_empleados) as x
  where exists (select 1 from public.empleados e where e.id = x)
  on conflict (empleado_id, fecha) do nothing;

  get diagnostics v_insertados = row_count;

  return jsonb_build_object(
    'insertados', v_insertados,
    'omitidos', to_jsonb(v_omitidos),
    'message', format('Se registraron %s almuerzos adicionales.', v_insertados)
      || case when array_length(v_omitidos, 1) > 0
              then format(' Omitidos (ya tenían pedido): %s.', array_to_string(v_omitidos, ', '))
              else '' end
  );
end;
$$;

create or replace function public.almuerzo_personas()
returns table (empleado_id uuid, nombre text, dni text, usuario text, foto_url text)
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.almuerzo_puede_adicionar() then
    raise exception 'No tienes permisos.' using errcode = '42501';
  end if;
  return query
  select e.id, e.nombre, e.dni, e.usuario, e.foto_url
  from public.empleados e
  where upper(trim(coalesce(e.estado, ''))) = 'ACTIVO'
  order by e.nombre;
end;
$$;

revoke all on function public.almuerzo_puede_adicionar() from public, anon;
grant execute on function public.almuerzo_puede_adicionar() to authenticated;

-- Que la API de Supabase reconozca la función nueva de inmediato
notify pgrst, 'reload schema';

-- Comprobación: supervisores que quedan con acceso
select e.nombre, e.rol, a.nombre as area
from public.empleados e join public.areas a on a.id = e.area_id
where upper(trim(coalesce(e.rol, ''))) = 'SUPERVISOR'
  and upper(trim(coalesce(e.estado, ''))) = 'ACTIVO'
  and upper(regexp_replace(a.nombre::text, '[^[:alpha:]]', '', 'g')) ~ '(RRHH|RECURSOSHUMANOS)'
order by e.nombre;
