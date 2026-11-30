-- =====================================================================
-- TARJETAS DE ANOMALÍAS (migración desde Apps Script / hoja REGISTRO ANOMALIAS)
-- =====================================================================
-- Cómo usarlo: Supabase Dashboard → SQL Editor → pegar todo → Run.
-- Es seguro ejecutarlo varias veces (no duplica nada).
--
-- Catálogos que ya existen y se usan desde la app:
--   reason_code          (id_reason, reason_code, descripcion, tipo)
--   ubicaciones_almacen  (id_ubicacion, ubicacion, id_zonas, zona_asignada, estado)
--   zona_almacen         (id_zonas, zona_asignada, personal_asignado, id_personal_asignado)
--   empleados / areas
--
-- Estados (columna estado):
--   ANOMALIA    → recién registrada (sin fecha planificada)
--   EN PROCESO  → tiene fecha planificada (≤ 3 meses)
--   FUTURO      → la fecha planificada supera 3 meses
--   ATRASADO    → hoy > fecha planificada vigente (automático)
--   CANCELADO   → cancelada manualmente (comentario obligatorio)
--   CERRADO     → cerrada con foto de cierre
--
-- Fecha planificada vigente = tercera (elevación) ?? segunda ?? primera.
-- =====================================================================

create sequence if not exists public.tarjetas_anomalias_correlativo_seq;

create table if not exists public.tarjetas_anomalias (
  id                                    uuid primary key default gen_random_uuid(),
  id_anomalia                           text unique,                 -- A-1, A-2, ... (trigger)
  fecha_registro                        timestamp not null default (now() at time zone 'America/Lima'),  -- hora Lima

  -- Quién registra
  usuario_registro_id                   uuid,
  usuario_registro                      text,
  area_registro_id                      integer,
  area_registro                         text,
  jefe_directo_id                       uuid,
  jefe_directo                          text,

  -- Clasificación
  tipo_tarjeta                          text,                        -- SEGURIDAD | OPERACION | NO CONFORME | MANTENIMIENTO
  reason_code                           text,
  descripcion_reason                    text,
  fuente                                text,

  -- Ubicación
  id_ubicacion                          bigint,
  ubicacion                             text,
  id_zonas                              bigint,
  zona_asignada                         text,

  -- Detalle
  descripcion                           text,
  foto_inicial                          text,                        -- URL de Google Drive

  -- Seguimiento
  estado                                text not null default 'ANOMALIA',
  usuario_asignado_id                   uuid,                        -- dueño de la zona
  usuario_asignado                      text,
  area_responsable_id                   integer,
  area_responsable                      text,
  responsable_cierre_id                 uuid,                        -- quien debe cerrar (principal)
  responsable_cierre                    text,
  nivel_riesgo                          text,                        -- ALTO | MEDIO | BAJO (solo SEGURIDAD)
  empresa_responsable                   text,                        -- CEVA | 3M
  estado_seguridad                      text,                        -- POR VALIDAR | VALIDADO (solo SEGURIDAD)
  validado_por                          text,
  fecha_validacion                      timestamp  ,

  -- Planificación
  fecha_en_proceso                      timestamp  ,
  fecha_planificada                     date,
  segunda_fecha_planificada             date,
  comentario_segunda_fecha_planificada  text,
  tercera_fecha_planificada_elevacion   date,
  comentario_tercera_fecha_planificada_elevacion text,
  correo_elevacion_enviado              boolean not null default false,

  -- Cierre / cancelación
  fecha_cierre                          timestamp  ,
  foto_cierre                           text,                        -- URL de Google Drive
  cerrado_por                           text,
  fecha_cancelacion                     date,
  comentario_cancelacion                text,

  -- Auditoría
  usuario_actualiza                     text,
  fechahora_actualiza                   timestamp  ,
  updated_at                            timestamptz not null default now()
);

create index if not exists idx_tarjetas_anomalias_fecha on public.tarjetas_anomalias (fecha_registro desc);
create index if not exists idx_tarjetas_anomalias_estado on public.tarjetas_anomalias (estado);
create index if not exists idx_tarjetas_anomalias_resp on public.tarjetas_anomalias (responsable_cierre_id);
create index if not exists idx_tarjetas_anomalias_updated_at on public.tarjetas_anomalias (updated_at);

