-- =================================================================================
-- CONTEO CÍCLICO · Actualización (diciembre 2026)
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
--   1. ciclico_usuario        → sesión vencida ya no borra lo contado en el celular
--   2. ciclico_agregar_linea  → "Agregar línea": mismo lote con otro vencimiento ya no es repetido
--   3. Migración de claves     → duplicados por SKU + ubicación + lote + vencimiento
-- =================================================================================

-- 1 ------------------------------------------------------------------------------
create or replace function public.ciclico_usuario(out dni text, out nombre text, out admin boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  select coalesce(nullif(trim(e.dni::text), ''), e.id::text),
         coalesce(nullif(trim(e.nombre), ''), e.usuario, 'Usuario'),
         upper(trim(coalesce(e.rol, ''))) in ('ADMIN', 'SUPERVISOR', 'SUPERADMIN')
    into dni, nombre, admin
  from public.empleados e
  where e.id = auth.uid();
  if dni is null then
    -- errcode 28000: la app lo reconoce como sesión vencida y NO borra lo contado en el celular
    raise exception using errcode = '28000', message = 'Sesión no válida. Vuelve a iniciar sesión.';
  end if;
end;
$$;

-- 2 ------------------------------------------------------------------------------
create or replace function public.ciclico_agregar_linea(
  p_uuid      uuid,
  p_load_code text,
  p_conteo    int,
  p_datos     jsonb,
  p_t         text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u     record;
  f     public.ciclico_fichas%rowtype;
  v_qty numeric;
  v_fac numeric;
  v_t   timestamptz := coalesce(public.ciclico_ts(p_t), now());
  v_ubi text := public.ciclico_norm(p_datos->>'ubicacion');
  v_sku text := public.ciclico_norm(p_datos->>'codigo');
  v_lot text := coalesce(nullif(public.ciclico_norm(p_datos->>'lote'), ''), '-');
begin
  select * into u from public.ciclico_usuario();
  if exists (select 1 from public.ciclico_lineas where uuid = p_uuid) then
    return jsonb_build_object('ok', true, 'repetido', true);
  end if;

  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'La ficha ya no existe.'; end if;
  if f.order_status <> 2 or f.order_by is distinct from u.dni then
    raise exception 'La ficha ya no está asignada a ti.';
  end if;
  if f.check_status <> p_conteo then
    raise exception 'El conteo vigente de la ficha es el %.', f.check_status;
  end if;

  v_qty := public.ciclico_num(p_datos->>'cantidad');
  v_fac := public.ciclico_num(p_datos->>'factor');
  if v_ubi = '' or v_sku = '' or coalesce(trim(p_datos->>'descripcion'), '') = '' or coalesce(trim(p_datos->>'um'), '') = '' then
    raise exception 'Datos incompletos para agregar la línea.';
  end if;
  if v_qty is null or v_qty <= 0 then raise exception 'La cantidad debe ser mayor a 0.'; end if;
  if v_fac is null or v_fac <= 0 then raise exception 'El factor debe ser mayor a 0.'; end if;

  if exists (
    select 1 from public.ciclico_lineas
    where load_code = p_load_code
      and public.ciclico_norm(ubic_code) = v_ubi
      and public.ciclico_norm(sku_code) = v_sku
      and coalesce(nullif(public.ciclico_norm(sku_lote), ''), '-') = v_lot
      -- mismo lote con otro vencimiento (otro día) es otra línea
      and coalesce(nullif(public.ciclico_norm(sku_fech_vencimiento), ''), '-')
          = coalesce(nullif(public.ciclico_norm(p_datos->>'fecha_vencimiento'), ''), '-')
  ) then
    raise exception 'La ubicación % con el código %, lote % y vencimiento % ya está en esta ficha. Cuéntala en su línea.',
      v_ubi, v_sku, v_lot, coalesce(nullif(trim(p_datos->>'fecha_vencimiento'), ''), '-');
  end if;

  insert into public.ciclico_lineas (
    uuid, load_code, registry_by, registry_by_nombre, order_group, order_status, order_by,
    line_status, ubic_status, ubic_code, sku_code, sku_desc, sku_lote, sku_fech_vencimiento, sku_um, sku_fac, sku_qty,
    check_status,
    check1_qty, check1_date, check1_by, check1_by_dni, date_time_1,
    check2_qty, check2_date, check2_by, check2_by_dni, date_time_2,
    check3_qty, check3_date, check3_by, check3_by_dni, date_time_3
  ) values (
    p_uuid, p_load_code, u.dni, u.nombre, f.order_group, 2, u.dni,
    'N', 'sob', v_ubi, v_sku, trim(p_datos->>'descripcion'), v_lot, nullif(trim(p_datos->>'fecha_vencimiento'), ''),
    upper(trim(p_datos->>'um')), v_fac, null,
    p_conteo,
    case when p_conteo = 1 then v_qty end, case when p_conteo = 1 then v_t end, case when p_conteo = 1 then u.nombre end, case when p_conteo = 1 then u.dni end, case when p_conteo = 1 then v_t end,
    case when p_conteo = 2 then v_qty end, case when p_conteo = 2 then v_t end, case when p_conteo = 2 then u.nombre end, case when p_conteo = 2 then u.dni end, case when p_conteo = 2 then v_t end,
    case when p_conteo = 3 then v_qty end, case when p_conteo = 3 then v_t end, case when p_conteo = 3 then u.nombre end, case when p_conteo = 3 then u.dni end, case when p_conteo = 3 then v_t end
  );
  update public.ciclico_fichas set lineas = lineas + 1 where load_code = p_load_code;

  return jsonb_build_object('ok', true);
end;
$$;

-- 3 ------------------------------------------------------------------------------
update public.ciclico_lineas
   set clave_carga = clave_carga || '|' || lower(regexp_replace(trim(coalesce(sku_fech_vencimiento, '')), '\s+', ' ', 'g'))
 where clave_carga is not null
   and array_length(string_to_array(clave_carga, '|'), 1) = 4;
