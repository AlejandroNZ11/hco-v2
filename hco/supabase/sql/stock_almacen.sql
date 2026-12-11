-- =================================================================================
-- STOCK DEL ALMACÉN (Almacén 3D → actividad "Stock")
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
-- Requiere haber corrido antes conteo_ciclico.sql (empleados / ciclico_es_admin / ciclico_maestro)
-- y ciclico_maestro_precio.sql (precio_unit, negocio, negocio_desc, commodity).
--
--   1. stock_almacen         → foto del stock (una fila por SKU + lote + ubicación + vencimiento)
--   2. stock_almacen_cargas  → historial de cargas (archivo, filas, quién y cuándo)
--   3. stock_almacen_cargar  → reemplaza TODO el stock con el CSV nuevo en una sola transacción
--                              y completa UM, factor, precio, negocio y commodity desde ciclico_maestro
--
-- Poka-yokes en la base:
--   · Solo ADMIN / SUPERVISOR / SUPERADMIN pueden cargar.
--   · Cantidad nunca negativa, SKU y ubicación nunca vacíos.
--   · La carga es todo o nada: si algo falla, el stock anterior queda intacto.
--   · No se acepta una carga vacía (borraría el stock por error).
-- =================================================================================

-- 1 ------------------------------------------------------------------------------
create table if not exists public.stock_almacen (
  id              bigint generated always as identity primary key,
  sku             text    not null check (length(trim(sku)) > 0),
  descripcion     text,
  batch           text    not null default '',
  location        text    not null check (length(trim(location)) > 0), -- con guiones: 01-001-1, P5-001-3, R05-28-2
  location_csv    text,                                                -- tal cual vino en el CSV: 010011
  qty_on_hand     numeric not null default 0 check (qty_on_hand >= 0),
  expiry_date     date,
  last_move_date  date,
  received_date   date,
  -- del maestro (ciclico_maestro) al momento de la carga
  um              text,
  sku_fac         numeric,
  precio_unit     numeric,
  negocio         text,
  negocio_desc    text,
  commodity       text,
  en_maestro      boolean not null default false,
  carga_id        bigint,
  cargado_en      timestamptz not null default now()
);

create index if not exists idx_stock_almacen_sku      on public.stock_almacen (sku);
create index if not exists idx_stock_almacen_location on public.stock_almacen (location);
create index if not exists idx_stock_almacen_expiry   on public.stock_almacen (expiry_date);

-- 2 ------------------------------------------------------------------------------
create table if not exists public.stock_almacen_cargas (
  id              bigint generated always as identity primary key,
  archivo         text,
  filas_csv       integer,
  filas           integer,
  skus            integer,
  sin_maestro     integer,
  unidades        numeric,
  usuario_nombre  text,
  cargado_por     uuid,
  cargado_en      timestamptz not null default now()
);

-- Seguridad: todos los usuarios con sesión pueden VER; nadie escribe directo (solo con la función)
alter table public.stock_almacen        enable row level security;
alter table public.stock_almacen_cargas enable row level security;

drop policy if exists "stock_almacen_select" on public.stock_almacen;
create policy "stock_almacen_select" on public.stock_almacen
  for select to authenticated using (true);

drop policy if exists "stock_almacen_cargas_select" on public.stock_almacen_cargas;
create policy "stock_almacen_cargas_select" on public.stock_almacen_cargas
  for select to authenticated using (true);

