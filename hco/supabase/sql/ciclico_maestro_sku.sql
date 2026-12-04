-- =================================================================================
-- CONTEO CÍCLICO · Maestro de SKU (pantalla "Maestro SKU")
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
-- Requiere haber corrido antes conteo_ciclico.sql.
--   1. Columnas de trazabilidad en ciclico_maestro (quién lo cambió y de dónde vino)
--   2. Historial de cambios por SKU (alta, edición, baja)
--   3. ciclico_guardar_sku    → crear / editar un SKU a mano
--   4. ciclico_eliminar_sku   → borrar un SKU (los demás celulares lo quitan de su caché)
--   5. ciclico_cargar_maestro → carga por Excel: inserta nuevos, actualiza solo los que cambian
-- =================================================================================

-- 1 ------------------------------------------------------------------------------
alter table public.ciclico_maestro add column if not exists updated_by        text;
alter table public.ciclico_maestro add column if not exists updated_by_nombre text;
-- origen: FICHA (llegó con la carga de fichas) · EXCEL (carga del maestro) · MANUAL (pantalla)
-- Los SKU que ya existían quedan sin origen (no se sabe de dónde vinieron).
alter table public.ciclico_maestro add column if not exists origen text;
alter table public.ciclico_maestro alter column origen set default 'FICHA';

-- 2 ------------------------------------------------------------------------------
create table if not exists public.ciclico_maestro_historial (
  id             bigserial primary key,
  sku_code       text not null,
  accion         text not null,          -- ALTA · EDICION · BAJA
  antes          jsonb,
  despues        jsonb,
  origen         text,
  usuario_nombre text,
  fecha          timestamptz not null default now()
);
create index if not exists idx_ciclico_maestro_hist_sku on public.ciclico_maestro_historial (sku_code, fecha desc);

alter table public.ciclico_maestro_historial enable row level security;
drop policy if exists "ciclico_maestro_historial_select" on public.ciclico_maestro_historial;
create policy "ciclico_maestro_historial_select" on public.ciclico_maestro_historial
  for select to authenticated using (public.ciclico_es_admin());

create or replace function public.ciclico_maestro_auditar()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.ciclico_maestro_historial (sku_code, accion, despues, origen, usuario_nombre)
    values (new.sku_code, 'ALTA',
            jsonb_build_object('descripcion', new.sku_desc, 'um', new.sku_um, 'factor', new.sku_fac),
            new.origen, new.updated_by_nombre);
    return new;
  elsif tg_op = 'UPDATE' then
    if (old.sku_desc, old.sku_um, old.sku_fac) is distinct from (new.sku_desc, new.sku_um, new.sku_fac) then
      insert into public.ciclico_maestro_historial (sku_code, accion, antes, despues, origen, usuario_nombre)
      values (new.sku_code, 'EDICION',
              jsonb_build_object('descripcion', old.sku_desc, 'um', old.sku_um, 'factor', old.sku_fac),
              jsonb_build_object('descripcion', new.sku_desc, 'um', new.sku_um, 'factor', new.sku_fac),
              new.origen, new.updated_by_nombre);
    end if;
    return new;
  else
    insert into public.ciclico_maestro_historial (sku_code, accion, antes, origen, usuario_nombre)
    values (old.sku_code, 'BAJA',
            jsonb_build_object('descripcion', old.sku_desc, 'um', old.sku_um, 'factor', old.sku_fac),
            'MANUAL', current_setting('ciclico.usuario_nombre', true));
    -- Los demás dispositivos quitan el SKU de su caché
    insert into public.registros_eliminados (tabla, registro_id) values ('ciclico_maestro', old.sku_code);
    return old;
  end if;
end;
$$;

drop trigger if exists trg_ciclico_maestro_auditar on public.ciclico_maestro;
create trigger trg_ciclico_maestro_auditar after insert or update or delete on public.ciclico_maestro
  for each row execute function public.ciclico_maestro_auditar();

-- Factor del maestro: número > 0 o vacío. Devuelve null si no se puede leer.
create or replace function public.ciclico_factor_maestro(p text)
returns numeric
language plpgsql
immutable
as $$
declare
  v numeric;
begin
  begin
    v := public.ciclico_num(p);
  exception when others then
    return null;
  end;
  if v is not null and v <= 0 then return null; end if;
  return v;
end;
$$;

