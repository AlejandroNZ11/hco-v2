-- =========================================================================================
-- MHE · Eliminar una inspección (checklist) registrada por error — SOLO SUPERADMIN
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
-- Correr ANTES de publicar el frontend (el botón Eliminar llama a mhe_eliminar_inspeccion).
--
-- Qué hace:
--   1. Tabla `mhe_inspecciones_eliminadas`: copia completa (cabecera + respuestas) de cada
--      inspección eliminada, con el motivo y quién la eliminó. Nada se pierde sin rastro.
--   2. Trigger en `inspecciones`: anota cada borrado en `registros_eliminados` para que los
--      demás celulares/PC lo quiten de su caché (Dexie).
--   3. Función `mhe_eliminar_inspeccion(id, motivo)`: valida SUPERADMIN y motivo, guarda la
--      copia, borra respuestas + inspección y, si era la última del equipo, recalcula el
--      estado operativo del equipo con la inspección anterior.
--   4. Quita el DELETE directo sobre `inspecciones` a los usuarios: solo se borra por la función.
-- =========================================================================================

-- 1 ---------------------------------------------------------------------------------------
create table if not exists public.mhe_inspecciones_eliminadas (
  id                    bigint generated always as identity primary key,
  inspeccion_id         text        not null,
  inspeccion            jsonb       not null,
  respuestas            jsonb       not null default '[]'::jsonb,
  motivo                text        not null,
  eliminado_por_id      uuid,
  eliminado_por_nombre  text,
  eliminado_en          timestamptz not null default now()
);

alter table public.mhe_inspecciones_eliminadas enable row level security;
drop policy if exists "mhe_insp_eliminadas_select" on public.mhe_inspecciones_eliminadas;
create policy "mhe_insp_eliminadas_select" on public.mhe_inspecciones_eliminadas
  for select to authenticated using (true);
-- Sin política de INSERT/UPDATE/DELETE: solo escribe la función (security definer).
revoke all on public.mhe_inspecciones_eliminadas from anon;

-- 2 ---------------------------------------------------------------------------------------
-- registrar_eliminacion() viene de fase2_sync_incremental.sql; se recrea por si no se corrió.
create or replace function public.registrar_eliminacion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.registros_eliminados (tabla, registro_id)
  values (tg_table_name, old.id::text);
  return old;
end;
$$;

drop trigger if exists trg_inspecciones_eliminado on public.inspecciones;
create trigger trg_inspecciones_eliminado
  after delete on public.inspecciones
  for each row execute function public.registrar_eliminacion();

-- 3 ---------------------------------------------------------------------------------------
create or replace function public.mhe_eliminar_inspeccion(p_id uuid, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rol        text;
  v_nombre     text;
  v_insp       public.inspecciones%rowtype;
  v_resp       jsonb;
  v_era_ultima boolean;
  v_anterior   text;
  v_estado     text := null;
begin
  select regexp_replace(upper(coalesce(e.rol, '')), '[\s_-]', '', 'g'), e.nombre
    into v_rol, v_nombre
    from public.empleados e where e.id = auth.uid();
  if v_rol is null then
    raise exception using errcode = '28000', message = 'Sesión no válida. Vuelve a iniciar sesión.';
  end if;
  if v_rol is distinct from 'SUPERADMIN' then
    raise exception 'Solo un SUPERADMIN puede eliminar inspecciones.';
  end if;
  if length(trim(coalesce(p_motivo, ''))) < 10 then
    raise exception 'Indica el motivo de la eliminación (mínimo 10 caracteres).';
  end if;

  select * into v_insp from public.inspecciones where id = p_id for update;
  if not found then raise exception 'La inspección ya no existe (pudo ser eliminada por otra persona).'; end if;

  select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v_resp
    from public.respuestas_inspeccion r where r.inspeccion_id = p_id;

  insert into public.mhe_inspecciones_eliminadas
    (inspeccion_id, inspeccion, respuestas, motivo, eliminado_por_id, eliminado_por_nombre)
  values (p_id::text, to_jsonb(v_insp), v_resp, trim(p_motivo), auth.uid(), v_nombre);

  -- ¿Era la inspección más reciente de ese equipo? (antes de borrarla)
  select not exists (
    select 1 from public.inspecciones i
     where i.equipo_id = v_insp.equipo_id and i.id <> p_id and i.fecha_hora > v_insp.fecha_hora
  ) into v_era_ultima;

  delete from public.respuestas_inspeccion where inspeccion_id = p_id;
  delete from public.inspecciones where id = p_id;

  -- Si era la última, el equipo vuelve al estado de la inspección anterior (igual que la app:
  -- INOPERATIVO solo si la anterior salió INOPERATIVO; sin inspecciones previas → OPERATIVO).
  if v_era_ultima and v_insp.equipo_id is not null then
    select upper(trim(coalesce(i.estado_mhe, ''))) into v_anterior
      from public.inspecciones i
     where i.equipo_id = v_insp.equipo_id
     order by i.fecha_hora desc
     limit 1;
    v_estado := case when v_anterior = 'INOPERATIVO' then 'INOPERATIVO' else 'OPERATIVO' end;
    update public.equipos set estado_operativo = v_estado where id = v_insp.equipo_id;
  end if;

  return jsonb_build_object('ok', true, 'equipo_id', v_insp.equipo_id, 'estado_equipo', v_estado);
end;
$$;

revoke all on function public.mhe_eliminar_inspeccion(uuid, text) from public, anon;
grant execute on function public.mhe_eliminar_inspeccion(uuid, text) to authenticated;

-- 4 ---------------------------------------------------------------------------------------
-- La app nunca borra inspecciones directo: solo por la función de arriba (que valida el rol).
revoke delete on table public.inspecciones from authenticated;
