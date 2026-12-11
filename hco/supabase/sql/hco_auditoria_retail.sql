-- =====================================================================================
-- AUDITORÍA RETAIL → HCO-v2  (migrado desde el proyecto Supabase propio de Auditoria Retail)
-- =====================================================================================
-- Cómo usarlo: Supabase Dashboard del proyecto de HCO → SQL Editor → pegar todo → Run.
-- Se puede correr varias veces.
--
-- Nombres (HCO ya tiene "clientes", por eso todo lleva prefijo/sufijo retail):
--   clientes        → retail_clientes          query_uploads → retail_query_uploads
--   bd_config       → retail_config            query_items   → retail_query_items
--   bd_estados      → retail_estados           conteo_lotes  → retail_conteo_lotes
--   bd_um           → retail_um                conteo_items  → retail_conteo_items
--   maestra_sku     → retail_maestra_sku       reporte_items → retail_reporte_items
--   auditoria_logs  → retail_logs              vw_estado_cliente → vw_retail_estado_cliente
--   procesar_cliente → retail_procesar_cliente   obtener_clientes_retail → retail_obtener_clientes
--
-- Usuarios: tabla empleados de HCO (empleados.id = auth.uid()).
--   auditor_email / cargado_por_email / finalizado_por_email → *_id uuid + *_nombre text
--
-- Auditoría en TODAS las tablas, mismo formato que empleados:
--   usuario_registra text, fecha_registra timestamp,
--   usuario_actualiza text, fecha_actualiza timestamp
--   (+ usuario_registra_id / usuario_actualiza_id uuid → empleados.id)
--   Horas = hora de Lima sin zona: (now() at time zone 'America/Lima').
--   Las llena el trigger retail_auditar con el usuario de la sesión: el navegador NO las manda.
-- =====================================================================================


-- -------------------------------------------------------------------------------------
-- 0. Utilidades
-- -------------------------------------------------------------------------------------
create or replace function public.retail_ahora()
returns timestamp
language sql
stable
as $$ select (now() at time zone 'America/Lima') $$;

-- Texto → numeric sin reventar (reemplaza a num_safe del proyecto viejo)
create or replace function public.retail_num_safe(p text)
returns numeric
language plpgsql
immutable
as $$
begin
  if p is null or btrim(p) = '' then
    return null;
  end if;
  return replace(btrim(p), ',', '.')::numeric;
exception when others then
  return null;
end;
$$;

create or replace function public.retail_auditar()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_nombre text;
begin
  if v_uid is not null then
    select e.nombre into v_nombre from public.empleados e where e.id = v_uid;
  end if;

  if tg_op = 'INSERT' then
    new.usuario_registra_id := coalesce(v_uid, new.usuario_registra_id);
    new.usuario_registra    := coalesce(v_nombre, new.usuario_registra);
    new.fecha_registra      := coalesce(new.fecha_registra, public.retail_ahora());
  end if;

  new.usuario_actualiza_id := coalesce(v_uid, new.usuario_actualiza_id);
  new.usuario_actualiza    := coalesce(v_nombre, new.usuario_actualiza);
  new.fecha_actualiza      := public.retail_ahora();
  return new;
end;
$$;

-- ¿Puede editar catálogos (clientes, maestra SKU, UM...)? Igual que el módulo original:
-- SUPERADMIN, ADMIN y SUPERVISOR.
create or replace function public.retail_es_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select upper(trim(rol)) in ('SUPERADMIN', 'ADMIN', 'SUPERVISOR')
       from public.empleados where id = auth.uid()),
    false
  );
$$;

-- Cargar QUERY: ADMIN del área OUTBOUND (SUPERADMIN siempre).
create or replace function public.retail_puede_cargar_query()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select upper(trim(e.rol)) = 'SUPERADMIN'
         or (upper(trim(e.rol)) = 'ADMIN' and upper(coalesce(a.nombre, '')) like '%OUTBOUND%')
       from public.empleados e
       left join public.areas a on a.id = e.area_id
      where e.id = auth.uid()),
    false
  );
$$;


-- -------------------------------------------------------------------------------------
-- 1. Tablas
--    Bloque de auditoría al final de cada una:
--      usuario_registra_id, usuario_registra, fecha_registra,
--      usuario_actualiza_id, usuario_actualiza, fecha_actualiza
-- -------------------------------------------------------------------------------------

