-- =================================================================================
-- CONTEO CÍCLICO · Borrar solo el conteo vigente (1er, 2do o 3er)
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
--
-- ciclico_borrar_conteo(load_code, conteo): borra lo contado en el conteo vigente y deja la
-- ficha Pendiente EN ESE MISMO conteo. Los conteos anteriores no se tocan.
--   · Solo el conteo vigente (ficha.check_status). Los anteriores ya no se pueden borrar así.
--   · Quita las líneas N agregadas durante ese conteo.
--   · Las líneas que se recontaban vuelven al estado (ok/fal/sob) del conteo anterior.
--   · 1er conteo: equivale a "Reiniciar" (también borra los comentarios).
-- (También está en conteo_ciclico.sql, sección 6.)
-- =================================================================================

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

revoke all on function public.ciclico_borrar_conteo(text, int) from public, anon;
grant execute on function public.ciclico_borrar_conteo(text, int) to authenticated;
