-- =========================================================================================
-- MHE · Corregir horómetros mal registrados de un equipo — SOLO SUPERADMIN
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
-- Correr ANTES de publicar el frontend (el botón llama a mhe_corregir_horometros).
--
-- Qué hace:
--   1. Tabla `mhe_horometros_corregidos`: valor anterior, valor nuevo, motivo, quién y cuándo.
--   2. Función `mhe_corregir_horometros(equipo, cambios, motivo)`: valida SUPERADMIN y motivo y
--      corrige varios checklists del MISMO equipo de una sola vez (o todos, o ninguno).
--      Solo toca la respuesta de la sección CONTADOR; el resto del checklist no cambia.
--      Requiere inspecciones_actualizado_por.sql (columnas actualizado_*).
-- =========================================================================================

-- 1 ---------------------------------------------------------------------------------------
create table if not exists public.mhe_horometros_corregidos (
  id                    bigint generated always as identity primary key,
  inspeccion_id         text        not null,
  equipo_id             text        not null,
  valor_anterior        text,
  valor_nuevo           text        not null,
  motivo                text        not null,
  corregido_por_id      uuid,
  corregido_por_nombre  text,
  corregido_en          timestamptz not null default now()
);

create index if not exists idx_mhe_horometros_corregidos_insp
  on public.mhe_horometros_corregidos (inspeccion_id);

alter table public.mhe_horometros_corregidos enable row level security;
drop policy if exists "mhe_horometros_corregidos_select" on public.mhe_horometros_corregidos;
create policy "mhe_horometros_corregidos_select" on public.mhe_horometros_corregidos
  for select to authenticated using (true);
-- Sin política de INSERT/UPDATE/DELETE: solo escribe la función (security definer).
revoke all on public.mhe_horometros_corregidos from anon;

-- 2 ---------------------------------------------------------------------------------------
-- p_cambios: [{ "inspeccion_id": "...", "horometro": 19508 }, ...]
create or replace function public.mhe_corregir_horometros(p_equipo_id text, p_cambios jsonb, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rol      text;
  v_nombre   text;
  v_ahora    timestamp := date_trunc('second', now() at time zone 'America/Lima');
  v_cambio   record;
  v_insp     public.inspecciones%rowtype;
  v_item     text;
  v_anterior text;
  v_nuevo    text;
  v_total    int := 0;
begin
  select regexp_replace(upper(coalesce(e.rol, '')), '[\s_-]', '', 'g'), e.nombre
    into v_rol, v_nombre
    from public.empleados e where e.id = auth.uid();
  if v_rol is null then
    raise exception using errcode = '28000', message = 'Sesión no válida. Vuelve a iniciar sesión.';
  end if;
  if v_rol is distinct from 'SUPERADMIN' then
    raise exception 'Solo un SUPERADMIN puede corregir horómetros.';
  end if;
  if length(trim(coalesce(p_motivo, ''))) < 10 then
    raise exception 'Indica el motivo de la corrección (mínimo 10 caracteres).';
  end if;
  if p_cambios is null or jsonb_typeof(p_cambios) <> 'array' or jsonb_array_length(p_cambios) = 0 then
    raise exception 'No hay horómetros para corregir.';
  end if;

  for v_cambio in
    select c.inspeccion_id, c.horometro
      from jsonb_to_recordset(p_cambios) as c(inspeccion_id text, horometro numeric)
  loop
    if v_cambio.horometro is null or v_cambio.horometro <= 0 or v_cambio.horometro > 99999 then
      raise exception 'Horómetro inválido: debe ser mayor a 0 y tener como máximo 5 dígitos.';
    end if;

    select * into v_insp from public.inspecciones i
     where i.id::text = v_cambio.inspeccion_id for update;
    if not found then
      raise exception 'Uno de los checklists ya no existe. Cierra la ventana y vuelve a abrirla.';
    end if;
    if v_insp.equipo_id::text is distinct from p_equipo_id then
      raise exception 'Uno de los checklists no pertenece a este equipo.';
    end if;

    -- Pregunta de horómetro que se respondió en ese checklist
    v_item := null;
    v_anterior := null;
    select r.item_id::text, r.respuesta_texto into v_item, v_anterior
      from public.respuestas_inspeccion r
      join public.items_checklist it on it.id = r.item_id
     where r.inspeccion_id = v_insp.id and it.seccion = 'CONTADOR'
     order by r.item_id::text
     limit 1;
    if v_item is null then
      raise exception 'El checklist del % no tiene pregunta de horómetro.', to_char(v_insp.fecha_hora, 'DD/MM/YYYY HH24:MI');
    end if;

    v_nuevo := trim_scale(v_cambio.horometro)::text;
    continue when v_nuevo is not distinct from trim(v_anterior);

    update public.respuestas_inspeccion r
       set respuesta_texto = v_nuevo
     where r.inspeccion_id = v_insp.id and r.item_id::text = v_item;

    -- Deja constancia en el checklist y avisa a los demás dispositivos (tiempo real)
    update public.inspecciones
       set actualizado_por_id = auth.uid(), actualizado_por_nombre = v_nombre, actualizado_el = v_ahora
     where id = v_insp.id;

    insert into public.mhe_horometros_corregidos
      (inspeccion_id, equipo_id, valor_anterior, valor_nuevo, motivo, corregido_por_id, corregido_por_nombre)
    values (v_insp.id::text, p_equipo_id, v_anterior, v_nuevo, trim(p_motivo), auth.uid(), v_nombre);
    v_total := v_total + 1;
  end loop;

  return jsonb_build_object(
    'ok', true, 'corregidos', v_total,
    'actualizado_por_id', auth.uid(), 'actualizado_por_nombre', v_nombre,
    'actualizado_el', to_char(v_ahora, 'YYYY-MM-DD"T"HH24:MI:SS'));
end;
$$;

revoke all on function public.mhe_corregir_horometros(text, jsonb, text) from public, anon;
grant execute on function public.mhe_corregir_horometros(text, jsonb, text) to authenticated;
