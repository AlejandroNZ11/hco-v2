-- =====================================================================================
-- CONTEO CÍCLICO (migrado desde Apps Script / hoja CICLICO)
-- =====================================================================================
-- Cómo usarlo: Supabase Dashboard → SQL Editor → pegar todo → Run.
-- Es seguro ejecutarlo varias veces.
--
-- Tablas:
--   ciclico_fichas  → 1 fila por ficha (cabecera: estado, quién la cuenta, conteo actual).
--                     La lee todo el mundo (no tiene cantidades del sistema).
--   ciclico_lineas  → 1 fila por línea (mismas columnas que la hoja CICLICO).
--                     SOLO la leen ADMIN / SUPERVISOR / SUPERADMIN: el conteo es CIEGO, el
--                     contador nunca recibe sku_qty en su navegador.
--   ciclico_maestro → SKU → descripción, UM, factor (para "Agregar línea"). Se alimenta solo
--                     con cada carga de fichas y también se puede cargar por Excel.
--
-- Todas las escrituras pasan por funciones (RPC) que validan en el servidor:
--   - quién tiene la ficha tomada (nadie más puede escribir en ella)
--   - número de conteo vigente, cantidades válidas, líneas duplicadas, etc.
--   - el usuario sale de la sesión (auth.uid()), no de lo que mande el navegador.
--
-- Estados (order_status): 1 Pendiente · 2 En progreso · 3 No conforme · 4 Conforme
-- Estado de línea (ubic_status): ok · fal (faltante) · sob (sobrante)
-- line_status: O = original (cargada por Excel) · N = agregada durante el conteo
-- =====================================================================================

-- ---------------------------------------------------------------------------------
-- 0. Utilidades compartidas (ya existen si corriste fase2_sync_incremental.sql)
-- ---------------------------------------------------------------------------------
create or replace function public.tocar_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create table if not exists public.registros_eliminados (
  id            bigint generated always as identity primary key,
  tabla         text        not null,
  registro_id   text        not null,
  eliminado_en  timestamptz not null default now()
);
create index if not exists idx_registros_eliminados_tabla_fecha
  on public.registros_eliminados (tabla, eliminado_en);


-- ---------------------------------------------------------------------------------
-- 1. Tablas
-- ---------------------------------------------------------------------------------
create table if not exists public.ciclico_fichas (
  load_code          text primary key,                 -- código de la carga / ficha (CC-AAAAMMDDHHMMSS-001)
  order_group        text not null,                    -- nombre de la ficha
  order_status       smallint not null default 1 check (order_status between 1 and 4),
  order_by           text,                             -- DNI de quien la está contando
  order_by_nombre    text,
  order_by_desde     timestamptz,
  check_status       smallint not null default 1 check (check_status between 1 and 3), -- conteo vigente
  lineas             integer  not null default 0,
  registry_date      timestamptz not null default now(),
  registry_by        text,                             -- DNI de quien cargó
  registry_by_nombre text,
  check1_fin         timestamptz,                      -- cuándo se finalizó cada conteo
  check1_fin_by      text,
  check2_fin         timestamptz,
  check2_fin_by      text,
  check3_fin         timestamptz,
  check3_fin_by      text,
  updated_at         timestamptz not null default now()
);

create table if not exists public.ciclico_lineas (
  uuid                 uuid primary key default gen_random_uuid(),
  id                   bigint generated always as identity unique,   -- correlativo (ID)
  load_code            text not null references public.ciclico_fichas (load_code) on delete cascade,
  registry_date        timestamptz not null default now(),
  registry_by          text,                           -- DNI
  registry_by_nombre   text,
  order_group          text not null,
  order_status         smallint not null default 1 check (order_status between 1 and 4),
  order_by             text,                           -- DNI de quien cuenta
  line_status          char(1) not null default 'O' check (line_status in ('O', 'N')),
  ubic_status          text check (ubic_status in ('ok', 'fal', 'sob')),
  ubic_code            text not null,
  sku_code             text not null,
  sku_desc             text,
  sku_lote             text,
  sku_fech_vencimiento text,                           -- DD/MM/AAAA (o MM/AAAA en cargas antiguas)
  sku_um               text,
  sku_fac              numeric,
  sku_qty              numeric,                        -- cantidad del sistema (oculta al contador)
  check_status         smallint not null default 1 check (check_status between 1 and 3), -- en qué conteo está la línea
  check1_qty           numeric check (check1_qty >= 0),
  check1_date          timestamptz,                    -- 1ª vez que se registró la cantidad (se guarda en segundo plano)
  check1_by            text,                           -- nombre de quien contó
  check1_by_dni        text,
  date_time_1          timestamptz,                    -- última modificación de la línea en el conteo 1
  check2_qty           numeric check (check2_qty >= 0),
  check2_date          timestamptz,
  check2_by            text,
  check2_by_dni        text,
  date_time_2          timestamptz,
  check3_qty           numeric check (check3_qty >= 0),
  check3_date          timestamptz,
  check3_by            text,
  check3_by_dni        text,
  date_time_3          timestamptz,
  check_coment         text,
  clave_carga          text,                           -- ficha|ubicación|sku|lote|vencimiento normalizado (detecta existentes)
  updated_at           timestamptz not null default now()
);

create index if not exists idx_ciclico_lineas_ficha on public.ciclico_lineas (load_code, check_status);
create index if not exists idx_ciclico_lineas_clave on public.ciclico_lineas (clave_carga);
create index if not exists idx_ciclico_lineas_updated on public.ciclico_lineas (updated_at);
create index if not exists idx_ciclico_fichas_updated on public.ciclico_fichas (updated_at);
create index if not exists idx_ciclico_fichas_fecha on public.ciclico_fichas (registry_date desc);

create table if not exists public.ciclico_maestro (
  sku_code   text primary key,
  sku_desc   text not null,
  sku_um     text,
  sku_fac    numeric,
  updated_at timestamptz not null default now()
);
create index if not exists idx_ciclico_maestro_updated on public.ciclico_maestro (updated_at);

-- updated_at automático
drop trigger if exists trg_ciclico_fichas_updated_at on public.ciclico_fichas;
create trigger trg_ciclico_fichas_updated_at before insert or update on public.ciclico_fichas
  for each row execute function public.tocar_updated_at();
drop trigger if exists trg_ciclico_lineas_updated_at on public.ciclico_lineas;
create trigger trg_ciclico_lineas_updated_at before insert or update on public.ciclico_lineas
  for each row execute function public.tocar_updated_at();
drop trigger if exists trg_ciclico_maestro_updated_at on public.ciclico_maestro;
create trigger trg_ciclico_maestro_updated_at before insert or update on public.ciclico_maestro
  for each row execute function public.tocar_updated_at();

-- Bitácora de fichas eliminadas (los demás dispositivos la quitan de su caché)
create or replace function public.ciclico_registrar_eliminacion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.registros_eliminados (tabla, registro_id) values ('ciclico_fichas', old.load_code);
  return old;
