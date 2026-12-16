-- =====================================================================
-- VISIÓN POR COMPUTADORA v2 (9 módulos, offline-first, evidencia en Drive)
-- =====================================================================
-- Cómo usarlo: Supabase Dashboard → SQL Editor → pegar todo → Run.
-- Es seguro ejecutarlo varias veces. NO toca las tablas del módulo anterior
-- (vision_epp_infracciones, vision_conteos, vision_aforo_eventos).
--
-- Flujo: el celular guarda cada evento en Dexie (IndexedDB) con un UUID propio,
-- sube la foto a Google Drive (Edge Function subir-drive, destino "vision_ia")
-- y luego inserta aquí. Como el id viene del celular, reintentar NO duplica.
--
-- Tablas:
--   vision_eventos          → 1 fila por evento confirmado de cualquier módulo
--   vision_camaras          → estado en vivo de cada cámara (latido cada ~30 s)
--   vision_config           → configuración (sitio, zonas, cámaras, reglas) en JSON
--   vision_config_historial → copia en cada cambio
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Eventos
-- ---------------------------------------------------------------------
create table if not exists public.vision_eventos (
  id              uuid primary key,                      -- lo genera el dispositivo
  module          text not null,
  event_type      text not null,
  severity        text not null default 'medium',
  camera_id       text not null,
  location_label  text,
  zone_id         text,
  track_id        integer,
  confidence      real,
  count_delta     integer not null default 0,            -- +1/-1 aforo, n conteo, ajustes
  message         text,
  metadata        jsonb not null default '{}'::jsonb,    -- ángulos, distancias, lectura OCR…
  created_at      timestamptz not null,                  -- momento de captura en el dispositivo
  received_at     timestamptz not null default now(),    -- llegada a Supabase
  drive_file_id   text,
  drive_url       text,
  image_url       text,                                  -- enlace lh3 para <img>
  device_id       text,
  engine          text not null default 'local',
  registrado_por  uuid default auth.uid(),
  estado          text not null default 'abierto',
  revisado_por    uuid,
  revisado_en     timestamptz,
  nota_revision   text,
  constraint vision_eventos_module_chk check (module in (
    'epp','conteo_objetos','aforo','ergonomia','montacargas','pasillos','ocr','celular','fatiga','personal')),
  constraint vision_eventos_severity_chk check (severity in ('info','low','medium','high','critical')),
  constraint vision_eventos_estado_chk check (estado in ('abierto','en_revision','cerrado','falso_positivo')),
  constraint vision_eventos_engine_chk check (engine in ('local','remote'))
);

create index if not exists vision_eventos_created_idx on public.vision_eventos (created_at desc);
create index if not exists vision_eventos_mod_idx     on public.vision_eventos (module, created_at desc);
create index if not exists vision_eventos_cam_idx     on public.vision_eventos (camera_id, created_at desc);
create index if not exists vision_eventos_abiertos    on public.vision_eventos (module, created_at desc)
  where estado = 'abierto';

-- ---------------------------------------------------------------------
-- 2) Estado de cámaras (latido)
-- ---------------------------------------------------------------------
create table if not exists public.vision_camaras (
  camera_id      text primary key,
  module         text,
  estado         text not null default 'offline',
  fps            real,
  ms_inferencia  real,
  pendientes     integer not null default 0,
  bateria        real,
  cargando       boolean,
  throttle       text,
  mensaje        text,
  device_id      text,
  ultima_senal   timestamptz not null default now(),
  registrado_por uuid default auth.uid(),
  constraint vision_camaras_estado_chk check (estado in ('online','paused','offline','error'))
);

-- ---------------------------------------------------------------------
-- 3) Configuración (igual que almacen_config)
-- ---------------------------------------------------------------------
create table if not exists public.vision_config (
  id              text primary key,
  config          jsonb not null,
  actualizado_por uuid,
  actualizado_en  timestamptz not null default now()
);

create table if not exists public.vision_config_historial (
  id              bigint generated always as identity primary key,
  config_id       text not null,
  config          jsonb not null,
  nota            text,
  actualizado_por uuid,
  actualizado_en  timestamptz not null default now()
);
create index if not exists vision_config_hist_idx on public.vision_config_historial (config_id, actualizado_en desc);

-- ---------------------------------------------------------------------
-- 4) Seguridad (RLS)
-- ---------------------------------------------------------------------
alter table public.vision_eventos          enable row level security;
alter table public.vision_camaras          enable row level security;
alter table public.vision_config           enable row level security;
alter table public.vision_config_historial enable row level security;

drop policy if exists "vision_eventos_select" on public.vision_eventos;
create policy "vision_eventos_select" on public.vision_eventos
  for select to authenticated using (true);

