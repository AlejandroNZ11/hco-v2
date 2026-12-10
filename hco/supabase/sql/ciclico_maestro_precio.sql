-- =================================================================================
-- CONTEO CÍCLICO · Maestro de SKU con precio unitario, negocio y commodity
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
-- Requiere haber corrido antes conteo_ciclico.sql y ciclico_maestro_sku.sql.
--   1. Columnas nuevas: precio_unit, negocio, negocio_desc, commodity
--   2. Historial: también registra cambios de precio, negocio y commodity
--   3. ciclico_guardar_sku    → crear / editar un SKU a mano (con los campos nuevos)
--   4. ciclico_cargar_maestro → carga por Excel (campos vacíos conservan lo que ya tenía)
--   5. Tiempo real: el Dashboard valorizado recibe los cambios de precio al instante
--
-- El Dashboard usa el precio del maestro SOLO cuando el AS400 no trae valorizado para ese
-- SKU (y para los "No en AS400", que nunca lo traen).
-- =================================================================================

-- 1 ------------------------------------------------------------------------------
alter table public.ciclico_maestro add column if not exists precio_unit  numeric;
alter table public.ciclico_maestro add column if not exists negocio      text;
alter table public.ciclico_maestro add column if not exists negocio_desc text;
alter table public.ciclico_maestro add column if not exists commodity    text;

-- Poka-yoke en la base: un precio nunca puede ser negativo. 0 SÍ se permite (SKU con valor 0,
-- el Dashboard lo avisa). Vacío = sin precio.
alter table public.ciclico_maestro drop constraint if exists ciclico_maestro_precio_positivo;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ciclico_maestro_precio_no_negativo') then
    alter table public.ciclico_maestro
      add constraint ciclico_maestro_precio_no_negativo check (precio_unit is null or precio_unit >= 0);
  end if;
end;
$$;

-- Lectura rápida de los SKU con precio (la usa el Dashboard)
create index if not exists idx_ciclico_maestro_precio on public.ciclico_maestro (sku_code) where precio_unit is not null;

-- Precio del Excel / pantalla: número >= 0 con punto decimal. Devuelve null si está vacío o no se puede leer.
create or replace function public.ciclico_precio_maestro(p text)
returns numeric
language plpgsql
immutable
as $$
declare
  v text := replace(trim(coalesce(p, '')), ',', '.');
begin
  if v = '' or v !~ '^[0-9]+(\.[0-9]+)?$' then return null; end if;
  return round(v::numeric, 6);
end;
$$;

-- Texto corto opcional: recortado, sin ".0" que deja Excel en los números, máx. 150 caracteres.
create or replace function public.ciclico_texto_maestro(p text)
returns text
language sql
immutable
as $$
  select nullif(left(regexp_replace(trim(coalesce(p, '')), '^([0-9]+)\.0+$', '\1'), 150), '');
$$;

-- 2 ------------------------------------------------------------------------------
create or replace function public.ciclico_maestro_json(m public.ciclico_maestro)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'descripcion', m.sku_desc, 'um', m.sku_um, 'factor', m.sku_fac,
    'precio', m.precio_unit, 'negocio', m.negocio, 'negocio_desc', m.negocio_desc, 'commodity', m.commodity
  );
$$;

create or replace function public.ciclico_maestro_auditar()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.ciclico_maestro_historial (sku_code, accion, despues, origen, usuario_nombre)
    values (new.sku_code, 'ALTA', public.ciclico_maestro_json(new), new.origen, new.updated_by_nombre);
    return new;
  elsif tg_op = 'UPDATE' then
    if (old.sku_desc, old.sku_um, old.sku_fac, old.precio_unit, old.negocio, old.negocio_desc, old.commodity)
       is distinct from
       (new.sku_desc, new.sku_um, new.sku_fac, new.precio_unit, new.negocio, new.negocio_desc, new.commodity) then
      insert into public.ciclico_maestro_historial (sku_code, accion, antes, despues, origen, usuario_nombre)
      values (new.sku_code, 'EDICION', public.ciclico_maestro_json(old), public.ciclico_maestro_json(new),
              new.origen, new.updated_by_nombre);
    end if;
    return new;
  else
    insert into public.ciclico_maestro_historial (sku_code, accion, antes, origen, usuario_nombre)
    values (old.sku_code, 'BAJA', public.ciclico_maestro_json(old), 'MANUAL', current_setting('ciclico.usuario_nombre', true));
    insert into public.registros_eliminados (tabla, registro_id) values ('ciclico_maestro', old.sku_code);
    return old;
  end if;
