-- =====================================================================
-- VERSIONES DE IT (Instructivos de Trabajo) - Lista maestra F-QHSE-0075
-- =====================================================================
-- Cómo usarlo: Supabase Dashboard → SQL Editor → pegar todo → Run.
-- Es seguro ejecutarlo varias veces (no duplica nada).
--
-- versiones_it            → una fila por IT (su versión vigente)
-- versiones_it_historial  → cada versión publicada de cada IT (trazabilidad)
-- v_versiones_it          → vista con el nombre del área y el aging calculado
--
-- Aging de actualización = (fecha_ultima_revision + 365) - HOY()
--   No se guarda en la tabla (cambiaría todos los días): lo calcula la app
--   y la vista v_versiones_it.
--
-- Para cargar el Excel: Table Editor → versiones_it → Insert → Import CSV
-- con estas columnas: codigo, titulo, version_vigente, fecha_anterior_version,
-- fecha_ultima_version, fecha_ultima_revision, proceso, area_id, driver,
-- tiempo_ciclo, productividad, metodo, estado
-- (o usar el botón "Importar Excel" del módulo).
-- =====================================================================

create extension if not exists pgcrypto;

create table if not exists public.versiones_it (
  id                      uuid primary key default gen_random_uuid(),
  codigo                  text not null,
  titulo                  text not null,
  version_vigente         text,
  fecha_anterior_version  date,
  fecha_ultima_version    date,
  fecha_ultima_revision   date,
  proceso                 text,
  area_id                 integer references public.areas(id) on delete set null,
  driver                  text,
  tiempo_ciclo            text,
  productividad           text,
  metodo                  text,
  estado                  text not null default 'Activo',
  -- Campos adicionales
  responsable             text,          -- dueño / elaborador de la IT
  enlace_documento        text,          -- link al PDF o Drive de la versión vigente
  observaciones           text,
  -- Auditoría
  usuario_registra        text,
  fecha_registro          timestamptz not null default now(),
  usuario_actualiza       text,
  fecha_actualiza         timestamptz,
  updated_at              timestamptz not null default now()
);

create unique index if not exists versiones_it_codigo_unico on public.versiones_it (upper(codigo));
create index if not exists versiones_it_area_idx on public.versiones_it (area_id);

alter table public.versiones_it drop constraint if exists versiones_it_estado_check;
alter table public.versiones_it add constraint versiones_it_estado_check
  check (estado in ('Activo', 'Inactivo'));

-- Historial de versiones publicadas
create table if not exists public.versiones_it_historial (
  id               uuid primary key default gen_random_uuid(),
  it_id            uuid not null references public.versiones_it(id) on delete cascade,
  version          text not null,
  fecha_version    date,
  fecha_revision   date,
  motivo_cambio    text,
  enlace_documento text,
  usuario_registra text,
  fecha_registro   timestamptz not null default now()
);

create index if not exists versiones_it_historial_it_idx
  on public.versiones_it_historial (it_id, fecha_version desc);

-- updated_at automático
create or replace function public.versiones_it_set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_versiones_it_updated_at on public.versiones_it;
create trigger trg_versiones_it_updated_at
  before update on public.versiones_it
  for each row execute function public.versiones_it_set_updated_at();

-- Vista con área y aging (días que faltan para la próxima revisión; negativo = vencida)
create or replace view public.v_versiones_it with (security_invoker = true) as
select
  v.*,
  a.nombre as area_nombre,
  case when v.fecha_ultima_revision is null then null
       else (v.fecha_ultima_revision + 365) - (now() at time zone 'America/Lima')::date
  end as aging_actualizacion
from public.versiones_it v
left join public.areas a on a.id = v.area_id;

-- Seguridad: usuarios con sesión pueden ver, registrar y actualizar
alter table public.versiones_it enable row level security;
alter table public.versiones_it_historial enable row level security;

drop policy if exists "versiones_it_select" on public.versiones_it;
create policy "versiones_it_select" on public.versiones_it
  for select to authenticated using (true);
drop policy if exists "versiones_it_insert" on public.versiones_it;
create policy "versiones_it_insert" on public.versiones_it
  for insert to authenticated with check (true);
drop policy if exists "versiones_it_update" on public.versiones_it;
create policy "versiones_it_update" on public.versiones_it
  for update to authenticated using (true) with check (true);

drop policy if exists "versiones_it_hist_select" on public.versiones_it_historial;
create policy "versiones_it_hist_select" on public.versiones_it_historial
  for select to authenticated using (true);
drop policy if exists "versiones_it_hist_insert" on public.versiones_it_historial;
create policy "versiones_it_hist_insert" on public.versiones_it_historial
  for insert to authenticated with check (true);
drop policy if exists "versiones_it_hist_update" on public.versiones_it_historial;
create policy "versiones_it_hist_update" on public.versiones_it_historial
  for update to authenticated using (true) with check (true);
drop policy if exists "versiones_it_hist_delete" on public.versiones_it_historial;
create policy "versiones_it_hist_delete" on public.versiones_it_historial
  for delete to authenticated using (true);

-- Después de importar el Excel: crea en el historial la versión vigente de cada IT
-- (solo para las IT que aún no tienen historial).
insert into public.versiones_it_historial (it_id, version, fecha_version, fecha_revision, motivo_cambio, usuario_registra)
select v.id, v.version_vigente, v.fecha_ultima_version, v.fecha_ultima_revision, 'Carga inicial (lista maestra)', 'SISTEMA'
from public.versiones_it v
where v.version_vigente is not null
  and not exists (select 1 from public.versiones_it_historial h where h.it_id = v.id);