end;
$$;
drop trigger if exists trg_ciclico_fichas_eliminado on public.ciclico_fichas;
create trigger trg_ciclico_fichas_eliminado after delete on public.ciclico_fichas
  for each row execute function public.ciclico_registrar_eliminacion();


-- ---------------------------------------------------------------------------------
-- 2. Usuario de la sesión y helpers
-- ---------------------------------------------------------------------------------
create or replace function public.ciclico_es_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select upper(trim(rol)) in ('ADMIN', 'SUPERVISOR', 'SUPERADMIN') from public.empleados where id = auth.uid()),
    false
  );
$$;

-- Devuelve (dni, nombre, admin) del usuario de la sesión o lanza error
create or replace function public.ciclico_usuario(out dni text, out nombre text, out admin boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  select coalesce(nullif(trim(e.dni::text), ''), e.id::text),
         coalesce(nullif(trim(e.nombre), ''), e.usuario, 'Usuario'),
         upper(trim(coalesce(e.rol, ''))) in ('ADMIN', 'SUPERVISOR', 'SUPERADMIN')
    into dni, nombre, admin
  from public.empleados e
  where e.id = auth.uid();
  if dni is null then
    -- errcode 28000: la app lo reconoce como sesión vencida y NO borra lo contado en el celular
    raise exception using errcode = '28000', message = 'Sesión no válida. Vuelve a iniciar sesión.';
  end if;
end;
$$;

-- Texto → número (≥ 0). Vacío → null. Inválido → error.
create or replace function public.ciclico_num(p text)
returns numeric
language plpgsql
immutable
as $$
declare
  v text := replace(trim(coalesce(p, '')), ',', '.');
begin
  if v = '' then return null; end if;
  if v !~ '^[0-9]+(\.[0-9]+)?$' then
    raise exception 'Cantidad inválida: "%"', p;
  end if;
  return v::numeric;
end;
$$;

-- Texto ISO → fecha. Inválida → null. Si el reloj del celular está adelantado, se usa la del servidor.
create or replace function public.ciclico_ts(p text)
returns timestamptz
language plpgsql
stable
as $$
declare
  v timestamptz;
begin
  if p is null or trim(p) = '' then return null; end if;
  v := p::timestamptz;
  if v > now() + interval '5 minutes' then return now(); end if;
  return v;
exception when others then
  return null;
end;
$$;

-- Normaliza para comparar (mayúsculas, sin espacios dobles)
create or replace function public.ciclico_norm(p text)
returns text
language sql
immutable
as $$ select upper(regexp_replace(trim(coalesce(p, '')), '\s+', ' ', 'g')) $$;


-- ---------------------------------------------------------------------------------
-- 3. Seguridad (RLS). Escritura directa prohibida: todo pasa por las funciones.
-- ---------------------------------------------------------------------------------
alter table public.ciclico_fichas  enable row level security;
alter table public.ciclico_lineas  enable row level security;
alter table public.ciclico_maestro enable row level security;

drop policy if exists "ciclico_fichas_select" on public.ciclico_fichas;
create policy "ciclico_fichas_select" on public.ciclico_fichas
  for select to authenticated using (true);

drop policy if exists "ciclico_lineas_select_admin" on public.ciclico_lineas;
create policy "ciclico_lineas_select_admin" on public.ciclico_lineas
  for select to authenticated using (public.ciclico_es_admin());

drop policy if exists "ciclico_maestro_select" on public.ciclico_maestro;
create policy "ciclico_maestro_select" on public.ciclico_maestro
  for select to authenticated using (true);


-- ---------------------------------------------------------------------------------
-- 4. Carga de fichas desde Excel
-- ---------------------------------------------------------------------------------
-- Claves que ya existen en la base (para la previsualización)
create or replace function public.ciclico_existentes(p_claves text[])
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(distinct clave_carga), '{}')
  from public.ciclico_lineas
  where clave_carga = any (p_claves);
$$;