create table if not exists public.retail_config (
  id                    bigint generated always as identity primary key,
  clave                 text not null unique,
  valor                 text,
  usuario_registra_id   uuid references public.empleados (id) on delete set null,
  usuario_registra      text,
  fecha_registra        timestamp not null default public.retail_ahora(),
  usuario_actualiza_id  uuid references public.empleados (id) on delete set null,
  usuario_actualiza     text,
  fecha_actualiza       timestamp not null default public.retail_ahora()
);

create table if not exists public.retail_estados (
  id                    bigint generated always as identity primary key,
  clave                 text not null unique,
  nombre                text not null,
  color_hex             text,
  orden                 integer not null default 0,
  usuario_registra_id   uuid references public.empleados (id) on delete set null,
  usuario_registra      text,
  fecha_registra        timestamp not null default public.retail_ahora(),
  usuario_actualiza_id  uuid references public.empleados (id) on delete set null,
  usuario_actualiza     text,
  fecha_actualiza       timestamp not null default public.retail_ahora()
);

create table if not exists public.retail_um (
  id                    bigint generated always as identity primary key,
  tipo_um               text,                 -- N1 / N2
  um                    text not null,
  orden                 integer not null default 0,
  usuario_registra_id   uuid references public.empleados (id) on delete set null,
  usuario_registra      text,
  fecha_registra        timestamp not null default public.retail_ahora(),
  usuario_actualiza_id  uuid references public.empleados (id) on delete set null,
  usuario_actualiza     text,
  fecha_actualiza       timestamp not null default public.retail_ahora()
);

create table if not exists public.retail_clientes (
  id                    uuid primary key default gen_random_uuid(),
  codigo                text not null unique,
  nombre                text not null,
  logo_url              text,
  activo                boolean not null default true,
  orden                 integer not null default 0,
  usuario_registra_id   uuid references public.empleados (id) on delete set null,
  usuario_registra      text,
  fecha_registra        timestamp not null default public.retail_ahora(),
  usuario_actualiza_id  uuid references public.empleados (id) on delete set null,
  usuario_actualiza     text,
  fecha_actualiza       timestamp not null default public.retail_ahora()
);

create table if not exists public.retail_maestra_sku (
  id                    bigint generated always as identity primary key,
  stock_number          text not null,
  descripcion           text,
  unid_medida           text,
  ean_13                text,
  valor_ean_13          text,
  inner_code            text,
  valor_inner           text,
  ean_14                text,
  valor_ean_14          text,
  valor_fisico          text,
  usuario_registra_id   uuid references public.empleados (id) on delete set null,
  usuario_registra      text,
  fecha_registra        timestamp not null default public.retail_ahora(),
  usuario_actualiza_id  uuid references public.empleados (id) on delete set null,
  usuario_actualiza     text,
  fecha_actualiza       timestamp not null default public.retail_ahora()
);
create index if not exists idx_retail_maestra_stock on public.retail_maestra_sku (btrim(stock_number));

create table if not exists public.retail_query_uploads (
  id                    uuid primary key default gen_random_uuid(),
  client_id             uuid not null references public.retail_clientes (id) on delete cascade,
  archivo_nombre        text,
  estado                text,
  activo                boolean not null default true,
  usuario_registra_id   uuid references public.empleados (id) on delete set null,   -- antes cargado_por_email
  usuario_registra      text,
  fecha_registra        timestamp not null default public.retail_ahora(),
  usuario_actualiza_id  uuid references public.empleados (id) on delete set null,
  usuario_actualiza     text,
  fecha_actualiza       timestamp not null default public.retail_ahora()
);
create index if not exists idx_retail_qu_cliente on public.retail_query_uploads (client_id, activo);

create table if not exists public.retail_query_items (
  id                    bigint generated always as identity primary key,
  upload_id             uuid references public.retail_query_uploads (id) on delete cascade,
  client_id             uuid not null references public.retail_clientes (id) on delete cascade,
  fila_excel            integer,
  sku                   text,
  descripcion           text,
  um                    text,
  cantidad              numeric,
  columna_e             text,
  usuario_registra_id   uuid references public.empleados (id) on delete set null,
  usuario_registra      text,
  fecha_registra        timestamp not null default public.retail_ahora(),
  usuario_actualiza_id  uuid references public.empleados (id) on delete set null,
  usuario_actualiza     text,
  fecha_actualiza       timestamp not null default public.retail_ahora()
);
create index if not exists idx_retail_qi_cliente on public.retail_query_items (client_id, upload_id);

