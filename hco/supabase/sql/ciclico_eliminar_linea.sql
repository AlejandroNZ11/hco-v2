-- =================================================================================
-- CONTEO CÍCLICO · Eliminar una línea N (agregada durante el conteo) · solo SUPERADMIN
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
--
-- ciclico_eliminar_linea(load_code, uuid): quita una línea que el contador agregó por error.
--   · Solo SUPERADMIN (se valida aquí, en el servidor).
--   · Solo líneas N. Las líneas originales (cargadas por Excel) no se pueden eliminar.
--   · No con la ficha En progreso: nadie debe estar contándola.
--   · Actualiza el total de líneas y, si la ficha está cerrada, recalcula No conforme / Conforme.
-- (También está en conteo_ciclico.sql, sección 6.)
-- =================================================================================

create or replace function public.ciclico_eliminar_linea(p_load_code text, p_uuid uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u        record;
  f        public.ciclico_fichas%rowtype;
  l        public.ciclico_lineas%rowtype;
  v_rol    text;
  v_estado smallint;
begin
  select * into u from public.ciclico_usuario();
  select regexp_replace(upper(coalesce(e.rol, '')), '[\s_-]', '', 'g') into v_rol
    from public.empleados e where e.id = auth.uid();
  if v_rol is distinct from 'SUPERADMIN' then
    raise exception 'Solo un SUPERADMIN puede eliminar líneas de una ficha.';
  end if;

  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if f.order_status = 2 then
    raise exception 'La ficha está En progreso (la cuenta %). Espere a que termine o libérela antes de eliminar líneas.',
      coalesce(f.order_by_nombre, f.order_by, 'otro usuario');
  end if;

  select * into l from public.ciclico_lineas where uuid = p_uuid and load_code = p_load_code;
  if not found then raise exception 'La línea ya no existe (pudo ser eliminada).'; end if;
  if l.line_status <> 'N' then
    raise exception 'Solo se eliminan líneas agregadas durante el conteo (N).';
  end if;

  delete from public.ciclico_lineas where uuid = p_uuid;

  v_estado := f.order_status;
  if f.order_status in (3, 4) then
    v_estado := case when exists (
      select 1 from public.ciclico_lineas
      where load_code = p_load_code and check_status = f.check_status and ubic_status in ('fal', 'sob')
    ) then 3 else 4 end;
  end if;

  update public.ciclico_fichas set
    order_status = v_estado,
    lineas = (select count(*) from public.ciclico_lineas where load_code = p_load_code)
  where load_code = p_load_code;
  if v_estado <> f.order_status then
    update public.ciclico_lineas set order_status = v_estado where load_code = p_load_code;
  end if;

  return jsonb_build_object('ok', true, 'estado', v_estado);
end;
$$;

revoke all on function public.ciclico_eliminar_linea(text, uuid) from public, anon;
grant execute on function public.ciclico_eliminar_linea(text, uuid) to authenticated;