-- Solo se insertan eventos a nombre propio
drop policy if exists "vision_eventos_insert" on public.vision_eventos;
create policy "vision_eventos_insert" on public.vision_eventos
  for insert to authenticated with check (registrado_por = auth.uid());

-- La revisión la hace cualquier usuario con sesión, pero solo sobre estas columnas
drop policy if exists "vision_eventos_update" on public.vision_eventos;
create policy "vision_eventos_update" on public.vision_eventos
  for update to authenticated using (true) with check (true);
revoke update on public.vision_eventos from authenticated;
grant update (estado, revisado_por, revisado_en, nota_revision) on public.vision_eventos to authenticated;

drop policy if exists "vision_camaras_select" on public.vision_camaras;
create policy "vision_camaras_select" on public.vision_camaras for select to authenticated using (true);
drop policy if exists "vision_camaras_insert" on public.vision_camaras;
create policy "vision_camaras_insert" on public.vision_camaras for insert to authenticated with check (true);
drop policy if exists "vision_camaras_update" on public.vision_camaras;
create policy "vision_camaras_update" on public.vision_camaras for update to authenticated using (true) with check (true);

drop policy if exists "vision_config_select" on public.vision_config;
create policy "vision_config_select" on public.vision_config for select to authenticated using (true);
drop policy if exists "vision_config_insert" on public.vision_config;
create policy "vision_config_insert" on public.vision_config for insert to authenticated with check (true);
drop policy if exists "vision_config_update" on public.vision_config;
create policy "vision_config_update" on public.vision_config for update to authenticated using (true) with check (true);
drop policy if exists "vision_config_hist_select" on public.vision_config_historial;
create policy "vision_config_hist_select" on public.vision_config_historial for select to authenticated using (true);
drop policy if exists "vision_config_hist_insert" on public.vision_config_historial;
create policy "vision_config_hist_insert" on public.vision_config_historial for insert to authenticated with check (true);

-- ---------------------------------------------------------------------
-- 5) Adjuntar la foto a un evento ya insertado (cuando Drive falló y el
--    evento se registró primero sin imagen). Solo el autor del evento.
-- ---------------------------------------------------------------------
create or replace function public.vision_evento_adjuntar_foto(
  p_id uuid, p_drive_file_id text, p_drive_url text, p_image_url text
) returns void
language sql
security definer
set search_path = public
as $$
  update public.vision_eventos
     set drive_file_id = p_drive_file_id,
         drive_url     = p_drive_url,
         image_url     = p_image_url,
         metadata      = metadata - 'image_pending'
   where id = p_id
     and registrado_por = auth.uid();
$$;
revoke all on function public.vision_evento_adjuntar_foto(uuid, text, text, text) from public, anon;
grant execute on function public.vision_evento_adjuntar_foto(uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- 6) Aforo: saldo neto por cámara y por zona desde una fecha
--    (ingresos +1, salidas -1, ajustes/reconciliaciones ±n)
-- ---------------------------------------------------------------------
create or replace function public.vision_saldo_aforo(p_desde timestamptz)
returns table (camera_id text, zone_id text, location_label text,
               ingresos bigint, salidas bigint, ajustes bigint, saldo bigint, ultimo timestamptz)
language sql
stable
security invoker
set search_path = public
as $$
  select e.camera_id, e.zone_id, max(e.location_label),
         count(*) filter (where e.event_type = 'ingreso'),
         count(*) filter (where e.event_type = 'salida'),
         coalesce(sum(e.count_delta) filter (where e.event_type in ('ajuste_manual','reconciliacion')), 0),
         coalesce(sum(e.count_delta), 0),
         max(e.created_at)
    from public.vision_eventos e
   where e.module = 'aforo' and e.created_at >= p_desde
   group by e.camera_id, e.zone_id;
$$;
grant execute on function public.vision_saldo_aforo(timestamptz) to authenticated;

-- ---------------------------------------------------------------------
-- 7) Tiempo real (panel en vivo, estado de cámaras)
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['vision_eventos','vision_camaras'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 8) Mantenimiento: purga de eventos antiguos (programar con pg_cron si se desea)
-- ---------------------------------------------------------------------
create or replace function public.vision_eventos_purgar(p_dias integer default 180)
returns integer
language sql
security definer
set search_path = public
as $$
  with b as (delete from public.vision_eventos where created_at < now() - make_interval(days => p_dias) returning 1)
  select count(*)::int from b;
$$;
revoke all on function public.vision_eventos_purgar(integer) from public, anon, authenticated;
grant execute on function public.vision_eventos_purgar(integer) to service_role;