create table if not exists public.retail_conteo_lotes (
  id                    uuid primary key default gen_random_uuid(),
  client_id             uuid not null references public.retail_clientes (id) on delete cascade,
  auditor_id            uuid references public.empleados (id) on delete set null,   -- antes auditor_email
  auditor_nombre        text,
  estado                text not null default 'ABIERTO',                           -- ABIERTO / CERRADO
  finalizado_at         timestamp,
  finalizado_por_id     uuid references public.empleados (id) on delete set null,   -- antes finalizado_por_email
  finalizado_por_nombre text,
  usuario_registra_id   uuid references public.empleados (id) on delete set null,
  usuario_registra      text,
  fecha_registra        timestamp not null default public.retail_ahora(),
  usuario_actualiza_id  uuid references public.empleados (id) on delete set null,
  usuario_actualiza     text,
  fecha_actualiza       timestamp not null default public.retail_ahora()
);
create index if not exists idx_retail_cl_cliente on public.retail_conteo_lotes (client_id, auditor_id, estado);
-- Un solo lote ABIERTO por auditor y cliente (aunque cuente desde dos celulares a la vez)
create unique index if not exists ux_retail_lote_abierto
  on public.retail_conteo_lotes (client_id, auditor_id) where estado = 'ABIERTO';

create table if not exists public.retail_conteo_items (
  id                    bigint generated always as identity primary key,
  uuid                  uuid not null default gen_random_uuid() unique,  -- lo genera el celular: reintentar sin internet no duplica
  conteo_lote_id       uuid references public.retail_conteo_lotes (id) on delete cascade,
  client_id             uuid not null references public.retail_clientes (id) on delete cascade,
  auditor_id            uuid references public.empleados (id) on delete set null,   -- antes auditor_email
  auditor_nombre        text,
  tienda                text,
  bulto                 text,
  ean                   text,
  cantidad              numeric,
  estado                text,                                                      -- OK / NOOK / VACIO
  reporte_item_id       bigint,
  observacion           text,
  usuario_registra_id   uuid references public.empleados (id) on delete set null,
  usuario_registra      text,
  fecha_registra        timestamp not null default public.retail_ahora(),
  usuario_actualiza_id  uuid references public.empleados (id) on delete set null,
  usuario_actualiza     text,
  fecha_actualiza       timestamp not null default public.retail_ahora()
);
create index if not exists idx_retail_ci_cliente on public.retail_conteo_items (client_id, auditor_id);
create index if not exists idx_retail_ci_lote    on public.retail_conteo_items (conteo_lote_id);

create table if not exists public.retail_reporte_items (
  id                    bigint generated always as identity primary key,
  client_id             uuid not null references public.retail_clientes (id) on delete cascade,
  upload_id             uuid references public.retail_query_uploads (id) on delete set null,
  nro                   integer,
  columna_b             text,
  sku                   text,
  descripcion           text,
  um                    text,
  cantidad              numeric,
  ean_13                text,
  valor_ean_13          numeric,
  inner_code            text,
  valor_inner           numeric,
  ean_14                text,
  valor_ean_14          numeric,
  um_min                text,
  plan                  numeric,
  "real"                numeric,
  ubicacion             text,
  diferencia            numeric,
  comentario            text,
  comentario_2          text,
  usuario_registra_id   uuid references public.empleados (id) on delete set null,
  usuario_registra      text,
  fecha_registra        timestamp not null default public.retail_ahora(),
  usuario_actualiza_id  uuid references public.empleados (id) on delete set null,
  usuario_actualiza     text,
  fecha_actualiza       timestamp not null default public.retail_ahora()
);
create index if not exists idx_retail_ri_cliente on public.retail_reporte_items (client_id, upload_id, nro);
create index if not exists idx_retail_ri_ean14   on public.retail_reporte_items (client_id, btrim(ean_14));
create index if not exists idx_retail_ri_inner   on public.retail_reporte_items (client_id, btrim(inner_code));
create index if not exists idx_retail_ri_ean13   on public.retail_reporte_items (client_id, btrim(ean_13));

create table if not exists public.retail_logs (
  id                    bigint generated always as identity primary key,
  modulo                text not null,
  accion                text not null,
  usuario_id            uuid references public.empleados (id) on delete set null,
  usuario               text,                                                      -- nombre
  fecha                 timestamp not null default public.retail_ahora()
);
create index if not exists idx_retail_logs_modulo on public.retail_logs (modulo, fecha desc);