-- 3 ------------------------------------------------------------------------------
-- Crea o edita un SKU. p_nuevo = true exige que no exista (evita pisar uno al "crear").
create or replace function public.ciclico_guardar_sku(
  p_codigo      text,
  p_descripcion text,
  p_um          text,
  p_factor      text,
  p_nuevo       boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u      record;
  v_cod  text := upper(trim(coalesce(p_codigo, '')));
  v_desc text := trim(coalesce(p_descripcion, ''));
  v_um   text := nullif(upper(trim(coalesce(p_um, ''))), '');
  v_fac  numeric;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede editar el maestro.'; end if;
  if v_cod = '' then raise exception 'El SKU es obligatorio.'; end if;
  if v_desc = '' then raise exception 'La descripción es obligatoria.'; end if;
  if v_um is null then raise exception 'La UM es obligatoria.'; end if;
  v_fac := public.ciclico_factor_maestro(p_factor);
  if v_fac is null then raise exception 'El factor debe ser un número mayor a 0.'; end if;

  if p_nuevo and exists (select 1 from public.ciclico_maestro where sku_code = v_cod) then
    raise exception 'El SKU % ya existe en el maestro. Edítelo desde la lista.', v_cod;
  end if;

  insert into public.ciclico_maestro (sku_code, sku_desc, sku_um, sku_fac, origen, updated_by, updated_by_nombre)
  values (v_cod, v_desc, v_um, v_fac, 'MANUAL', u.dni, u.nombre)
  on conflict (sku_code) do update
    set sku_desc = excluded.sku_desc,
        sku_um   = excluded.sku_um,
        sku_fac  = excluded.sku_fac,
        origen   = 'MANUAL',
        updated_by = excluded.updated_by,
        updated_by_nombre = excluded.updated_by_nombre
    where (ciclico_maestro.sku_desc, ciclico_maestro.sku_um, ciclico_maestro.sku_fac)
          is distinct from (excluded.sku_desc, excluded.sku_um, excluded.sku_fac);

  return jsonb_build_object('sku_code', v_cod);
end;
$$;

-- 4 ------------------------------------------------------------------------------
create or replace function public.ciclico_eliminar_sku(p_codigo text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u record;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede editar el maestro.'; end if;
  perform set_config('ciclico.usuario_nombre', u.nombre, true);
  delete from public.ciclico_maestro where sku_code = upper(trim(coalesce(p_codigo, '')));
  if not found then raise exception 'El SKU ya no existe en el maestro.'; end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- 5 ------------------------------------------------------------------------------
-- p_filas: [{ codigo, descripcion, um, factor }]
-- UM o factor vacíos en el Excel → se conserva el valor que ya tenía el SKU.
-- Solo se tocan los SKU que realmente cambian (los iguales no se reescriben).
create or replace function public.ciclico_cargar_maestro(p_filas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u       record;
  r       jsonb;
  v_cod   text;
  v_desc  text;
  v_um    text;
  v_fac   numeric;
  v_prev  public.ciclico_maestro;
  v_nuev  int := 0;
  v_act   int := 0;
  v_igual int := 0;
  v_inval int := 0;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede cargar el maestro.'; end if;

  for r in select value from jsonb_array_elements(coalesce(p_filas, '[]'::jsonb)) loop
    v_cod  := upper(trim(coalesce(r->>'codigo', '')));
    v_desc := trim(coalesce(r->>'descripcion', ''));
    if v_cod = '' or v_desc = '' then
      v_inval := v_inval + 1;
      continue;
    end if;
    v_um  := nullif(upper(trim(coalesce(r->>'um', ''))), '');
    v_fac := public.ciclico_factor_maestro(r->>'factor');

    select * into v_prev from public.ciclico_maestro where sku_code = v_cod;
    if not found then
      insert into public.ciclico_maestro (sku_code, sku_desc, sku_um, sku_fac, origen, updated_by, updated_by_nombre)
      values (v_cod, v_desc, v_um, v_fac, 'EXCEL', u.dni, u.nombre);
      v_nuev := v_nuev + 1;
    elsif (v_prev.sku_desc, v_prev.sku_um, v_prev.sku_fac)
          is distinct from (v_desc, coalesce(v_um, v_prev.sku_um), coalesce(v_fac, v_prev.sku_fac)) then
      update public.ciclico_maestro
         set sku_desc = v_desc,
             sku_um   = coalesce(v_um, sku_um),
             sku_fac  = coalesce(v_fac, sku_fac),
             origen   = 'EXCEL',
             updated_by = u.dni,
             updated_by_nombre = u.nombre
       where sku_code = v_cod;
      v_act := v_act + 1;
    else
      v_igual := v_igual + 1;
    end if;
  end loop;

  return jsonb_build_object('procesados', v_nuev + v_act, 'nuevos', v_nuev, 'actualizados', v_act,
                            'sin_cambios', v_igual, 'invalidos', v_inval);
end;
$$;

grant execute on function public.ciclico_guardar_sku(text, text, text, text, boolean) to authenticated;
grant execute on function public.ciclico_eliminar_sku(text) to authenticated;
grant execute on function public.ciclico_cargar_maestro(jsonb) to authenticated;