-- p_filas: [{ ficha, ficha_key, clave, ubicacion, codigo, descripcion, lote, fecha_vencimiento, um, factor, cantidad }]
-- Cada nombre de ficha distinto de esta carga crea una ficha nueva (load_code nuevo).
-- Las filas que ya existen en la base se omiten (se revalida aquí, por si otro cargó mientras tanto).
create or replace function public.ciclico_cargar(p_filas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u        record;
  r        jsonb;
  v_ts     text;
  v_seq    int := 0;
  v_map    jsonb := '{}'::jsonb;
  v_code   text;
  v_key    text;
  v_fac    numeric;
  v_qty    numeric;
  v_ins    int := 0;
  v_omit   int := 0;
  v_inval  int := 0;
  v_codes  text[] := '{}';
begin
  select * into u from public.ciclico_usuario();
  if jsonb_typeof(p_filas) <> 'array' or jsonb_array_length(p_filas) = 0 then
    raise exception 'No se recibieron filas para cargar.';
  end if;
  if jsonb_array_length(p_filas) > 20000 then
    raise exception 'Máximo 20 000 filas por carga.';
  end if;

  -- Una carga a la vez (evita códigos de ficha repetidos y duplicados entre cargas simultáneas)
  perform pg_advisory_xact_lock(hashtext('ciclico_cargar'));
  v_ts := to_char(now() at time zone 'America/Lima', 'YYYYMMDDHH24MISS');

  for r in select value from jsonb_array_elements(p_filas) loop
    -- Validación (la pantalla ya valida; esto es la última barrera)
    begin
      v_fac := public.ciclico_num(r->>'factor');
      v_qty := public.ciclico_num(r->>'cantidad');
    exception when others then
      v_inval := v_inval + 1;
      continue;
    end;
    if coalesce(trim(r->>'ficha'), '') = '' or coalesce(trim(r->>'ubicacion'), '') = ''
       or coalesce(trim(r->>'codigo'), '') = '' or coalesce(trim(r->>'descripcion'), '') = ''
       or coalesce(trim(r->>'lote'), '') = '' or coalesce(trim(r->>'fecha_vencimiento'), '') = ''
       or coalesce(trim(r->>'um'), '') = '' or coalesce(trim(r->>'clave'), '') = ''
       or v_fac is null or v_fac <= 0 or v_qty is null then
      v_inval := v_inval + 1;
      continue;
    end if;

    if exists (select 1 from public.ciclico_lineas where clave_carga = r->>'clave') then
      v_omit := v_omit + 1;
      continue;
    end if;

    v_key  := coalesce(nullif(r->>'ficha_key', ''), public.ciclico_norm(r->>'ficha'));
    v_code := v_map->>v_key;
    if v_code is null then
      loop
        v_seq  := v_seq + 1;
        v_code := 'CC-' || v_ts || '-' || lpad(v_seq::text, 3, '0');
        exit when not exists (select 1 from public.ciclico_fichas where load_code = v_code);
      end loop;
      insert into public.ciclico_fichas (load_code, order_group, registry_by, registry_by_nombre)
      values (v_code, trim(r->>'ficha'), u.dni, u.nombre);
      v_map   := v_map || jsonb_build_object(v_key, v_code);
      v_codes := v_codes || v_code;
    end if;

    insert into public.ciclico_lineas (
      load_code, registry_by, registry_by_nombre, order_group, line_status,
      ubic_code, sku_code, sku_desc, sku_lote, sku_fech_vencimiento, sku_um, sku_fac, sku_qty,
      check_status, clave_carga
    ) values (
      v_code, u.dni, u.nombre, trim(r->>'ficha'), 'O',
      upper(trim(r->>'ubicacion')), upper(trim(r->>'codigo')), trim(r->>'descripcion'),
      upper(trim(r->>'lote')), trim(r->>'fecha_vencimiento'), upper(trim(r->>'um')), v_fac, v_qty,
      1, r->>'clave'
    );
    v_ins := v_ins + 1;

    -- Alimenta el maestro (no pisa lo que ya existe)
    insert into public.ciclico_maestro (sku_code, sku_desc, sku_um, sku_fac)
    values (upper(trim(r->>'codigo')), trim(r->>'descripcion'), upper(trim(r->>'um')), v_fac)
    on conflict (sku_code) do nothing;
  end loop;

  update public.ciclico_fichas f
     set lineas = (select count(*) from public.ciclico_lineas l where l.load_code = f.load_code)
   where f.load_code = any (v_codes);

  return jsonb_build_object('insertadas', v_ins, 'omitidas', v_omit, 'invalidas', v_inval,
                            'fichas', coalesce(array_length(v_codes, 1), 0));
end;
$$;

-- Maestro por Excel: [{ codigo, descripcion, um, factor }]. Solo administradores. Actualiza lo existente.
create or replace function public.ciclico_cargar_maestro(p_filas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u     record;
  r     jsonb;
  v_n   int := 0;
  v_fac numeric;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede cargar el maestro.'; end if;

  for r in select value from jsonb_array_elements(coalesce(p_filas, '[]'::jsonb)) loop
    if coalesce(trim(r->>'codigo'), '') = '' or coalesce(trim(r->>'descripcion'), '') = '' then continue; end if;
    begin
      v_fac := public.ciclico_num(r->>'factor');
    exception when others then
      v_fac := null;
    end;
    insert into public.ciclico_maestro (sku_code, sku_desc, sku_um, sku_fac)
    values (upper(trim(r->>'codigo')), trim(r->>'descripcion'), nullif(upper(trim(r->>'um')), ''), v_fac)
    on conflict (sku_code) do update
      set sku_desc = excluded.sku_desc,
          sku_um   = coalesce(excluded.sku_um, ciclico_maestro.sku_um),
          sku_fac  = coalesce(excluded.sku_fac, ciclico_maestro.sku_fac);
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('procesados', v_n);
end;
$$;


-- ---------------------------------------------------------------------------------
-- 5. Conteo ciego
-- ---------------------------------------------------------------------------------
-- Toma la ficha (Pendiente → En progreso) y devuelve las líneas del conteo vigente SIN sku_qty.
create or replace function public.ciclico_tomar_ficha(p_load_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u record;
  f public.ciclico_fichas%rowtype;
begin
  select * into u from public.ciclico_usuario();
  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;

  if f.order_status in (3, 4) then
    raise exception 'Esta ficha está cerrada. Si corresponde, un administrador debe habilitar el siguiente conteo.';
  end if;
  if f.order_status = 2 and f.order_by is distinct from u.dni then
    raise exception 'La ficha está siendo contada por: %', coalesce(f.order_by_nombre, f.order_by, 'otro usuario');
  end if;

  if f.order_status = 1 then
    update public.ciclico_fichas
       set order_status = 2, order_by = u.dni, order_by_nombre = u.nombre, order_by_desde = now()
     where load_code = p_load_code;
    update public.ciclico_lineas set order_status = 2, order_by = u.dni where load_code = p_load_code;
  end if;

  return jsonb_build_object(
    'load_code',   f.load_code,
    'order_group', f.order_group,
    'conteo',      f.check_status,
    'lineas', coalesce((
      select jsonb_agg(jsonb_build_object(
        'uuid', l.uuid,
        'id', l.id,
        'line_status', l.line_status,
        'ubic_code', l.ubic_code,
        'sku_code', l.sku_code,
        'sku_desc', l.sku_desc,
        'sku_lote', l.sku_lote,
        'sku_fech_vencimiento', l.sku_fech_vencimiento,
        'sku_um', l.sku_um,
        'sku_fac', l.sku_fac,
        'qty', case f.check_status when 1 then l.check1_qty when 2 then l.check2_qty else l.check3_qty end,
        't',   case f.check_status when 1 then l.date_time_1 when 2 then l.date_time_2 else l.date_time_3 end,
        'coment', l.check_coment
      ) order by l.line_status, l.id)
      from public.ciclico_lineas l
      where l.load_code = f.load_code and l.check_status = f.check_status
    ), '[]'::jsonb)
  );
end;
$$;

-- Guarda cantidades en segundo plano (cada vez que el contador escribe) y, con p_finalizar, cierra.
-- p_items: [{ id: uuid, qty: "12" | "", coment?: "...", t: ISO de cuándo se escribió }]
create or replace function public.ciclico_guardar_avance(
  p_load_code     text,
  p_conteo        int,
  p_items         jsonb,
  p_finalizar     boolean default false,
  p_finalizado_en text    default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u        record;
  f        public.ciclico_fichas%rowtype;
  v_n      int := 0;
  v_falt   int;
  v_dif    boolean;
  v_estado smallint;
  v_fin    timestamptz;
begin
  select * into u from public.ciclico_usuario();
  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'La ficha ya no existe (pudo ser eliminada).'; end if;

  -- Reintento de una finalización que sí llegó (se perdió la respuesta): no es error
  if p_finalizar and f.order_status in (3, 4) and f.check_status = p_conteo
     and (case p_conteo when 1 then f.check1_fin_by when 2 then f.check2_fin_by else f.check3_fin_by end) = u.nombre then
    return jsonb_build_object('ok', true, 'estado', f.order_status, 'repetido', true);
  end if;

  if f.order_status <> 2 or f.order_by is distinct from u.dni then
    raise exception 'La ficha ya no está asignada a ti (fue liberada, reiniciada o cerrada por un administrador).';
  end if;
  if f.check_status <> p_conteo then
    raise exception 'El conteo vigente de la ficha es el %, no el %.', f.check_status, p_conteo;
  end if;

  if jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) > 0 then
    with it as (
      select (x->>'id')::uuid                         as id,
             public.ciclico_num(x->>'qty')            as qty,
             (x ? 'coment')                           as trae_coment,
             nullif(trim(x->>'coment'), '')           as coment,
             coalesce(public.ciclico_ts(x->>'t'), now()) as t
      from jsonb_array_elements(p_items) x
    )
    update public.ciclico_lineas l set
      check1_qty    = case when p_conteo = 1 then it.qty else l.check1_qty end,
      check1_date   = case when p_conteo = 1 then case when it.qty is null then null else coalesce(l.check1_date, it.t) end else l.check1_date end,
      check1_by     = case when p_conteo = 1 then case when it.qty is null then null else u.nombre end else l.check1_by end,
      check1_by_dni = case when p_conteo = 1 then case when it.qty is null then null else u.dni end else l.check1_by_dni end,
      date_time_1   = case when p_conteo = 1 then it.t else l.date_time_1 end,
      check2_qty    = case when p_conteo = 2 then it.qty else l.check2_qty end,
      check2_date   = case when p_conteo = 2 then case when it.qty is null then null else coalesce(l.check2_date, it.t) end else l.check2_date end,
      check2_by     = case when p_conteo = 2 then case when it.qty is null then null else u.nombre end else l.check2_by end,
      check2_by_dni = case when p_conteo = 2 then case when it.qty is null then null else u.dni end else l.check2_by_dni end,
      date_time_2   = case when p_conteo = 2 then it.t else l.date_time_2 end,
      check3_qty    = case when p_conteo = 3 then it.qty else l.check3_qty end,
      check3_date   = case when p_conteo = 3 then case when it.qty is null then null else coalesce(l.check3_date, it.t) end else l.check3_date end,
      check3_by     = case when p_conteo = 3 then case when it.qty is null then null else u.nombre end else l.check3_by end,
      check3_by_dni = case when p_conteo = 3 then case when it.qty is null then null else u.dni end else l.check3_by_dni end,
      date_time_3   = case when p_conteo = 3 then it.t else l.date_time_3 end,
      check_coment  = case when it.trae_coment then it.coment else l.check_coment end,
      ubic_status   = case
                        when it.qty is null then null
                        when it.qty = coalesce(l.sku_qty, 0) then 'ok'
                        when it.qty > coalesce(l.sku_qty, 0) then 'sob'
                        else 'fal'
                      end
    from it
    where l.uuid = it.id and l.load_code = p_load_code and l.check_status = p_conteo;
    get diagnostics v_n = row_count;
  end if;

  if not p_finalizar then
    return jsonb_build_object('ok', true, 'guardadas', v_n);
  end if;

  -- Finalizar: todas las líneas del conteo vigente deben tener cantidad
  select count(*) into v_falt
  from public.ciclico_lineas
  where load_code = p_load_code and check_status = p_conteo
    and (case p_conteo when 1 then check1_qty when 2 then check2_qty else check3_qty end) is null;
  if v_falt > 0 then
    raise exception 'Faltan % línea(s) por contar. Completa todas antes de finalizar.', v_falt;
  end if;

  select exists (
    select 1 from public.ciclico_lineas
    where load_code = p_load_code and check_status = p_conteo and ubic_status in ('fal', 'sob')
  ) into v_dif;
  v_estado := case when v_dif then 3 else 4 end;
  v_fin    := coalesce(public.ciclico_ts(p_finalizado_en), now());

  update public.ciclico_fichas set
    order_status = v_estado, order_by = null, order_by_nombre = null, order_by_desde = null,
    check1_fin = case when p_conteo = 1 then v_fin else check1_fin end,
    check1_fin_by = case when p_conteo = 1 then u.nombre else check1_fin_by end,
    check2_fin = case when p_conteo = 2 then v_fin else check2_fin end,
    check2_fin_by = case when p_conteo = 2 then u.nombre else check2_fin_by end,
    check3_fin = case when p_conteo = 3 then v_fin else check3_fin end,
    check3_fin_by = case when p_conteo = 3 then u.nombre else check3_fin_by end
  where load_code = p_load_code;
  update public.ciclico_lineas set order_status = v_estado, order_by = null where load_code = p_load_code;

  return jsonb_build_object('ok', true, 'guardadas', v_n, 'estado', v_estado);
end;
$$;

-- Agrega una línea N durante el conteo. Idempotente por p_uuid (se puede reintentar sin duplicar).
-- p_datos: { ubicacion, codigo, descripcion, lote, fecha_vencimiento, um, factor, cantidad }
create or replace function public.ciclico_agregar_linea(
  p_uuid      uuid,
  p_load_code text,
  p_conteo    int,
  p_datos     jsonb,
  p_t         text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u     record;
  f     public.ciclico_fichas%rowtype;
  v_qty numeric;
  v_fac numeric;
  v_t   timestamptz := coalesce(public.ciclico_ts(p_t), now());
  v_ubi text := public.ciclico_norm(p_datos->>'ubicacion');
  v_sku text := public.ciclico_norm(p_datos->>'codigo');
  v_lot text := coalesce(nullif(public.ciclico_norm(p_datos->>'lote'), ''), '-');
begin
  select * into u from public.ciclico_usuario();
  if exists (select 1 from public.ciclico_lineas where uuid = p_uuid) then
    return jsonb_build_object('ok', true, 'repetido', true);
  end if;

  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'La ficha ya no existe.'; end if;
  if f.order_status <> 2 or f.order_by is distinct from u.dni then
    raise exception 'La ficha ya no está asignada a ti.';
  end if;
  if f.check_status <> p_conteo then
    raise exception 'El conteo vigente de la ficha es el %.', f.check_status;
  end if;

  v_qty := public.ciclico_num(p_datos->>'cantidad');
  v_fac := public.ciclico_num(p_datos->>'factor');
  if v_ubi = '' or v_sku = '' or coalesce(trim(p_datos->>'descripcion'), '') = '' or coalesce(trim(p_datos->>'um'), '') = '' then
    raise exception 'Datos incompletos para agregar la línea.';
  end if;
  if v_qty is null or v_qty <= 0 then raise exception 'La cantidad debe ser mayor a 0.'; end if;
  if v_fac is null or v_fac <= 0 then raise exception 'El factor debe ser mayor a 0.'; end if;

  if exists (
    select 1 from public.ciclico_lineas
    where load_code = p_load_code
      and public.ciclico_norm(ubic_code) = v_ubi
      and public.ciclico_norm(sku_code) = v_sku
      and coalesce(nullif(public.ciclico_norm(sku_lote), ''), '-') = v_lot
      -- mismo lote con otro vencimiento (otro día) es otra línea
      and coalesce(nullif(public.ciclico_norm(sku_fech_vencimiento), ''), '-')
          = coalesce(nullif(public.ciclico_norm(p_datos->>'fecha_vencimiento'), ''), '-')
  ) then
    raise exception 'La ubicación % con el código %, lote % y vencimiento % ya está en esta ficha. Cuéntala en su línea.',
      v_ubi, v_sku, v_lot, coalesce(nullif(trim(p_datos->>'fecha_vencimiento'), ''), '-');
  end if;

  insert into public.ciclico_lineas (
    uuid, load_code, registry_by, registry_by_nombre, order_group, order_status, order_by,
    line_status, ubic_status, ubic_code, sku_code, sku_desc, sku_lote, sku_fech_vencimiento, sku_um, sku_fac, sku_qty,
    check_status,
    check1_qty, check1_date, check1_by, check1_by_dni, date_time_1,
    check2_qty, check2_date, check2_by, check2_by_dni, date_time_2,
    check3_qty, check3_date, check3_by, check3_by_dni, date_time_3
  ) values (
    p_uuid, p_load_code, u.dni, u.nombre, f.order_group, 2, u.dni,
    'N', 'sob', v_ubi, v_sku, trim(p_datos->>'descripcion'), v_lot, nullif(trim(p_datos->>'fecha_vencimiento'), ''),
    upper(trim(p_datos->>'um')), v_fac, null,
    p_conteo,
    case when p_conteo = 1 then v_qty end, case when p_conteo = 1 then v_t end, case when p_conteo = 1 then u.nombre end, case when p_conteo = 1 then u.dni end, case when p_conteo = 1 then v_t end,
    case when p_conteo = 2 then v_qty end, case when p_conteo = 2 then v_t end, case when p_conteo = 2 then u.nombre end, case when p_conteo = 2 then u.dni end, case when p_conteo = 2 then v_t end,
    case when p_conteo = 3 then v_qty end, case when p_conteo = 3 then v_t end, case when p_conteo = 3 then u.nombre end, case when p_conteo = 3 then u.dni end, case when p_conteo = 3 then v_t end
  );
  update public.ciclico_fichas set lineas = lineas + 1 where load_code = p_load_code;

  return jsonb_build_object('ok', true);
end;
$$;


-- ---------------------------------------------------------------------------------
-- 6. Acciones de administrador
-- ---------------------------------------------------------------------------------
-- Libera una ficha "En progreso" (el contador se fue / cambió de celular). Conserva lo contado.
create or replace function public.ciclico_liberar_ficha(p_load_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u record;
  f public.ciclico_fichas%rowtype;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede liberar fichas.'; end if;
  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if f.order_status <> 2 then raise exception 'Solo se libera una ficha En progreso.'; end if;

  update public.ciclico_fichas set order_status = 1, order_by = null, order_by_nombre = null, order_by_desde = null
   where load_code = p_load_code;
  update public.ciclico_lineas set order_status = 1, order_by = null where load_code = p_load_code;
  return jsonb_build_object('ok', true);
end;
$$;

-- Pasa las líneas fal/sob del conteo vigente al siguiente conteo. Solo con la ficha No conforme.
create or replace function public.ciclico_habilitar_siguiente(p_load_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u   record;
  f   public.ciclico_fichas%rowtype;
  v_n int;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede habilitar conteos.'; end if;
  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if f.order_status <> 3 then raise exception 'Solo se habilita el siguiente conteo con la ficha No conforme.'; end if;
  if f.check_status >= 3 then raise exception 'Ya se hicieron los 3 conteos.'; end if;

  update public.ciclico_lineas set check_status = f.check_status + 1
   -- <= : también líneas de un conteo anterior que quedaron con diferencia al editarlo (SUPERADMIN)
   where load_code = p_load_code and check_status <= f.check_status and ubic_status in ('fal', 'sob');
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'No hay líneas faltantes o sobrantes para recontar.'; end if;

  update public.ciclico_fichas set check_status = f.check_status + 1, order_status = 1,
         order_by = null, order_by_nombre = null, order_by_desde = null
   where load_code = p_load_code;
  update public.ciclico_lineas set order_status = 1, order_by = null where load_code = p_load_code;
  return jsonb_build_object('ok', true, 'conteo', f.check_status + 1, 'lineas', v_n);
end;
$$;

-- Borra todos los conteos (y las líneas N agregadas al contar). La ficha vuelve a Pendiente / conteo 1.
create or replace function public.ciclico_reiniciar(p_load_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u record;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede reiniciar fichas.'; end if;
  perform 1 from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;

  delete from public.ciclico_lineas where load_code = p_load_code and line_status = 'N';
  update public.ciclico_lineas set
    order_status = 1, order_by = null, ubic_status = null, check_status = 1,
    check1_qty = null, check1_date = null, check1_by = null, check1_by_dni = null, date_time_1 = null,
    check2_qty = null, check2_date = null, check2_by = null, check2_by_dni = null, date_time_2 = null,
    check3_qty = null, check3_date = null, check3_by = null, check3_by_dni = null, date_time_3 = null,
    check_coment = null
  where load_code = p_load_code;
  update public.ciclico_fichas set
    order_status = 1, order_by = null, order_by_nombre = null, order_by_desde = null, check_status = 1,
    check1_fin = null, check1_fin_by = null, check2_fin = null, check2_fin_by = null, check3_fin = null, check3_fin_by = null,
    lineas = (select count(*) from public.ciclico_lineas where load_code = p_load_code)
  where load_code = p_load_code;
  return jsonb_build_object('ok', true);
end;
$$;

-- Borra solo el conteo vigente (y las líneas N agregadas en él). La ficha queda Pendiente en ese conteo.
create or replace function public.ciclico_borrar_conteo(p_load_code text, p_conteo int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u          record;
  f          public.ciclico_fichas%rowtype;
  v_n        int;
  v_quitadas int;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede borrar conteos.'; end if;
  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if p_conteo is distinct from f.check_status::int then
    raise exception 'Solo se puede borrar el conteo vigente de la ficha (el conteo N° %).', f.check_status;
  end if;

  -- Líneas N agregadas en ESTE conteo (no traen cantidad del conteo anterior)
  delete from public.ciclico_lineas
   where load_code = p_load_code and line_status = 'N' and check_status = p_conteo
     and (p_conteo = 1 or (case p_conteo when 2 then check1_qty else coalesce(check2_qty, check1_qty) end) is null);
  get diagnostics v_quitadas = row_count;

  update public.ciclico_lineas l set
    check1_qty    = case when p_conteo = 1 then null else l.check1_qty end,
    check1_date   = case when p_conteo = 1 then null else l.check1_date end,
    check1_by     = case when p_conteo = 1 then null else l.check1_by end,
    check1_by_dni = case when p_conteo = 1 then null else l.check1_by_dni end,
    date_time_1   = case when p_conteo = 1 then null else l.date_time_1 end,
    check2_qty    = case when p_conteo = 2 then null else l.check2_qty end,
    check2_date   = case when p_conteo = 2 then null else l.check2_date end,
    check2_by     = case when p_conteo = 2 then null else l.check2_by end,
    check2_by_dni = case when p_conteo = 2 then null else l.check2_by_dni end,
    date_time_2   = case when p_conteo = 2 then null else l.date_time_2 end,
    check3_qty    = case when p_conteo = 3 then null else l.check3_qty end,
    check3_date   = case when p_conteo = 3 then null else l.check3_date end,
    check3_by     = case when p_conteo = 3 then null else l.check3_by end,
    check3_by_dni = case when p_conteo = 3 then null else l.check3_by_dni end,
    date_time_3   = case when p_conteo = 3 then null else l.date_time_3 end,
    check_coment  = case when p_conteo = 1 then null else l.check_coment end,
    -- vuelve al resultado del conteo anterior (por eso se estaba recontando)
    ubic_status   = case
                      when p_conteo = 1 then null
                      when (case p_conteo when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) is null then null
                      when (case p_conteo when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) = coalesce(l.sku_qty, 0) then 'ok'
                      when (case p_conteo when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) > coalesce(l.sku_qty, 0) then 'sob'
                      else 'fal'
                    end
  where l.load_code = p_load_code and l.check_status = p_conteo;
  get diagnostics v_n = row_count;

  update public.ciclico_lineas set order_status = 1, order_by = null where load_code = p_load_code;
  update public.ciclico_fichas set
    order_status = 1, order_by = null, order_by_nombre = null, order_by_desde = null,
    check1_fin = case when p_conteo = 1 then null else check1_fin end,
    check1_fin_by = case when p_conteo = 1 then null else check1_fin_by end,
    check2_fin = case when p_conteo = 2 then null else check2_fin end,
    check2_fin_by = case when p_conteo = 2 then null else check2_fin_by end,
    check3_fin = case when p_conteo = 3 then null else check3_fin end,
    check3_fin_by = case when p_conteo = 3 then null else check3_fin_by end,
    lineas = (select count(*) from public.ciclico_lineas where load_code = p_load_code)
  where load_code = p_load_code;

  return jsonb_build_object('ok', true, 'conteo', p_conteo, 'lineas', v_n, 'quitadas', v_quitadas);
end;
$$;

-- Corrige la cantidad de cualquier conteo ya hecho (solo SUPERADMIN, ficha cerrada). p_cambios: [{ id: uuid, qty: "12" }]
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

-- Elimina una línea N agregada por error (solo SUPERADMIN, ficha no En progreso).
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

-- Deshace "Habilitar 2do/3er conteo": la ficha Pendiente vuelve al conteo anterior (No conforme).
create or replace function public.ciclico_revertir_conteo(p_load_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u          record;
  f          public.ciclico_fichas%rowtype;
  v_n        int;   -- conteo que se deshace
  v_p        int;   -- conteo al que se vuelve
  v_lineas   int;
  v_contadas int;
  v_quitadas int;
  v_estado   smallint;
  v_rol      text;
begin
  select * into u from public.ciclico_usuario();
  select regexp_replace(upper(coalesce(e.rol, '')), '[\s_-]', '', 'g') into v_rol
    from public.empleados e where e.id = auth.uid();
  if v_rol is distinct from 'SUPERADMIN' then
    raise exception 'Solo un SUPERADMIN puede revertir conteos.';
  end if;
  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if f.check_status <= 1 then
    raise exception 'La ficha está en el 1er conteo: no hay un conteo anterior al que volver.';
  end if;
  if f.order_status <> 1 then
    raise exception 'Solo se revierte con la ficha Pendiente. Si ya se contó, primero use "Borrar conteo" en el detalle.';
  end if;
  v_n := f.check_status;
  v_p := f.check_status - 1;

  -- Líneas N agregadas en el conteo que se deshace (no traen cantidad del conteo anterior)
  delete from public.ciclico_lineas
   where load_code = p_load_code and line_status = 'N' and check_status = v_n
     and (case v_n when 2 then check1_qty else coalesce(check2_qty, check1_qty) end) is null;
  get diagnostics v_quitadas = row_count;

  select count(*) into v_contadas from public.ciclico_lineas
   where load_code = p_load_code and check_status = v_n
     and (case v_n when 2 then check2_qty else check3_qty end) is not null;

  update public.ciclico_lineas l set
    -- una línea que pasó del 1er al 3er conteo (se editó el 1ro) vuelve al 1ro
    check_status  = case when v_n = 3 and l.check2_qty is null and l.check1_qty is not null then 1 else v_p end,
    check2_qty    = case when v_n = 2 then null else l.check2_qty end,
    check2_date   = case when v_n = 2 then null else l.check2_date end,
    check2_by     = case when v_n = 2 then null else l.check2_by end,
    check2_by_dni = case when v_n = 2 then null else l.check2_by_dni end,
    date_time_2   = case when v_n = 2 then null else l.date_time_2 end,
    check3_qty    = case when v_n = 3 then null else l.check3_qty end,
    check3_date   = case when v_n = 3 then null else l.check3_date end,
    check3_by     = case when v_n = 3 then null else l.check3_by end,
    check3_by_dni = case when v_n = 3 then null else l.check3_by_dni end,
    date_time_3   = case when v_n = 3 then null else l.date_time_3 end,
    -- estado que tenía en el conteo anterior
    ubic_status   = case
                      when (case v_n when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) is null then null
                      when (case v_n when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) = coalesce(l.sku_qty, 0) then 'ok'
                      when (case v_n when 2 then l.check1_qty else coalesce(l.check2_qty, l.check1_qty) end) > coalesce(l.sku_qty, 0) then 'sob'
                      else 'fal'
                    end
  where l.load_code = p_load_code and l.check_status = v_n;
  get diagnostics v_lineas = row_count;

  v_estado := case when exists (
    select 1 from public.ciclico_lineas
    where load_code = p_load_code and ubic_status in ('fal', 'sob')
  ) then 3 else 4 end;

  update public.ciclico_lineas set order_status = v_estado, order_by = null where load_code = p_load_code;
  update public.ciclico_fichas set
    check_status = v_p, order_status = v_estado,
    order_by = null, order_by_nombre = null, order_by_desde = null,
    check2_fin = case when v_n = 2 then null else check2_fin end,
    check2_fin_by = case when v_n = 2 then null else check2_fin_by end,
    check3_fin = case when v_n = 3 then null else check3_fin end,
    check3_fin_by = case when v_n = 3 then null else check3_fin_by end,
    lineas = (select count(*) from public.ciclico_lineas where load_code = p_load_code)
  where load_code = p_load_code;

  return jsonb_build_object('ok', true, 'conteo', v_p, 'estado', v_estado,
                            'lineas', v_lineas, 'contadas', v_contadas, 'quitadas', v_quitadas);
end;
$$;

-- Agregar línea desde el detalle (solo SUPERADMIN, ficha cerrada): ver ciclico_agregar_linea_admin.sql
create or replace function public.ciclico_agregar_linea_admin(p_load_code text, p_datos jsonb)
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
  v_qty    numeric;
  v_fac    numeric;
  v_estado smallint;
  v_t      timestamptz := now();
  v_ubi    text := public.ciclico_norm(p_datos->>'ubicacion');
  v_sku    text := public.ciclico_norm(p_datos->>'codigo');
  v_lot    text := coalesce(nullif(public.ciclico_norm(p_datos->>'lote'), ''), '-');
begin
  select * into u from public.ciclico_usuario();
  select regexp_replace(upper(coalesce(e.rol, '')), '[\s_-]', '', 'g') into v_rol
    from public.empleados e where e.id = auth.uid();
  if v_rol is distinct from 'SUPERADMIN' then
    raise exception 'Solo un SUPERADMIN puede agregar líneas desde el detalle.';
  end if;

  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  if f.order_status not in (3, 4) then
    raise exception 'Solo se agrega con la ficha cerrada (No conforme o Conforme). Ahora está Pendiente o En progreso.';
  end if;
  v_n := coalesce(f.check_status, 1);

  v_qty := public.ciclico_num(p_datos->>'cantidad');
  v_fac := public.ciclico_num(p_datos->>'factor');
  if v_ubi = '' or v_sku = '' or coalesce(trim(p_datos->>'descripcion'), '') = '' or coalesce(trim(p_datos->>'um'), '') = '' then
    raise exception 'Datos incompletos para agregar la línea.';
  end if;
  if v_qty is null or v_qty <= 0 then raise exception 'La cantidad debe ser mayor a 0.'; end if;
  if v_fac is null or v_fac <= 0 then raise exception 'El factor debe ser mayor a 0.'; end if;

  if exists (
    select 1 from public.ciclico_lineas
    where load_code = p_load_code
      and public.ciclico_norm(ubic_code) = v_ubi
      and public.ciclico_norm(sku_code) = v_sku
      and coalesce(nullif(public.ciclico_norm(sku_lote), ''), '-') = v_lot
      and coalesce(nullif(public.ciclico_norm(sku_fech_vencimiento), ''), '-')
          = coalesce(nullif(public.ciclico_norm(p_datos->>'fecha_vencimiento'), ''), '-')
  ) then
    raise exception 'La ubicación % con el código %, lote % y vencimiento % ya está en esta ficha. Corrija su cantidad con "Editar último conteo".',
      v_ubi, v_sku, v_lot, coalesce(nullif(trim(p_datos->>'fecha_vencimiento'), ''), '-');
  end if;

  insert into public.ciclico_lineas (
    uuid, load_code, registry_by, registry_by_nombre, order_group, order_status, order_by,
    line_status, ubic_status, ubic_code, sku_code, sku_desc, sku_lote, sku_fech_vencimiento, sku_um, sku_fac, sku_qty,
    check_status,
    check1_qty, check1_date, check1_by, check1_by_dni, date_time_1,
    check2_qty, check2_date, check2_by, check2_by_dni, date_time_2,
    check3_qty, check3_date, check3_by, check3_by_dni, date_time_3
  ) values (
    gen_random_uuid(), p_load_code, u.dni, u.nombre, f.order_group, f.order_status, f.order_by,
    'N', 'sob', v_ubi, v_sku, trim(p_datos->>'descripcion'), v_lot, nullif(trim(p_datos->>'fecha_vencimiento'), ''),
    upper(trim(p_datos->>'um')), v_fac, null,
    v_n,
    case when v_n = 1 then v_qty end, case when v_n = 1 then v_t end, case when v_n = 1 then u.nombre end, case when v_n = 1 then u.dni end, case when v_n = 1 then v_t end,
    case when v_n = 2 then v_qty end, case when v_n = 2 then v_t end, case when v_n = 2 then u.nombre end, case when v_n = 2 then u.dni end, case when v_n = 2 then v_t end,
    case when v_n = 3 then v_qty end, case when v_n = 3 then v_t end, case when v_n = 3 then u.nombre end, case when v_n = 3 then u.dni end, case when v_n = 3 then v_t end
  );
  update public.ciclico_fichas set lineas = lineas + 1 where load_code = p_load_code;

  -- Mismo criterio que al finalizar el conteo: diferencias en las líneas de ese conteo → No conforme
  v_estado := case when exists (
    select 1 from public.ciclico_lineas
    where load_code = p_load_code and check_status = v_n and ubic_status in ('fal', 'sob')
  ) then 3 else 4 end;
  if v_estado <> f.order_status then
    update public.ciclico_fichas set order_status = v_estado where load_code = p_load_code;
    update public.ciclico_lineas set order_status = v_estado where load_code = p_load_code;
  end if;

  return jsonb_build_object('ok', true, 'conteo', v_n, 'estado', v_estado);
end;
$$;

create or replace function public.ciclico_eliminar(p_load_code text)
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
  if not u.admin then raise exception 'Solo un administrador puede eliminar fichas.'; end if;
  select lineas into v_n from public.ciclico_fichas where load_code = p_load_code;
  if not found then raise exception 'Ficha no encontrada.'; end if;
  delete from public.ciclico_fichas where load_code = p_load_code; -- las líneas caen en cascada
  return jsonb_build_object('ok', true, 'lineas', v_n);
end;
$$;

-- Corrige la cantidad del sistema de líneas N y recalcula estados. p_cambios: [{ id: uuid, qty: "10" }]
create or replace function public.ciclico_actualizar_sistema(p_load_code text, p_cambios jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  u   record;
  f   public.ciclico_fichas%rowtype;
  v_n int;
  v_estado smallint;
begin
  select * into u from public.ciclico_usuario();
  if not u.admin then raise exception 'Solo un administrador puede editar la cantidad del sistema.'; end if;
  select * into f from public.ciclico_fichas where load_code = p_load_code for update;
  if not found then raise exception 'Ficha no encontrada.'; end if;

  with c as (
    select (x->>'id')::uuid as id, public.ciclico_num(x->>'qty') as qty
    from jsonb_array_elements(coalesce(p_cambios, '[]'::jsonb)) x
  )
  update public.ciclico_lineas l set
    sku_qty = c.qty,
    ubic_status = case
      when coalesce(l.check3_qty, l.check2_qty, l.check1_qty) is null then l.ubic_status
      when coalesce(l.check3_qty, l.check2_qty, l.check1_qty) = c.qty then 'ok'
      when coalesce(l.check3_qty, l.check2_qty, l.check1_qty) > c.qty then 'sob'
      else 'fal'
    end
  from c
  where l.uuid = c.id and l.load_code = p_load_code and l.line_status = 'N' and c.qty is not null;
  get diagnostics v_n = row_count;

  v_estado := f.order_status;
  if f.order_status in (3, 4) then
    v_estado := case when exists (
      select 1 from public.ciclico_lineas where load_code = p_load_code and ubic_status in ('fal', 'sob')
    ) then 3 else 4 end;
    update public.ciclico_fichas set order_status = v_estado where load_code = p_load_code;
    update public.ciclico_lineas set order_status = v_estado where load_code = p_load_code;
  end if;

  return jsonb_build_object('ok', true, 'actualizadas', v_n, 'estado', v_estado);
end;
$$;


-- ---------------------------------------------------------------------------------
-- 7. Permisos de ejecución
-- ---------------------------------------------------------------------------------
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'ciclico_es_admin()', 'ciclico_usuario()', 'ciclico_existentes(text[])', 'ciclico_cargar(jsonb)',
    'ciclico_cargar_maestro(jsonb)', 'ciclico_tomar_ficha(text)',
    'ciclico_guardar_avance(text, int, jsonb, boolean, text)', 'ciclico_agregar_linea(uuid, text, int, jsonb, text)',
    'ciclico_liberar_ficha(text)', 'ciclico_habilitar_siguiente(text)', 'ciclico_reiniciar(text)',
    'ciclico_eliminar(text)', 'ciclico_actualizar_sistema(text, jsonb)', 'ciclico_borrar_conteo(text, int)', 'ciclico_editar_conteo(text, int, jsonb)', 'ciclico_eliminar_linea(text, uuid)', 'ciclico_revertir_conteo(text)', 'ciclico_agregar_linea_admin(text, jsonb)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', fn);
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end;
$$;


-- ---------------------------------------------------------------------------------
-- 8. Tiempo real
-- ---------------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['ciclico_fichas', 'ciclico_lineas'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
    execute format('alter table public.%I replica identity full', t);
  end loop;
end;
$$;


-- ---------------------------------------------------------------------------------
-- 9. Avance por ficha según los conteos (1er, 2do y 3er)
--    lineas_pendientes = trabajo que falta para CERRAR la ficha:
--      · líneas del conteo vigente que aún no tienen cantidad, y
--      · si la ficha quedó No conforme y todavía puede tener otro conteo (1er o 2do),
--        sus líneas faltantes/sobrantes: deben recontarse en el siguiente conteo.
--    Avance = lineas - lineas_pendientes. Solo llega a 100% cuando la ficha queda
--    Conforme, o No conforme tras el 3er conteo (ya no hay más conteos).
--    Se mantiene solo con triggers; ninguna RPC cambia.
-- ---------------------------------------------------------------------------------
alter table public.ciclico_fichas add column if not exists lineas_pendientes integer not null default 0;
-- Dónde está el contador: ubicación de la última línea que contó (o la primera de la ficha si aún
-- no cuenta nada) y cuándo. Se llenan solas con los triggers; se vacían al salir de En progreso.
alter table public.ciclico_fichas add column if not exists ultima_ubic text;
alter table public.ciclico_fichas add column if not exists ultima_ubic_en timestamptz;

create or replace function public.ciclico_pendientes_de(p_load_code text, p_conteo smallint, p_estado smallint)
returns integer
language sql
stable
set search_path = public
as $$
  select count(*)::int
  from public.ciclico_lineas
  where load_code = p_load_code and check_status = p_conteo
    and (
      (case p_conteo when 1 then check1_qty when 2 then check2_qty else check3_qty end) is null
      or (p_estado = 3 and p_conteo < 3 and ubic_status in ('fal', 'sob'))
    );
$$;

-- Al cambiar el conteo vigente, el estado o el total de líneas de la ficha
create or replace function public.ciclico_ficha_avance()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.lineas_pendientes := public.ciclico_pendientes_de(new.load_code, new.check_status, new.order_status);
  -- La posición del contador solo vale mientras la ficha está En progreso
  if new.order_status <> 2 then
    new.ultima_ubic := null;
    new.ultima_ubic_en := null;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_ciclico_ficha_avance on public.ciclico_fichas;
create trigger trg_ciclico_ficha_avance before update of check_status, order_status, lineas on public.ciclico_fichas
  for each row execute function public.ciclico_ficha_avance();

-- Al guardar cantidades (una sola recuenta por sentencia, no por línea)
create or replace function public.ciclico_lineas_avance()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.ciclico_fichas f
     set lineas_pendientes = public.ciclico_pendientes_de(f.load_code, f.check_status, f.order_status)
   where f.load_code in (select distinct load_code from nuevas)
     and f.lineas_pendientes is distinct from public.ciclico_pendientes_de(f.load_code, f.check_status, f.order_status);

  -- Última ubicación contada (para ver al contador en el Almacén 3D).
  -- Solo avanza: un envío viejo que llega tarde (sin internet) no la hace retroceder.
  update public.ciclico_fichas f
     set ultima_ubic = u.ubic_code, ultima_ubic_en = u.t
    from (
      select distinct on (n.load_code) n.load_code, n.ubic_code,
             case n.check_status when 1 then n.date_time_1 when 2 then n.date_time_2 else n.date_time_3 end as t
        from nuevas n
        join public.ciclico_fichas f2 on f2.load_code = n.load_code and f2.check_status = n.check_status
       where (case n.check_status when 1 then n.check1_qty when 2 then n.check2_qty else n.check3_qty end) is not null
       order by n.load_code, t desc nulls last
    ) u
   where f.load_code = u.load_code and f.order_status = 2 and u.t is not null
     and (f.ultima_ubic_en is null or u.t > f.ultima_ubic_en);

  -- Recién tomada y sin nada contado: se ubica en la primera línea de la ficha
  update public.ciclico_fichas f
     set ultima_ubic = (
           select l.ubic_code from public.ciclico_lineas l
            where l.load_code = f.load_code and l.check_status = f.check_status
            order by l.id limit 1)
   where f.load_code in (select distinct load_code from nuevas)
     and f.order_status = 2 and f.ultima_ubic is null;
  return null;
end;
$$;
drop trigger if exists trg_ciclico_lineas_avance on public.ciclico_lineas;
create trigger trg_ciclico_lineas_avance after update on public.ciclico_lineas
  referencing new table as nuevas
  for each statement execute function public.ciclico_lineas_avance();

-- Versión anterior (2 parámetros), si se llegó a crear
drop function if exists public.ciclico_pendientes_de(text, smallint);

-- Calcula el valor inicial de las fichas que ya existen
update public.ciclico_fichas f
   set lineas_pendientes = public.ciclico_pendientes_de(f.load_code, f.check_status, f.order_status)
 where f.lineas_pendientes is distinct from public.ciclico_pendientes_de(f.load_code, f.check_status, f.order_status);

-- Posición inicial de los contadores que ya están En progreso
update public.ciclico_fichas f
   set ultima_ubic = x.ubic_code, ultima_ubic_en = x.t
  from (
    select distinct on (l.load_code) l.load_code, l.ubic_code,
           case l.check_status when 1 then l.date_time_1 when 2 then l.date_time_2 else l.date_time_3 end as t
      from public.ciclico_lineas l
      join public.ciclico_fichas f2 on f2.load_code = l.load_code and f2.check_status = l.check_status
     where f2.order_status = 2
       and (case l.check_status when 1 then l.check1_qty when 2 then l.check2_qty else l.check3_qty end) is not null
     order by l.load_code, t desc nulls last
  ) x
 where f.load_code = x.load_code and f.ultima_ubic is null;

update public.ciclico_fichas f
   set ultima_ubic = (
         select l.ubic_code from public.ciclico_lineas l
          where l.load_code = f.load_code and l.check_status = f.check_status
          order by l.id limit 1)
 where f.order_status = 2 and f.ultima_ubic is null;

-- ---------------------------------------------------------------------------------
-- Migración: la clave de carga ahora incluye la fecha de vencimiento
-- (ficha|ubicación|sku|lote → ficha|ubicación|sku|lote|vencimiento).
-- Mismo SKU + ubicación + lote con distinto vencimiento ya NO es duplicado.
-- Idempotente: solo toca las claves antiguas de 4 partes.
-- ---------------------------------------------------------------------------------
update public.ciclico_lineas
   set clave_carga = clave_carga || '|' || lower(regexp_replace(trim(coalesce(sku_fech_vencimiento, '')), '\s+', ' ', 'g'))
 where clave_carga is not null
   and array_length(string_to_array(clave_carga, '|'), 1) = 4;
