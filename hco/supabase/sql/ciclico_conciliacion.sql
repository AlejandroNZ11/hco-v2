-- =================================================================================
-- CONTEO CÍCLICO · Conciliación de stock (WMS y AS400)
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
-- Requiere haber corrido antes conteo_ciclico.sql.
--
-- La conciliación WMS no necesita tablas nuevas: lee ciclico_lineas (sistema = sku_qty).
-- La conciliación AS400 usa el stock que se sube por Excel:
--   ciclico_as400 → 1 fila por fecha de descarga + SKU + bodega.
--   Subir otra vez un archivo con una fecha de descarga que ya existe REEMPLAZA todo lo de
--   esa fecha (se borra lo anterior y queda solo el archivo nuevo), en una sola transacción.
-- Solo ADMIN / SUPERVISOR / SUPERADMIN pueden leerla, cargarla o borrarla.
-- =================================================================================

create table if not exists public.ciclico_as400 (
  id                 bigint generated always as identity primary key,
  fecha_descarga     date    not null,
  sku_code           text    not null,
  sku_desc           text,
  sku_um             text,
  sku_fac            numeric,
  stock              numeric not null,
  bodega             text    not null,
  bodega_desc        text,
  valor_unit         numeric,
  valor_total        numeric,
  cargado_por        text,
  cargado_por_nombre text,
  cargado_en         timestamptz not null default now(),
  constraint ciclico_as400_unica unique (fecha_descarga, sku_code, bodega),
  constraint ciclico_as400_bodega check (bodega in ('PRINCIPAL', '72', '61', '99', '36', '79', '96'))
);
create index if not exists idx_ciclico_as400_fecha on public.ciclico_as400 (fecha_descarga, sku_code);

alter table public.ciclico_as400 enable row level security;
drop policy if exists "ciclico_as400_select_admin" on public.ciclico_as400;
create policy "ciclico_as400_select_admin" on public.ciclico_as400
  for select to authenticated using (public.ciclico_es_admin());

-- Número del Excel: acepta negativos y decimales con punto. Devuelve null si no se puede leer.
create or replace function public.ciclico_num_signo(p text)
returns numeric
language plpgsql
immutable
as $$
declare
  v text := trim(coalesce(p, ''));
begin
  if v = '' then return null; end if;
  if v !~ '^-?[0-9]+(\.[0-9]+)?$' then return null; end if;
  return v::numeric;
end;
$$;

-- p_filas: [{ fecha (AAAA-MM-DD), codigo, descripcion, um, factor, stock, bodega, bodega_desc, valor_unit, valor_total }]
-- Todas las filas del archivo llegan en UNA llamada: primero se borran las fechas de descarga
-- que trae el archivo y luego se insertan las filas nuevas. Si algo falla, no cambia nada.
create or replace function public.ciclico_cargar_as400(p_filas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u        record;
  r        jsonb;
  v_fecha  date;
  v_cod    text;
  v_bod    text;
  v_stock  numeric;
  v_ins    int := 0;
  v_omit   int := 0;
  v_inval  int := 0;
  v_reemp  int := 0;
  v_fechas date[];
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede cargar el stock AS400.'; end if;
  if jsonb_typeof(p_filas) <> 'array' or jsonb_array_length(p_filas) = 0 then
    raise exception 'No se recibieron filas para cargar.';
  end if;

  -- Fechas de descarga del archivo (solo las que se pueden leer)
  select coalesce(array_agg(distinct d), '{}') into v_fechas
  from (
    select case when value->>'fecha' ~ '^\d{4}-\d{2}-\d{2}$' then (value->>'fecha')::date end as d
    from jsonb_array_elements(p_filas)
  ) x
  where d is not null;

  delete from public.ciclico_as400 where fecha_descarga = any (v_fechas);
  get diagnostics v_reemp = row_count;

  for r in select value from jsonb_array_elements(p_filas) loop
    begin
      v_fecha := (r->>'fecha')::date;
    exception when others then
      v_fecha := null;
    end;
    v_cod   := upper(trim(coalesce(r->>'codigo', '')));
    v_bod   := upper(trim(coalesce(r->>'bodega', '')));
    v_stock := public.ciclico_num_signo(r->>'stock');
    if v_fecha is null or v_cod = '' or v_stock is null
       or v_bod not in ('PRINCIPAL', '72', '61', '99', '36', '79', '96') then
      v_inval := v_inval + 1;
      continue;
    end if;

    insert into public.ciclico_as400 (
      fecha_descarga, sku_code, sku_desc, sku_um, sku_fac, stock, bodega, bodega_desc,
      valor_unit, valor_total, cargado_por, cargado_por_nombre
    ) values (
      v_fecha, v_cod, nullif(trim(r->>'descripcion'), ''), nullif(upper(trim(r->>'um')), ''),
      public.ciclico_num_signo(r->>'factor'), v_stock, v_bod, nullif(trim(r->>'bodega_desc'), ''),
      public.ciclico_num_signo(r->>'valor_unit'), public.ciclico_num_signo(r->>'valor_total'),
      u.dni, u.nombre
    )
    on conflict (fecha_descarga, sku_code, bodega) do nothing;

    if found then v_ins := v_ins + 1; else v_omit := v_omit + 1; end if;
  end loop;

  return jsonb_build_object('insertadas', v_ins, 'omitidas', v_omit, 'invalidas', v_inval,
                            'reemplazadas', v_reemp, 'fechas', to_jsonb(v_fechas));
end;
$$;

-- Borra toda la carga AS400 de una fecha de descarga (por si se subió mal).
create or replace function public.ciclico_eliminar_as400(p_fecha date)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u   record;
  v_n int;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede borrar el stock AS400.'; end if;
  delete from public.ciclico_as400 where fecha_descarga = p_fecha;
  get diagnostics v_n = row_count;
  return jsonb_build_object('eliminadas', v_n);
end;
$$;

grant execute on function public.ciclico_cargar_as400(jsonb) to authenticated;
grant execute on function public.ciclico_eliminar_as400(date) to authenticated;

-- Tiempo real: la conciliación AS400 se actualiza sola cuando otro administrador sube o borra
-- una carga (ciclico_lineas y ciclico_fichas ya están publicadas en conteo_ciclico.sql).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'ciclico_as400'
  ) then
    alter publication supabase_realtime add table public.ciclico_as400;
  end if;
end;
$$;
