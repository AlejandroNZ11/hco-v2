-- =================================================================================
-- CONTEO CÍCLICO · Revertir el habilitado del 2do / 3er conteo
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
--
-- ciclico_revertir_conteo(load_code): deshace "Habilitar 2do/3er conteo" hecho por error.
-- La ficha vuelve al conteo anterior tal como quedó al cerrarlo (No conforme).
--   · Solo SUPERADMIN (se valida aquí, en el servidor).
--   · Solo con la ficha Pendiente en el 2do o 3er conteo (nadie la está contando).
--   · Las líneas que se iban a recontar vuelven al conteo anterior con su estado (fal/sob).
--   · Si ya se había contado algo en ese conteo (ficha liberada), se borra.
--   · Quita las líneas N agregadas en ese conteo.
-- (También está en conteo_ciclico.sql, sección 6.)
-- =================================================================================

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

revoke all on function public.ciclico_revertir_conteo(text) from public, anon;
grant execute on function public.ciclico_revertir_conteo(text) to authenticated;
