-- =================================================================================
-- CONTEO CÍCLICO · Editar CUALQUIER conteo (1er, 2do o 3er) — solo SUPERADMIN
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
-- Reemplaza "Editar último conteo" (ciclico_editar_conteo.sql): no hace falta correr ese.
--
-- ciclico_editar_conteo(load_code, conteo, cambios): corrige la cantidad de un conteo ya hecho.
--   · Solo SUPERADMIN y con la ficha cerrada (No conforme o Conforme): nadie la está contando.
--   · Solo las líneas que tienen cantidad en ese conteo.
--   · Si ese conteo es el último que tuvo la línea, se recalcula su estado (ok/fal/sob);
--     si la línea se recontó después, vale el recuento y solo cambia el historial.
--   · La ficha queda No conforme si alguna línea quedó con diferencia; si no, Conforme.
--   · Se conserva quién contó; la hora de la línea pasa a ser la de la corrección.
--
-- Ajustes para que todo siga cuadrando cuando una línea de un conteo anterior queda con diferencia:
--   · ciclico_habilitar_siguiente: esa línea también pasa al siguiente conteo para recontarse.
--   · ciclico_borrar_conteo / ciclico_revertir_conteo: toman el último conteo que tuvo cada línea.
--   En fichas sin ediciones se comportan exactamente igual que antes.
-- (También está en conteo_ciclico.sql.)
-- =================================================================================

