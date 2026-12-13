-- =================================================================================
-- CONTEO CÍCLICO · Agregar línea desde el detalle (solo SUPERADMIN)
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
--
-- ciclico_agregar_linea_admin(load_code, datos): agrega una línea N que el contador no agregó,
-- con su cantidad en el último conteo de la ficha (el vigente: 1er, 2do o 3er).
--   · Solo SUPERADMIN (se valida aquí, en el servidor).
--   · Solo con la ficha cerrada (No conforme o Conforme): nadie la está contando.
--   · Mismas reglas que el "Agregar" del conteo: SKU, descripción, UM, factor > 0, cantidad > 0
--     y sin repetir ubicación + SKU + lote + vencimiento en la ficha.
--   · La línea queda como contada por el SUPERADMIN y sin sistema (sobrante), igual que una N.
--   · Recalcula el estado de la ficha (No conforme / Conforme).
-- p_datos: { ubicacion, codigo, descripcion, lote, fecha_vencimiento, um, factor, cantidad }
-- (También está en conteo_ciclico.sql, sección 6.)
-- =================================================================================

create or replace function public.ciclico_agregar_linea_admin(p_load_code text, p_datos jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u        record;
  f        public.ciclico_fichas%rowtype;
  v_rol    text;
  v_n      int;
  v_qty    numeric;
  v_fac    numeric;
  v_estado smallint;
  v_t      timestamptz := now();
  v_ubi    text := public.ciclico_norm(p_datos->>'ubicacion');
  v_sku    text := public.ciclico_norm(p_datos->>'codigo');
  v_lot    text := coalesce(nullif(public.ciclico_norm(p_datos->>'lote'), ''), '-');
begin
  select * into u from public.ciclico_usuario();
  select regexp_replace(upper(coalesce(e.rol, '')), '[\s_-]', '', 'g') into v_rol
    from public.empleados e where e.id = auth.uid();
  if v_rol is distinct from 'SUPERADMIN' then
    raise exception 'Solo un SUPERADMIN puede agregar líneas desde el detalle.';
  end if;

  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if f.order_status not in (3, 4) then
    raise exception 'Solo se agrega con la ficha cerrada (No conforme o Conforme). Ahora está Pendiente o En progreso.';
  end if;
  v_n := coalesce(f.check_status, 1);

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
      and coalesce(nullif(public.ciclico_norm(sku_fech_vencimiento), ''), '-')
          = coalesce(nullif(public.ciclico_norm(p_datos->>'fecha_vencimiento'), ''), '-')
  ) then
    raise exception 'La ubicación % con el código %, lote % y vencimiento % ya está en esta ficha. Corrija su cantidad con "Editar último conteo".',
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
    gen_random_uuid(), p_load_code, u.dni, u.nombre, f.order_group, f.order_status, f.order_by,
    'N', 'sob', v_ubi, v_sku, trim(p_datos->>'descripcion'), v_lot, nullif(trim(p_datos->>'fecha_vencimiento'), ''),
    upper(trim(p_datos->>'um')), v_fac, null,
    v_n,
    case when v_n = 1 then v_qty end, case when v_n = 1 then v_t end, case when v_n = 1 then u.nombre end, case when v_n = 1 then u.dni end, case when v_n = 1 then v_t end,
    case when v_n = 2 then v_qty end, case when v_n = 2 then v_t end, case when v_n = 2 then u.nombre end, case when v_n = 2 then u.dni end, case when v_n = 2 then v_t end,
    case when v_n = 3 then v_qty end, case when v_n = 3 then v_t end, case when v_n = 3 then u.nombre end, case when v_n = 3 then u.dni end, case when v_n = 3 then v_t end
  );
  update public.ciclico_fichas set lineas = lineas + 1 where load_code = p_load_code;

  -- Mismo criterio que al finalizar el conteo: diferencias en las líneas de ese conteo → No conforme
  v_estado := case when exists (
    select 1 from public.ciclico_lineas
    where load_code = p_load_code and check_status = v_n and ubic_status in ('fal', 'sob')
  ) then 3 else 4 end;
  if v_estado <> f.order_status then
    update public.ciclico_fichas set order_status = v_estado where load_code = p_load_code;
    update public.ciclico_lineas set order_status = v_estado where load_code = p_load_code;
  end if;

  return jsonb_build_object('ok', true, 'conteo', v_n, 'estado', v_estado);
end;
$$;

revoke all on function public.ciclico_agregar_linea_admin(text, jsonb) from public, anon;
grant execute on function public.ciclico_agregar_linea_admin(text, jsonb) to authenticated;