-- -------------------------------------------------------------------------------------
-- 2. Triggers de auditoría
-- -------------------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'retail_config', 'retail_estados', 'retail_um', 'retail_clientes', 'retail_maestra_sku',
    'retail_query_uploads', 'retail_query_items', 'retail_conteo_lotes', 'retail_conteo_items',
    'retail_reporte_items'
  ]
  loop
    execute format('drop trigger if exists trg_%1$s_auditar on public.%1$I', t);
    execute format(
      'create trigger trg_%1$s_auditar before insert or update on public.%1$I
         for each row execute function public.retail_auditar()', t);
  end loop;
end;
$$;

-- Lotes / conteo: el auditor sale de la sesión si el navegador no lo manda
create or replace function public.retail_auditor_sesion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.auditor_id is null then
    new.auditor_id := auth.uid();
  end if;
  if new.auditor_nombre is null and new.auditor_id is not null then
    select e.nombre into new.auditor_nombre from public.empleados e where e.id = new.auditor_id;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_retail_conteo_lotes_auditor on public.retail_conteo_lotes;
create trigger trg_retail_conteo_lotes_auditor before insert on public.retail_conteo_lotes
  for each row execute function public.retail_auditor_sesion();
-- Línea de conteo: auditor de la sesión + su lote ABIERTO (se crea solo si no hay).
-- Así el celular solo manda tienda/bulto/ean/cantidad y funciona igual sin internet.
create or replace function public.retail_conteo_item_sesion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.auditor_id is null then
    new.auditor_id := auth.uid();
  end if;
  if new.auditor_nombre is null and new.auditor_id is not null then
    select e.nombre into new.auditor_nombre from public.empleados e where e.id = new.auditor_id;
  end if;
  -- upsert de una línea que ya existe: termina en UPDATE, no se toca el lote
  if exists (select 1 from public.retail_conteo_items i where i.uuid = new.uuid) then
    return new;
  end if;
  if new.conteo_lote_id is null then
    select l.id into new.conteo_lote_id
      from public.retail_conteo_lotes l
     where l.client_id = new.client_id and l.auditor_id = new.auditor_id and l.estado = 'ABIERTO'
     limit 1;
    if new.conteo_lote_id is null then
      insert into public.retail_conteo_lotes (client_id, auditor_id, auditor_nombre, estado)
      values (new.client_id, new.auditor_id, new.auditor_nombre, 'ABIERTO')
      on conflict do nothing
      returning id into new.conteo_lote_id;
      if new.conteo_lote_id is null then  -- otro celular lo creó en el mismo instante
        select l.id into new.conteo_lote_id
          from public.retail_conteo_lotes l
         where l.client_id = new.client_id and l.auditor_id = new.auditor_id and l.estado = 'ABIERTO'
         limit 1;
      end if;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_retail_conteo_items_auditor on public.retail_conteo_items;
create trigger trg_retail_conteo_items_auditor before insert on public.retail_conteo_items
  for each row execute function public.retail_conteo_item_sesion();

-- Log: usuario siempre desde la sesión
create or replace function public.retail_logs_usuario()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.usuario_id := coalesce(auth.uid(), new.usuario_id);
  if new.usuario_id is not null then
    select e.nombre into new.usuario from public.empleados e where e.id = new.usuario_id;
  end if;
  new.fecha := public.retail_ahora();
  return new;
end;
$$;
drop trigger if exists trg_retail_logs_usuario on public.retail_logs;
create trigger trg_retail_logs_usuario before insert on public.retail_logs
  for each row execute function public.retail_logs_usuario();


-- -------------------------------------------------------------------------------------
-- 3. Vista de estado por cliente (igual a vw_estado_cliente original)
-- -------------------------------------------------------------------------------------
create or replace view public.vw_retail_estado_cliente
with (security_invoker = true) as
with base as (
  select
    c.id, c.codigo, c.nombre, c.logo_url, c.orden,
    exists (
      select 1 from public.retail_query_uploads qu
       where qu.client_id = c.id and qu.activo = true
         and exists (select 1 from public.retail_query_items qi where qi.upload_id = qu.id)
    ) as query_cargado,
    exists (
      select 1 from public.retail_conteo_lotes cl
       where cl.client_id = c.id and cl.estado = 'CERRADO'
    ) as conteo_cargado
  from public.retail_clientes c
  where c.activo = true
)
select
  b.id as client_id,
  b.codigo,
  b.nombre,
  b.logo_url,
  b.orden,
  b.query_cargado,
  b.conteo_cargado,
  (select count(distinct ci.auditor_id)
     from public.retail_conteo_items ci
    where ci.client_id = b.id)                                       as conteos_guardados,
  (select count(distinct ci.auditor_id)
     from public.retail_conteo_items ci
     join public.retail_conteo_lotes cl on cl.id = ci.conteo_lote_id
    where ci.client_id = b.id and cl.estado = 'CERRADO')             as conteos_consolidados,
  (select count(*) from public.retail_conteo_items ci
    where ci.client_id = b.id)                                       as lineas_conteo,
  (b.query_cargado and b.conteo_cargado)                             as puede_procesar
from base b;


-- -------------------------------------------------------------------------------------
-- 4. Funciones
-- -------------------------------------------------------------------------------------
create or replace function public.retail_obtener_clientes()
returns table (id uuid, codigo text, nombre text, logo_url text, orden integer)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.codigo, c.nombre, c.logo_url, c.orden
    from public.retail_clientes c
   where c.activo = true
   order by c.orden;
$$;

-- Genera el reporte (QUERY activo + maestra) y cruza los conteos. Misma lógica que el original.
create or replace function public.retail_procesar_cliente(p_codigo_cliente text)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_client_id    uuid;
  v_upload_id    uuid;
  v_report_count integer := 0;
  v_conteo_count integer := 0;
  v_nook_count   integer := 0;
  v_coment       jsonb;
begin
  if auth.uid() is null then
    raise exception 'Sesión no válida';
  end if;

  select id into v_client_id
    from public.retail_clientes
   where upper(codigo) = upper(p_codigo_cliente) and activo = true
   limit 1;

  if v_client_id is null then
    raise exception 'No existe cliente activo con código: %', p_codigo_cliente;
  end if;

  select id into v_upload_id
    from public.retail_query_uploads
   where client_id = v_client_id and activo = true
   order by fecha_registra desc
   limit 1;

  if v_upload_id is null then
    raise exception 'No existe QUERY activo para el cliente: %', p_codigo_cliente;
  end if;

  -- Comentarios ya escritos por SKU: se conservan al volver a procesar
  select jsonb_object_agg(btrim(sku), comentario) into v_coment
    from public.retail_reporte_items
   where client_id = v_client_id
     and btrim(coalesce(sku, '')) <> '' and btrim(coalesce(comentario, '')) <> '';

  delete from public.retail_reporte_items
   where client_id = v_client_id and upload_id = v_upload_id;

  insert into public.retail_reporte_items (
    client_id, upload_id, nro, columna_b, sku, descripcion, um, cantidad,
    ean_13, valor_ean_13, inner_code, valor_inner, ean_14, valor_ean_14,
    um_min, plan, "real", ubicacion, diferencia
  )
  with query_agrupado as (
    select
      min(fila_excel) as fila_min,
      btrim(sku) as sku,
      (array_agg(descripcion order by fila_excel nulls last, id))[1] as descripcion,
      (array_agg(um          order by fila_excel nulls last, id))[1] as um,
      sum(coalesce(cantidad, 0)) as cantidad
    from public.retail_query_items
    where client_id = v_client_id
      and upload_id = v_upload_id
      and btrim(coalesce(sku, '')) <> ''
    group by btrim(sku)
  ),
  base as (
    select
      coalesce(q.fila_min, row_number() over (order by q.sku)::integer) as nro,
      q.sku, q.descripcion, q.um, q.cantidad,
      m.ean_13,     public.retail_num_safe(m.valor_ean_13) as valor_ean_13,
      m.inner_code, public.retail_num_safe(m.valor_inner)  as valor_inner,
      m.ean_14,     public.retail_num_safe(m.valor_ean_14) as valor_ean_14,
      case
        when exists (
          select 1 from public.retail_um bu
           where upper(btrim(bu.tipo_um)) = 'N1'
             and upper(btrim(bu.um)) = upper(btrim(q.um))
        ) then 'N1'
        else 'N2'
      end as um_min
    from query_agrupado q
    left join lateral (
      select * from public.retail_maestra_sku ms
       where btrim(coalesce(ms.stock_number, '')) = q.sku
       order by ms.id
       limit 1
    ) m on true
  ),
  calculado as (
    select *,
      case
        when um_min = 'N1' then cantidad
        when um_min = 'N2' then cantidad * coalesce(valor_inner, 0)
      end as plan
    from base
  )
  select
    v_client_id, v_upload_id, nro, '-', sku, descripcion, um, cantidad,
    ean_13, valor_ean_13, inner_code, valor_inner, ean_14, valor_ean_14,
    um_min, plan, 0, null, 0 - coalesce(plan, 0)
  from calculado
  order by nro, sku;

  get diagnostics v_report_count = row_count;

  if v_coment is not null then
    update public.retail_reporte_items
       set comentario = v_coment ->> btrim(sku)
     where client_id = v_client_id and upload_id = v_upload_id
       and v_coment ? btrim(sku);
  end if;

  -- Cruce de conteos → real / ubicación
  with conteos as (
    select ci.id, ci.bulto, btrim(coalesce(ci.ean, '')) as ean, coalesce(ci.cantidad, 1) as cantidad
      from public.retail_conteo_items ci
     where ci.client_id = v_client_id
       and btrim(coalesce(ci.ean, '')) <> ''
  ),
  matches as (
    select c.id as conteo_id, c.bulto, c.ean, c.cantidad, r.reporte_item_id, r.factor
    from conteos c
    left join lateral (
      select
        ri.id as reporte_item_id,
        case
          when btrim(coalesce(ri.ean_14, ''))     = c.ean then coalesce(ri.valor_ean_14, 0)
          when btrim(coalesce(ri.inner_code, '')) = c.ean then coalesce(ri.valor_inner, 0)
          when btrim(coalesce(ri.ean_13, ''))     = c.ean then coalesce(ri.valor_ean_13, 0)
          else 0
        end as factor,
        case
          when btrim(coalesce(ri.ean_14, ''))     = c.ean then 1
          when btrim(coalesce(ri.inner_code, '')) = c.ean then 2
          when btrim(coalesce(ri.ean_13, ''))     = c.ean then 3
          else 9
        end as prioridad
      from public.retail_reporte_items ri
      where ri.client_id = v_client_id
        and ri.upload_id = v_upload_id
        and (   btrim(coalesce(ri.ean_14, ''))     = c.ean
             or btrim(coalesce(ri.inner_code, '')) = c.ean
             or btrim(coalesce(ri.ean_13, ''))     = c.ean)
      order by prioridad, ri.id
      limit 1
    ) r on true
  ),
  resumen as (
    select
      reporte_item_id,
      sum(coalesce(factor, 0) * coalesce(cantidad, 1)) as total_real,
      string_agg(distinct bulto, ', ' order by bulto)
        filter (where bulto is not null and btrim(bulto) <> '') as ubicacion
    from matches
    where reporte_item_id is not null
    group by reporte_item_id
  )
  update public.retail_reporte_items ri
     set "real"     = coalesce(r.total_real, 0),
         ubicacion  = r.ubicacion,
         diferencia = coalesce(r.total_real, 0) - coalesce(ri.plan, 0)
    from resumen r
   where ri.id = r.reporte_item_id;

  -- (el original recalculaba todas las filas aquí; ya quedan bien desde el insert y el update)

  -- Estado de cada línea contada
  with matches_estado as (
    select ci.id as conteo_id, btrim(coalesce(ci.ean, '')) as ean, r.reporte_item_id
    from public.retail_conteo_items ci
    left join lateral (
      select ri.id as reporte_item_id
        from public.retail_reporte_items ri
       where ri.client_id = v_client_id
         and ri.upload_id = v_upload_id
         and btrim(coalesce(ci.ean, '')) <> ''
         and (   btrim(coalesce(ri.ean_14, ''))     = btrim(coalesce(ci.ean, ''))
              or btrim(coalesce(ri.inner_code, '')) = btrim(coalesce(ci.ean, ''))
              or btrim(coalesce(ri.ean_13, ''))     = btrim(coalesce(ci.ean, '')))
       limit 1
    ) r on true
    where ci.client_id = v_client_id
  )
  update public.retail_conteo_items ci
     set estado = case
                    when me.ean = '' then 'VACIO'
                    when me.reporte_item_id is null then 'NOOK'
                    else 'OK'
                  end,
         reporte_item_id = me.reporte_item_id,
         observacion = case
                         when me.ean = '' then 'EAN vacío'
                         when me.reporte_item_id is null then 'EAN no encontrado en reporte'
                       end
    from matches_estado me
   where ci.id = me.conteo_id;

  update public.retail_query_uploads set estado = 'PROCESADO' where id = v_upload_id;

  select count(*), count(*) filter (where estado = 'NOOK')
    into v_conteo_count, v_nook_count
    from public.retail_conteo_items
   where client_id = v_client_id;

  insert into public.retail_logs (modulo, accion) values (format('CLIENTE_%s', v_client_id), 'PROCESAR');

  return jsonb_build_object(
    'cliente', p_codigo_cliente,
    'client_id', v_client_id,
    'upload_id', v_upload_id,
    'reporte_generado', v_report_count,
    'conteos_procesados', v_conteo_count,
    'conteos_nook', v_nook_count
  );
end;
$$;

-- Carga de QUERY en UNA llamada y en una transacción: borra lo anterior del cliente
-- (reporte + query) y deja la nueva carga activa. Si algo falla no queda nada a medias.
-- p_items: [{fila_excel, sku, descripcion, um, cantidad, columna_e}, ...]
create or replace function public.retail_cargar_query(p_client_id uuid, p_archivo text, p_items jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_upload_id uuid;
  v_filas     integer;
begin
  if auth.uid() is null then
    raise exception 'Sesión no válida';
  end if;
  if not public.retail_puede_cargar_query() then
    raise exception 'Solo un ADMIN del área OUTBOUND puede cargar el QUERY.';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'El archivo no tiene registros para cargar.';
  end if;

  delete from public.retail_reporte_items where client_id = p_client_id;
  delete from public.retail_query_items   where client_id = p_client_id;
  delete from public.retail_query_uploads where client_id = p_client_id;

  insert into public.retail_query_uploads (client_id, archivo_nombre, estado, activo)
  values (p_client_id, p_archivo, 'CARGADO', true)
  returning id into v_upload_id;

  insert into public.retail_query_items (upload_id, client_id, fila_excel, sku, descripcion, um, cantidad, columna_e)
  select v_upload_id, p_client_id, x.fila_excel, x.sku, x.descripcion, x.um, x.cantidad, x.columna_e
    from jsonb_to_recordset(p_items)
         as x(fila_excel integer, sku text, descripcion text, um text, cantidad numeric, columna_e text);
  get diagnostics v_filas = row_count;

  insert into public.retail_logs (modulo, accion) values (format('CLIENTE_%s', p_client_id), 'CARGA_QUERY');
  return jsonb_build_object('upload_id', v_upload_id, 'filas', v_filas);
end;
$$;

-- Predistribuido: el cruce se calcula en la app y aquí se guarda el reporte completo de una vez.
create or replace function public.retail_guardar_reporte(p_client_id uuid, p_items jsonb)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_upload_id uuid;
  v_filas     integer;
begin
  if auth.uid() is null then
    raise exception 'Sesión no válida';
  end if;

  select id into v_upload_id
    from public.retail_query_uploads
   where client_id = p_client_id and activo = true
   order by fecha_registra desc
   limit 1;

  delete from public.retail_reporte_items where client_id = p_client_id;

  insert into public.retail_reporte_items (
    client_id, upload_id, nro, columna_b, sku, descripcion, um, cantidad,
    ean_13, valor_ean_13, inner_code, valor_inner, ean_14, valor_ean_14,
    um_min, plan, "real", ubicacion, diferencia, comentario, comentario_2
  )
  select p_client_id, v_upload_id, x.nro, x.columna_b, x.sku, x.descripcion, x.um, x.cantidad,
         x.ean_13, x.valor_ean_13, x.inner_code, x.valor_inner, x.ean_14, x.valor_ean_14,
         x.um_min, x.plan, x."real", x.ubicacion, coalesce(x."real", 0) - coalesce(x.plan, 0),
         x.comentario, x.comentario_2
    from jsonb_to_recordset(p_items) as x(
         nro integer, columna_b text, sku text, descripcion text, um text, cantidad numeric,
         ean_13 text, valor_ean_13 numeric, inner_code text, valor_inner numeric,
         ean_14 text, valor_ean_14 numeric, um_min text, plan numeric, "real" numeric,
         ubicacion text, comentario text, comentario_2 text);
  get diagnostics v_filas = row_count;

  if v_upload_id is not null then
    update public.retail_query_uploads set estado = 'PROCESADO' where id = v_upload_id;
  end if;
  insert into public.retail_logs (modulo, accion) values (format('CLIENTE_%s', p_client_id), 'PROCESAR');
  return v_filas;
end;
$$;

-- Cierra el lote ABIERTO del auditor de la sesión para ese cliente.
create or replace function public.retail_finalizar_conteo(p_client_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_nombre text;
  v_lote   uuid;
  v_lineas integer;
begin
  if v_uid is null then
    raise exception 'Sesión no válida';
  end if;
  select nombre into v_nombre from public.empleados where id = v_uid;

  update public.retail_conteo_lotes
     set estado = 'CERRADO',
         finalizado_at = public.retail_ahora(),
         finalizado_por_id = v_uid,
         finalizado_por_nombre = v_nombre
   where client_id = p_client_id and auditor_id = v_uid and estado = 'ABIERTO'
  returning id into v_lote;

  select count(*) into v_lineas
    from public.retail_conteo_items where client_id = p_client_id and auditor_id = v_uid;

  insert into public.retail_logs (modulo, accion) values (format('CLIENTE_%s', p_client_id), 'FINALIZAR_CONTEO');
  return jsonb_build_object('lote_id', v_lote, 'lineas', v_lineas);
end;
$$;

-- Reinicia el ciclo del cliente (borra query, conteo y reporte) en una sola transacción.
create or replace function public.retail_reiniciar_cliente(p_client_id uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Sesión no válida';
  end if;
  delete from public.retail_reporte_items where client_id = p_client_id;
  delete from public.retail_query_items   where client_id = p_client_id;
  delete from public.retail_query_uploads where client_id = p_client_id;
  delete from public.retail_conteo_items  where client_id = p_client_id;
  delete from public.retail_conteo_lotes  where client_id = p_client_id;
  insert into public.retail_logs (modulo, accion) values (format('CLIENTE_%s', p_client_id), 'REINICIAR');
end;
$$;

revoke execute on function public.retail_procesar_cliente(text)                 from anon;
revoke execute on function public.retail_obtener_clientes()                     from anon;
revoke execute on function public.retail_cargar_query(uuid, text, jsonb)        from anon;
revoke execute on function public.retail_puede_cargar_query()                   from anon;
revoke execute on function public.retail_guardar_reporte(uuid, jsonb)           from anon;
revoke execute on function public.retail_finalizar_conteo(uuid)                 from anon;
revoke execute on function public.retail_reiniciar_cliente(uuid)                from anon;


-- -------------------------------------------------------------------------------------
-- 5. RLS: solo usuarios con sesión de HCO; catálogos editables solo por admin
-- -------------------------------------------------------------------------------------
do $$
declare
  t text;
begin
  -- operación diaria: cualquier usuario autenticado lee y escribe
  foreach t in array array[
    'retail_query_uploads', 'retail_query_items', 'retail_conteo_lotes', 'retail_conteo_items',
    'retail_reporte_items', 'retail_logs'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %1$s_auth on public.%1$I', t);
    execute format(
      'create policy %1$s_auth on public.%1$I for all to authenticated using (true) with check (true)', t);
  end loop;

  -- catálogos: todos leen, solo admin escribe
  foreach t in array array[
    'retail_config', 'retail_estados', 'retail_um', 'retail_clientes', 'retail_maestra_sku'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %1$s_leer on public.%1$I', t);
    execute format('drop policy if exists %1$s_admin on public.%1$I', t);
    execute format('create policy %1$s_leer on public.%1$I for select to authenticated using (true)', t);
    execute format(
      'create policy %1$s_admin on public.%1$I for all to authenticated
         using (public.retail_es_admin()) with check (public.retail_es_admin())', t);
  end loop;
end;
$$;


-- -------------------------------------------------------------------------------------
-- 6. Tiempo real (Conteo en vivo Predistribuido)
-- -------------------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and tablename = 'retail_conteo_items') then
    alter publication supabase_realtime add table public.retail_conteo_items;
  end if;
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and tablename = 'retail_conteo_lotes') then
    alter publication supabase_realtime add table public.retail_conteo_lotes;
  end if;
end;
$$;


-- -------------------------------------------------------------------------------------
-- 7. Migración de datos (proyecto viejo → HCO)  — correr DESPUÉS de lo anterior
--    1) En el proyecto viejo: Table Editor → cada tabla → Export CSV.
--    2) En HCO: importar cada CSV a una tabla tmp_<nombre> (Table Editor → Import).
--    3) Insertar con este patrón (timestamptz → hora de Lima sin zona; emails → empleados):
--
--    insert into public.retail_clientes (id, codigo, nombre, logo_url, activo, orden, fecha_registra)
--    select id, codigo, nombre, logo_url, activo, orden, created_at at time zone 'America/Lima'
--      from tmp_clientes;
--
--    insert into public.retail_conteo_lotes (id, client_id, auditor_id, auditor_nombre, estado,
--                                            finalizado_at, fecha_registra)
--    select x.id, x.client_id, e.id, e.nombre, x.estado,
--           x.finalizado_at at time zone 'America/Lima', x.created_at at time zone 'America/Lima'
--      from tmp_conteo_lotes x
--      left join public.empleados e
--        on lower(x.auditor_email) in (lower(e.correo_ceva), lower(e.correo_3m),
--                                      lower(e.correo_personal), lower(e.usuario));
-- -------------------------------------------------------------------------------------