create or replace function public.ciclico_editar_conteo(p_load_code text, p_conteo int, p_cambios jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u          record;
  f          public.ciclico_fichas%rowtype;
  v_rol      text;
  v_n        int;
  v_estado   smallint;
  v_recontar int;
begin
  select * into u from public.ciclico_usuario();
  select regexp_replace(upper(coalesce(e.rol, '')), '[\s_-]', '', 'g') into v_rol
    from public.empleados e where e.id = auth.uid();
  if v_rol is distinct from 'SUPERADMIN' then
    raise exception 'Solo un SUPERADMIN puede editar las cantidades de un conteo.';
  end if;

  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if p_conteo is null or p_conteo < 1 or p_conteo > f.check_status then
    raise exception 'La ficha va en el conteo N° %: solo se editan los conteos 1 a %.', f.check_status, f.check_status;
  end if;
  if f.order_status not in (3, 4) then
    raise exception 'Solo se edita con la ficha cerrada (No conforme o Conforme). Ahora está Pendiente o En progreso.';
  end if;

  -- Solo las líneas que tienen cantidad en ese conteo. El estado de la línea (ok/fal/sob) se
  -- recalcula si ese conteo es el último que tuvo la línea; si después se recontó, vale el recuento.
  with c as (
    select (x->>'id')::uuid as id, public.ciclico_num(x->>'qty') as qty
    from jsonb_array_elements(coalesce(p_cambios, '[]'::jsonb)) x
  )
  update public.ciclico_lineas l set
    check1_qty  = case when p_conteo = 1 then c.qty else l.check1_qty end,
    date_time_1 = case when p_conteo = 1 then now() else l.date_time_1 end,
    check2_qty  = case when p_conteo = 2 then c.qty else l.check2_qty end,
    date_time_2 = case when p_conteo = 2 then now() else l.date_time_2 end,
    check3_qty  = case when p_conteo = 3 then c.qty else l.check3_qty end,
    date_time_3 = case when p_conteo = 3 then now() else l.date_time_3 end,
    ubic_status = case
                    when l.check_status <> p_conteo then l.ubic_status
                    when c.qty = coalesce(l.sku_qty, 0) then 'ok'
                    when c.qty > coalesce(l.sku_qty, 0) then 'sob'
                    else 'fal'
                  end
  from c
  where l.uuid = c.id and l.load_code = p_load_code and l.check_status >= p_conteo
    and (case p_conteo when 1 then l.check1_qty when 2 then l.check2_qty else l.check3_qty end) is not null
    and c.qty is not null and c.qty >= 0;
  get diagnostics v_n = row_count;

  -- La ficha es No conforme si alguna línea quedó con diferencia (en su último conteo)
  v_estado := case when exists (
    select 1 from public.ciclico_lineas where load_code = p_load_code and ubic_status in ('fal', 'sob')
  ) then 3 else 4 end;
  if v_estado <> f.order_status then
    update public.ciclico_fichas set order_status = v_estado where load_code = p_load_code;
    update public.ciclico_lineas set order_status = v_estado where load_code = p_load_code;
  end if;

  -- Líneas de un conteo anterior que quedaron con diferencia: pasan al siguiente conteo al habilitarlo
  select count(*) into v_recontar from public.ciclico_lineas
   where load_code = p_load_code and check_status < f.check_status and ubic_status in ('fal', 'sob');

  return jsonb_build_object('ok', true, 'actualizadas', v_n, 'estado', v_estado, 'recontar', v_recontar);
end;
$$;

create or replace function public.ciclico_habilitar_siguiente(p_load_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u   record;
  f   public.ciclico_fichas%rowtype;
  v_n int;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede habilitar conteos.'; end if;
  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if f.order_status <> 3 then raise exception 'Solo se habilita el siguiente conteo con la ficha No conforme.'; end if;
  if f.check_status >= 3 then raise exception 'Ya se hicieron los 3 conteos.'; end if;

  update public.ciclico_lineas set check_status = f.check_status + 1
   -- <= : también líneas de un conteo anterior que quedaron con diferencia al editarlo (SUPERADMIN)
   where load_code = p_load_code and check_status <= f.check_status and ubic_status in ('fal', 'sob');
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'No hay líneas faltantes o sobrantes para recontar.'; end if;

  update public.ciclico_fichas set check_status = f.check_status + 1, order_status = 1,
         order_by = null, order_by_nombre = null, order_by_desde = null
   where load_code = p_load_code;
  update public.ciclico_lineas set order_status = 1, order_by = null where load_code = p_load_code;
  return jsonb_build_object('ok', true, 'conteo', f.check_status + 1, 'lineas', v_n);
end;
$$;

create or replace function public.ciclico_borrar_conteo(p_load_code text, p_conteo int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u          record;
  f          public.ciclico_fichas%rowtype;
  v_n        int;
  v_quitadas int;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede borrar conteos.'; end if;
  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if p_conteo is distinct from f.check_status::int then
    raise exception 'Solo se puede borrar el conteo vigente de la ficha (el conteo N° %).', f.check_status;
  end if;

  -- Líneas N agregadas en ESTE conteo (no traen cantidad del conteo anterior)
  delete from public.ciclico_lineas
   where load_code = p_load_code and line_status = 'N' and check_status = p_conteo
     and (p_conteo = 1 or (case p_conteo when 2 then check1_qty else coalesce(check2_qty, check1_qty) end) is null);
  get diagnostics v_quitadas = row_count;

  update public.ciclico_lineas l set
    check1_qty    = case when p_conteo = 1 then null else l.check1_qty end,
    check1_date   = case when p_conteo = 1 then null else l.check1_date end,
    check1_by     = case when p_conteo = 1 then null else l.check1_by end,
    check1_by_dni = case when p_conteo = 1 then null else l.check1_by_dni end,
    date_time_1   = case when p_conteo = 1 then null else l.date_time_1 end,
    check2_qty    = case when p_conteo = 2 then null else l.check2_qty end,
    check2_date   = case when p_conteo = 2 then null else l.check2_date end,
    check2_by     = case when p_conteo = 2 then null else l.check2_by end,
    check2_by_dni = case when p_conteo = 2 then null else l.check2_by_dni end,
    date_time_2   = case when p_conteo = 2 then null else l.date_time_2 end,
    check3_qty    = case when p_conteo = 3 then null else l.check3_qty end,
    check3_date   = case when p_conteo = 3 then null else l.check3_date end,
    check3_by     = case when p_conteo = 3 then null else l.check3_by end,
    check3_by_dni = case when p_conteo = 3 then null else l.check3_by_dni end,
    date_time_3   = case when p_conteo = 3 then null else l.date_time_3 end,
    check_coment  = case when p_conteo = 1 then null else l.check_coment end,
    -- vuelve al resultado del conteo anterior (por eso se estaba recontando)
    ubic_status   = case
                      when p_conteo = 1 then null
                      when (case p_conteo when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) is null then null
                      when (case p_conteo when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) = coalesce(l.sku_qty, 0) then 'ok'
                      when (case p_conteo when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) > coalesce(l.sku_qty, 0) then 'sob'
                      else 'fal'
                    end
  where l.load_code = p_load_code and l.check_status = p_conteo;
  get diagnostics v_n = row_count;

  update public.ciclico_lineas set order_status = 1, order_by = null where load_code = p_load_code;
  update public.ciclico_fichas set
    order_status = 1, order_by = null, order_by_nombre = null, order_by_desde = null,
    check1_fin = case when p_conteo = 1 then null else check1_fin end,
    check1_fin_by = case when p_conteo = 1 then null else check1_fin_by end,
    check2_fin = case when p_conteo = 2 then null else check2_fin end,
    check2_fin_by = case when p_conteo = 2 then null else check2_fin_by end,
    check3_fin = case when p_conteo = 3 then null else check3_fin end,
    check3_fin_by = case when p_conteo = 3 then null else check3_fin_by end,
    lineas = (select count(*) from public.ciclico_lineas where load_code = p_load_code)
  where load_code = p_load_code;

  return jsonb_build_object('ok', true, 'conteo', p_conteo, 'lineas', v_n, 'quitadas', v_quitadas);
end;
$$;

create or replace function public.ciclico_revertir_conteo(p_load_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u          record;
  f          public.ciclico_fichas%rowtype;
  v_n        int;   -- conteo que se deshace
  v_p        int;   -- conteo al que se vuelve
  v_lineas   int;
  v_contadas int;
  v_quitadas int;
  v_estado   smallint;
  v_rol      text;
begin
  select * into u from public.ciclico_usuario();
  select regexp_replace(upper(coalesce(e.rol, '')), '[\s_-]', '', 'g') into v_rol
    from public.empleados e where e.id = auth.uid();
  if v_rol is distinct from 'SUPERADMIN' then
    raise exception 'Solo un SUPERADMIN puede revertir conteos.';
  end if;
  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if f.check_status <= 1 then
    raise exception 'La ficha está en el 1er conteo: no hay un conteo anterior al que volver.';
  end if;
  if f.order_status <> 1 then
    raise exception 'Solo se revierte con la ficha Pendiente. Si ya se contó, primero use "Borrar conteo" en el detalle.';
  end if;
  v_n := f.check_status;
  v_p := f.check_status - 1;

  -- Líneas N agregadas en el conteo que se deshace (no traen cantidad del conteo anterior)
  delete from public.ciclico_lineas
   where load_code = p_load_code and line_status = 'N' and check_status = v_n
     and (case v_n when 2 then check1_qty else coalesce(check2_qty, check1_qty) end) is null;
  get diagnostics v_quitadas = row_count;

  select count(*) into v_contadas from public.ciclico_lineas
   where load_code = p_load_code and check_status = v_n
     and (case v_n when 2 then check2_qty else check3_qty end) is not null;

  update public.ciclico_lineas l set
    -- una línea que pasó del 1er al 3er conteo (se editó el 1ro) vuelve al 1ro
    check_status  = case when v_n = 3 and l.check2_qty is null and l.check1_qty is not null then 1 else v_p end,
    check2_qty    = case when v_n = 2 then null else l.check2_qty end,
    check2_date   = case when v_n = 2 then null else l.check2_date end,
    check2_by     = case when v_n = 2 then null else l.check2_by end,
    check2_by_dni = case when v_n = 2 then null else l.check2_by_dni end,
    date_time_2   = case when v_n = 2 then null else l.date_time_2 end,
    check3_qty    = case when v_n = 3 then null else l.check3_qty end,
    check3_date   = case when v_n = 3 then null else l.check3_date end,
    check3_by     = case when v_n = 3 then null else l.check3_by end,
    check3_by_dni = case when v_n = 3 then null else l.check3_by_dni end,
    date_time_3   = case when v_n = 3 then null else l.date_time_3 end,
    -- estado que tenía en el conteo anterior
    ubic_status   = case
                      when (case v_n when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) is null then null
                      when (case v_n when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) = coalesce(l.sku_qty, 0) then 'ok'
                      when (case v_n when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) > coalesce(l.sku_qty, 0) then 'sob'
                      else 'fal'
                    end
  where l.load_code = p_load_code and l.check_status = v_n;
  get diagnostics v_lineas = row_count;

  v_estado := case when exists (
    select 1 from public.ciclico_lineas
    where load_code = p_load_code and ubic_status in ('fal', 'sob')
  ) then 3 else 4 end;

  update public.ciclico_lineas set order_status = v_estado, order_by = null where load_code = p_load_code;
  update public.ciclico_fichas set
    check_status = v_p, order_status = v_estado,
    order_by = null, order_by_nombre = null, order_by_desde = null,
    check2_fin = case when v_n = 2 then null else check2_fin end,
    check2_fin_by = case when v_n = 2 then null else check2_fin_by end,
    check3_fin = case when v_n = 3 then null else check3_fin end,
    check3_fin_by = case when v_n = 3 then null else check3_fin_by end,
    lineas = (select count(*) from public.ciclico_lineas where load_code = p_load_code)
  where load_code = p_load_code;

  return jsonb_build_object('ok', true, 'conteo', v_p, 'estado', v_estado,
                            'lineas', v_lineas, 'contadas', v_contadas, 'quitadas', v_quitadas);
end;
$$;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'ciclico_editar_conteo(text, int, jsonb)', 'ciclico_habilitar_siguiente(text)',
    'ciclico_borrar_conteo(text, int)', 'ciclico_revertir_conteo(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', fn);
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end;
$$;