end;
$$;

-- 3 ------------------------------------------------------------------------------
-- La versión anterior (5 parámetros) se borra para que no haya dos funciones con el mismo nombre.
drop function if exists public.ciclico_guardar_sku(text, text, text, text, boolean);

create or replace function public.ciclico_guardar_sku(
  p_codigo       text,
  p_descripcion  text,
  p_um           text,
  p_factor       text,
  p_nuevo        boolean default false,
  p_precio       text default null,
  p_negocio      text default null,
  p_negocio_desc text default null,
  p_commodity    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u        record;
  v_cod    text := upper(trim(coalesce(p_codigo, '')));
  v_desc   text := trim(coalesce(p_descripcion, ''));
  v_um     text := nullif(upper(trim(coalesce(p_um, ''))), '');
  v_fac    numeric;
  v_precio numeric := public.ciclico_precio_maestro(p_precio);
  v_neg    text := public.ciclico_texto_maestro(p_negocio);
  v_negd   text := public.ciclico_texto_maestro(p_negocio_desc);
  v_com    text := public.ciclico_texto_maestro(p_commodity);
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede editar el maestro.'; end if;
  if v_cod = '' then raise exception 'El SKU es obligatorio.'; end if;
  if v_cod ~* '^[0-9.]+e\+?[0-9]+$' then raise exception 'El SKU % está en notación científica.', v_cod; end if;
  if v_desc = '' then raise exception 'La descripción es obligatoria.'; end if;
  if v_um is null then raise exception 'La UM es obligatoria.'; end if;
  v_fac := public.ciclico_factor_maestro(p_factor);
  if v_fac is null then raise exception 'El factor debe ser un número mayor a 0.'; end if;
  if trim(coalesce(p_precio, '')) <> '' and v_precio is null then
    raise exception 'El precio unitario debe ser un número igual o mayor a 0.';
  end if;

  if p_nuevo and exists (select 1 from public.ciclico_maestro where sku_code = v_cod) then
    raise exception 'El SKU % ya existe en el maestro. Edítelo desde la lista.', v_cod;
  end if;

  insert into public.ciclico_maestro (sku_code, sku_desc, sku_um, sku_fac, precio_unit, negocio, negocio_desc, commodity,
                                      origen, updated_by, updated_by_nombre)
  values (v_cod, v_desc, v_um, v_fac, v_precio, v_neg, v_negd, v_com, 'MANUAL', u.dni, u.nombre)
  on conflict (sku_code) do update
    set sku_desc     = excluded.sku_desc,
        sku_um       = excluded.sku_um,
        sku_fac      = excluded.sku_fac,
        precio_unit  = excluded.precio_unit,
        negocio      = excluded.negocio,
        negocio_desc = excluded.negocio_desc,
        commodity    = excluded.commodity,
        origen       = 'MANUAL',
        updated_by   = excluded.updated_by,
        updated_by_nombre = excluded.updated_by_nombre
    where (ciclico_maestro.sku_desc, ciclico_maestro.sku_um, ciclico_maestro.sku_fac, ciclico_maestro.precio_unit,
           ciclico_maestro.negocio, ciclico_maestro.negocio_desc, ciclico_maestro.commodity)
          is distinct from
          (excluded.sku_desc, excluded.sku_um, excluded.sku_fac, excluded.precio_unit,
           excluded.negocio, excluded.negocio_desc, excluded.commodity);

  return jsonb_build_object('sku_code', v_cod);
end;
$$;

-- 4 ------------------------------------------------------------------------------
-- p_filas: [{ codigo, descripcion, um, factor, precio, negocio, negocio_desc, commodity }]
-- Cualquier campo opcional vacío en el Excel → se conserva el valor que ya tenía el SKU.
-- Solo se tocan los SKU que realmente cambian. Un precio negativo o que no es número invalida la fila.
-- Precio 0 es válido (y se guarda 0, no "vacío").
create or replace function public.ciclico_cargar_maestro(p_filas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u        record;
  r        jsonb;
  v_cod    text;
  v_desc   text;
  v_um     text;
  v_fac    numeric;
  v_precio numeric;
  v_neg    text;
  v_negd   text;
  v_com    text;
  v_prev   public.ciclico_maestro;
  v_nuev   int := 0;
  v_act    int := 0;
  v_igual  int := 0;
  v_inval  int := 0;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede cargar el maestro.'; end if;

  for r in select value from jsonb_array_elements(coalesce(p_filas, '[]'::jsonb)) loop
    v_cod  := upper(trim(coalesce(r->>'codigo', '')));
    v_desc := trim(coalesce(r->>'descripcion', ''));
    v_precio := public.ciclico_precio_maestro(r->>'precio');
    if v_cod = '' or v_desc = '' or v_cod ~* '^[0-9.]+e\+?[0-9]+$'
       or (trim(coalesce(r->>'precio', '')) <> '' and v_precio is null) then
      v_inval := v_inval + 1;
      continue;
    end if;
    v_um   := nullif(upper(trim(coalesce(r->>'um', ''))), '');
    v_fac  := public.ciclico_factor_maestro(r->>'factor');
    v_neg  := public.ciclico_texto_maestro(r->>'negocio');
    v_negd := public.ciclico_texto_maestro(r->>'negocio_desc');
    v_com  := public.ciclico_texto_maestro(r->>'commodity');

    select * into v_prev from public.ciclico_maestro where sku_code = v_cod;
    if not found then
      insert into public.ciclico_maestro (sku_code, sku_desc, sku_um, sku_fac, precio_unit, negocio, negocio_desc, commodity,
                                          origen, updated_by, updated_by_nombre)
      values (v_cod, v_desc, v_um, v_fac, v_precio, v_neg, v_negd, v_com, 'EXCEL', u.dni, u.nombre);
      v_nuev := v_nuev + 1;
    elsif (v_prev.sku_desc, v_prev.sku_um, v_prev.sku_fac, v_prev.precio_unit, v_prev.negocio, v_prev.negocio_desc, v_prev.commodity)
          is distinct from
          (v_desc, coalesce(v_um, v_prev.sku_um), coalesce(v_fac, v_prev.sku_fac), coalesce(v_precio, v_prev.precio_unit),
           coalesce(v_neg, v_prev.negocio), coalesce(v_negd, v_prev.negocio_desc), coalesce(v_com, v_prev.commodity)) then
      update public.ciclico_maestro
         set sku_desc     = v_desc,
             sku_um       = coalesce(v_um, sku_um),
             sku_fac      = coalesce(v_fac, sku_fac),
             precio_unit  = coalesce(v_precio, precio_unit),
             negocio      = coalesce(v_neg, negocio),
             negocio_desc = coalesce(v_negd, negocio_desc),
             commodity    = coalesce(v_com, commodity),
             origen       = 'EXCEL',
             updated_by   = u.dni,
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

grant execute on function public.ciclico_guardar_sku(text, text, text, text, boolean, text, text, text, text) to authenticated;
grant execute on function public.ciclico_cargar_maestro(jsonb) to authenticated;

-- 5 ------------------------------------------------------------------------------
-- Tiempo real: el Dashboard recibe cada cambio del maestro como evento y corrige el precio en
-- memoria, sin volver a descargar los miles de SKU.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'ciclico_maestro'
  ) then
    alter publication supabase_realtime add table public.ciclico_maestro;
  end if;
end;
$$;

-- Que PostgREST vea las columnas y funciones nuevas de inmediato
notify pgrst, 'reload schema';
