-- =========================================================================================
-- ALMUERZOS: botón "Almuerzo con fecha y hora" (solo SUPERADMIN)
-- =========================================================================================
-- Registra el pedido de quien no envió, para el día activo del panel, con el plato elegido y la
-- fecha/hora que indique el SUPERADMIN (hoy, ayer… hasta 7 días atrás; nunca en el futuro).
-- Funciona aunque el sistema esté Inactivo. Quien ya tiene pedido ese día se omite.
-- `registrado_por` guarda qué SUPERADMIN lo hizo.
-- Correr en Supabase → SQL Editor. Se puede correr varias veces. Ya incluido en almuerzos.sql.
-- =========================================================================================

create or replace function public.almuerzo_registrar_manual(
  p_empleados uuid[],
  p_plato     text,
  p_fecha     date,       -- día activo que el SUPERADMIN está viendo
  p_registro  timestamp   -- fecha y hora de registro (hora Lima)
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_plato      text := upper(trim(coalesce(p_plato, '')));
  v_ahora      timestamp := public.almuerzo_ahora();
  v_fecha      date;
  v_insertados int;
  v_omitidos   text[];
begin
  if not public.almuerzo_es_superadmin() then
    raise exception 'Solo SUPERADMIN puede adicionar almuerzos.' using errcode = '42501';
  end if;

  if coalesce(array_length(p_empleados, 1), 0) = 0 then
    raise exception 'Debe seleccionar al menos una persona.' using errcode = '22023';
  end if;

  if array_length(p_empleados, 1) > 100 then
    raise exception 'Máximo 100 personas por registro.' using errcode = '22023';
  end if;

  if v_plato not in ('FONDO_1', 'FONDO_2', 'DIETA') then
    raise exception 'Debe seleccionar un plato válido.' using errcode = '22023';
  end if;

  if p_registro is null then
    raise exception 'Debe indicar la fecha y hora.' using errcode = '22023';
  end if;

  if p_registro > v_ahora then
    raise exception 'La fecha y hora no pueden ser futuras.' using errcode = '22023';
  end if;

  if p_registro::date < v_ahora::date - 7 then
    raise exception 'La fecha no puede tener más de 7 días de antigüedad.' using errcode = '22023';
  end if;

  select fecha_activa into v_fecha from public.almuerzo_config where id = 1 for share;
  if v_fecha is null then
    raise exception 'No hay un día activo. Configura el día antes de adicionar almuerzos.' using errcode = 'P0001';
  end if;

  -- El día activo pudo cambiar (cron de las 14:00) mientras el formulario estaba abierto
  if p_fecha is distinct from v_fecha then
    raise exception 'El día activo cambió a % %. Revisa y vuelve a registrar.',
      public.almuerzo_nombre_dia(v_fecha), to_char(v_fecha, 'DD/MM') using errcode = 'P0001';
  end if;

  select coalesce(array_agg(e.nombre order by e.nombre), '{}') into v_omitidos
  from public.almuerzo_pedidos p join public.empleados e on e.id = p.empleado_id
  where p.fecha = v_fecha and p.empleado_id = any (p_empleados);

  insert into public.almuerzo_pedidos (empleado_id, fecha, plato, registrado_por, creado_en, actualizado_en)
  select e.id, v_fecha, v_plato, auth.uid(), p_registro, p_registro
  from public.empleados e
  where e.id = any (p_empleados)
    and upper(trim(coalesce(e.estado, ''))) = 'ACTIVO'
  on conflict (empleado_id, fecha) do nothing;

  get diagnostics v_insertados = row_count;

  return jsonb_build_object(
    'insertados', v_insertados,
    'omitidos', to_jsonb(v_omitidos),
    'message', case when v_insertados = 1 then 'Se registró 1 almuerzo.'
                    else format('Se registraron %s almuerzos.', v_insertados) end
      || case when array_length(v_omitidos, 1) > 0
              then format(' Omitidos (ya tenían pedido): %s.', array_to_string(v_omitidos, ', '))
              else '' end
  );
end;
$$;

revoke all on function public.almuerzo_registrar_manual(uuid[], text, date, timestamp) from public, anon;
grant execute on function public.almuerzo_registrar_manual(uuid[], text, date, timestamp) to authenticated;

-- Que la API de Supabase reconozca la función nueva de inmediato
notify pgrst, 'reload schema';
