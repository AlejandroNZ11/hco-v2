-- =================================================================================
-- CONTEO CÍCLICO · Editar un conteo: 1er, 2do o 3er (solo SUPERADMIN)
-- Para Supabase, corra mejor ciclico_editar_cualquier_conteo.sql: trae esta función y los ajustes
-- de habilitar / borrar / revertir conteo que la acompañan.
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

revoke all on function public.ciclico_editar_conteo(text, int, jsonb) from public, anon;
grant execute on function public.ciclico_editar_conteo(text, int, jsonb) to authenticated;
