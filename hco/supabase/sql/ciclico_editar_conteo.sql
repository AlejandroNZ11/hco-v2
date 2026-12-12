-- =================================================================================
-- CONTEO CÍCLICO · Editar el último conteo (solo SUPERADMIN)
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
--
-- ciclico_editar_conteo(load_code, conteo, cambios): corrige la cantidad contada en el último
-- conteo de la ficha (el vigente: 1er, 2do o 3er) cuando el contador se equivocó.
--   · Solo SUPERADMIN (se valida aquí, en el servidor).
--   · Solo con la ficha cerrada (No conforme o Conforme): nadie la está contando.
--   · Solo las líneas de ese conteo. Los conteos anteriores no se tocan.
--   · Recalcula el estado de cada línea (ok/fal/sob) y el de la ficha (No conforme/Conforme).
--   · Se conserva quién contó; la hora de la línea pasa a ser la de la corrección.
-- p_cambios: [{ id: uuid, qty: "12" }]
-- (También está en conteo_ciclico.sql, sección 6.)
-- =================================================================================

create or replace function public.ciclico_editar_conteo(p_load_code text, p_conteo int, p_cambios jsonb)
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
  v_estado smallint;
begin
  select * into u from public.ciclico_usuario();
  select regexp_replace(upper(coalesce(e.rol, '')), '[\s_-]', '', 'g') into v_rol
    from public.empleados e where e.id = auth.uid();
  if v_rol is distinct from 'SUPERADMIN' then
    raise exception 'Solo un SUPERADMIN puede editar las cantidades de un conteo.';
  end if;

  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if p_conteo is distinct from f.check_status::int then
    raise exception 'Solo se puede editar el último conteo de la ficha (el conteo N° %).', f.check_status;
  end if;
  if f.order_status not in (3, 4) then
    raise exception 'Solo se edita con la ficha cerrada (No conforme o Conforme). Ahora está Pendiente o En progreso.';
  end if;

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
                    when c.qty = coalesce(l.sku_qty, 0) then 'ok'
                    when c.qty > coalesce(l.sku_qty, 0) then 'sob'
                    else 'fal'
                  end
  from c
  where l.uuid = c.id and l.load_code = p_load_code and l.check_status = p_conteo and c.qty is not null;
  get diagnostics v_n = row_count;

  -- Mismo criterio que al finalizar el conteo: diferencias en las líneas de ese conteo → No conforme
  v_estado := case when exists (
    select 1 from public.ciclico_lineas
    where load_code = p_load_code and check_status = p_conteo and ubic_status in ('fal', 'sob')
  ) then 3 else 4 end;
  if v_estado <> f.order_status then
    update public.ciclico_fichas set order_status = v_estado where load_code = p_load_code;
    update public.ciclico_lineas set order_status = v_estado where load_code = p_load_code;
  end if;

  return jsonb_build_object('ok', true, 'actualizadas', v_n, 'estado', v_estado);
end;
$$;

revoke all on function public.ciclico_editar_conteo(text, int, jsonb) from public, anon;
grant execute on function public.ciclico_editar_conteo(text, int, jsonb) to authenticated;