-- ---------------------------------------------------------------------
-- Correlativo A-n (lo asigna la base, así no se repite aunque registren
-- varias personas a la vez o se suban registros hechos sin internet)
-- ---------------------------------------------------------------------
create or replace function public.asignar_id_anomalia()
returns trigger
language plpgsql
as $$
begin
  if new.id_anomalia is null or new.id_anomalia = '' or new.id_anomalia = 'PENDIENTE' then
    new.id_anomalia := 'A-' || nextval('public.tarjetas_anomalias_correlativo_seq');
  end if;
  return new;
end;
$$;

drop trigger if exists trg_tarjetas_anomalias_id on public.tarjetas_anomalias;
create trigger trg_tarjetas_anomalias_id
  before insert on public.tarjetas_anomalias
  for each row execute function public.asignar_id_anomalia();

-- Si se importan anomalías antiguas (A-1 ... A-500), el correlativo continúa desde el mayor
select setval(
  'public.tarjetas_anomalias_correlativo_seq',
  greatest(
    coalesce((select max((regexp_match(id_anomalia, '^A-(\d+)$'))[1]::bigint) from public.tarjetas_anomalias), 0),
    1
  ),
  (select count(*) > 0 from public.tarjetas_anomalias where id_anomalia ~ '^A-\d+$')
);

-- updated_at automático (sincronización incremental)
create or replace function public.tocar_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_tarjetas_anomalias_updated_at on public.tarjetas_anomalias;
create trigger trg_tarjetas_anomalias_updated_at
  before insert or update on public.tarjetas_anomalias
  for each row execute function public.tocar_updated_at();

-- ---------------------------------------------------------------------
-- ATRASADO automático: EN PROCESO / FUTURO cuya fecha vigente ya pasó
-- ---------------------------------------------------------------------
create or replace function public.actualizar_anomalias_atrasadas()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  update public.tarjetas_anomalias
     set estado = 'ATRASADO'
   where estado in ('EN PROCESO', 'FUTURO')
     and coalesce(tercera_fecha_planificada_elevacion, segunda_fecha_planificada, fecha_planificada)
         < (now() at time zone 'America/Lima')::date;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Ejecutarla todos los días a las 00:05 de Lima (05:05 UTC). Requiere la extensión pg_cron
-- (Dashboard → Database → Extensions → pg_cron). Si no la activas, la app igual muestra
-- ATRASADO en pantalla porque lo calcula al leer.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'anomalias_atrasadas';
    perform cron.schedule('anomalias_atrasadas', '5 5 * * *', 'select public.actualizar_anomalias_atrasadas()');
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Seguridad: cualquier usuario con sesión puede ver, registrar y actualizar
-- (los permisos por rol se aplican en la app, igual que en sugerencias)
-- ---------------------------------------------------------------------
alter table public.tarjetas_anomalias enable row level security;

drop policy if exists "tarjetas_anomalias_select" on public.tarjetas_anomalias;
create policy "tarjetas_anomalias_select" on public.tarjetas_anomalias
  for select to authenticated using (true);

drop policy if exists "tarjetas_anomalias_insert" on public.tarjetas_anomalias;
create policy "tarjetas_anomalias_insert" on public.tarjetas_anomalias
  for insert to authenticated with check (true);

drop policy if exists "tarjetas_anomalias_update" on public.tarjetas_anomalias;
create policy "tarjetas_anomalias_update" on public.tarjetas_anomalias
  for update to authenticated using (true) with check (true);

-- Catálogos de lectura (por si aún no tienen política de SELECT)
do $$
declare
  t text;
begin
  foreach t in array array['reason_code', 'ubicaciones_almacen', 'zona_almacen'] loop
    if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = t) then
      execute format('alter table public.%I enable row level security', t);
      if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_select_auth') then
        execute format('create policy %I on public.%I for select to authenticated using (true)', t || '_select_auth', t);
      end if;
    end if;
  end loop;
end $$;

-- Tiempo real
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tarjetas_anomalias'
  ) then
    alter publication supabase_realtime add table public.tarjetas_anomalias;
  end if;
  alter table public.tarjetas_anomalias replica identity full;
end $$;