-- 3 ------------------------------------------------------------------------------
-- p_filas: arreglo JSON con { sku, desc, batch, loc, loc_csv, qty, exp, mov, rec }
--          (fechas en formato ISO yyyy-mm-dd o null; ya transformadas en la web)
-- Devuelve el resumen de la carga.
create or replace function public.stock_almacen_cargar(p_filas jsonb, p_archivo text default null, p_filas_csv integer default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_carga   bigint;
  v_nombre  text;
  v_res     jsonb;
begin
  if not public.ciclico_es_admin() then
    raise exception 'Solo administradores y supervisores pueden cargar el stock.';
  end if;
  if p_filas is null or jsonb_typeof(p_filas) <> 'array' or jsonb_array_length(p_filas) = 0 then
    raise exception 'El archivo no trae filas de stock: no se reemplazó nada.';
  end if;

  select coalesce(nullif(trim(e.nombre), ''), e.usuario, 'Usuario') into v_nombre
  from public.empleados e where e.id = auth.uid();

  insert into public.stock_almacen_cargas (archivo, filas_csv, cargado_por, usuario_nombre)
  values (p_archivo, p_filas_csv, auth.uid(), v_nombre)
  returning id into v_carga;

  delete from public.stock_almacen where true;

  insert into public.stock_almacen (
    sku, descripcion, batch, location, location_csv, qty_on_hand,
    expiry_date, last_move_date, received_date,
    um, sku_fac, precio_unit, negocio, negocio_desc, commodity, en_maestro, carga_id
  )
  with maestro as (
    select sku_code, ltrim(sku_code, '0') as k, sku_um, sku_fac, precio_unit, negocio, negocio_desc, commodity
    from public.ciclico_maestro
  ),
  sin_ceros as (
    select distinct on (k) * from maestro order by k, sku_code
  )
  select
    f.sku, f.descr, f.batch, f.loc, f.loc_csv, f.qty,
    f.exp, f.mov, f.rec,
    m.sku_um, m.sku_fac, m.precio_unit, m.negocio, m.negocio_desc, m.commodity, m.sku_code is not null, v_carga
  from (
    select
      trim(x->>'sku')                          as sku,
      nullif(trim(x->>'desc'), '')             as descr,
      coalesce(trim(x->>'batch'), '')          as batch,
      upper(trim(x->>'loc'))                   as loc,
      nullif(trim(x->>'loc_csv'), '')          as loc_csv,
      greatest(coalesce((x->>'qty')::numeric, 0), 0) as qty,
      nullif(x->>'exp', '')::date              as exp,
      nullif(x->>'mov', '')::date              as mov,
      nullif(x->>'rec', '')::date              as rec
    from jsonb_array_elements(p_filas) x
  ) f
  -- match con el maestro: primero el código exacto; si no, sin ceros a la izquierda (0000000039 = 39)
  left join maestro m1 on m1.sku_code = f.sku
  left join sin_ceros m2 on m2.k = ltrim(f.sku, '0')
  -- si hay match exacto se usa ese; si no, el de sin ceros
  cross join lateral (
    select
      case when m1.sku_code is not null then m1.sku_code    else m2.sku_code    end as sku_code,
      case when m1.sku_code is not null then m1.sku_um      else m2.sku_um      end as sku_um,
      case when m1.sku_code is not null then m1.sku_fac     else m2.sku_fac     end as sku_fac,
      case when m1.sku_code is not null then m1.precio_unit else m2.precio_unit end as precio_unit,
      case when m1.sku_code is not null then m1.negocio     else m2.negocio     end as negocio,
      case when m1.sku_code is not null then m1.negocio_desc else m2.negocio_desc end as negocio_desc,
      case when m1.sku_code is not null then m1.commodity   else m2.commodity   end as commodity
  ) m;

  select jsonb_build_object(
    'carga_id', v_carga,
    'filas', count(*),
    'skus', count(distinct sku),
    'sin_maestro', count(distinct sku) filter (where not en_maestro),
    'unidades', coalesce(sum(qty_on_hand), 0)
  ) into v_res
  from public.stock_almacen;

  update public.stock_almacen_cargas
     set filas = (v_res->>'filas')::int,
         skus = (v_res->>'skus')::int,
         sin_maestro = (v_res->>'sin_maestro')::int,
         unidades = (v_res->>'unidades')::numeric
   where id = v_carga;

  return v_res;
end;
$$;

revoke all on function public.stock_almacen_cargar(jsonb, text, integer) from public, anon;
grant execute on function public.stock_almacen_cargar(jsonb, text, integer) to authenticated;

-- 4 ------------------------------------------------------------------------------
-- Tiempo real: SOLO la tabla de cargas (1 fila por CSV). Cuando alguien sube un CSV, cada equipo
-- recibe ese evento pequeño y recién ahí descarga el stock nuevo una vez (lo guarda en el equipo).
-- La tabla grande stock_almacen NO va en tiempo real (serían miles de eventos y mucho egress).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'stock_almacen_cargas'
  ) then
    alter publication supabase_realtime add table public.stock_almacen_cargas;
  end if;
end;
$$;

-- Para que la web vea la función nueva sin esperar
notify pgrst, 'reload schema';
