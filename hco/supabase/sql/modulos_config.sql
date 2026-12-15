-- =====================================================================
-- CONFIGURACIÓN DE MÓDULOS (Sistema → Configuración → Editar módulos)
-- =====================================================================
-- Cómo usarlo: Supabase Dashboard → SQL Editor → pegar todo → Run.
-- Es seguro ejecutarlo varias veces: no borra la configuración ya guardada.
--
-- Qué hace: guarda qué íconos del menú están activos y en qué horario, para TODOS los usuarios.
--   - La lista de módulos vive en la app (src/features/dashboard/modulosCatalogo.js). Aquí solo hay
--     filas de los módulos que alguna vez se editaron: sin fila = activo y todo el día.
--   - hora_inicio / hora_fin vacías = todo el día. Son horas de Perú (America/Lima). Si el inicio es
--     mayor que el fin, el horario cruza la medianoche (22:00 → 06:00).
--   - Lee cualquier usuario con sesión. Guarda solo el SUPERADMIN, validado aquí en el servidor.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Tabla
-- ---------------------------------------------------------------------
create table if not exists public.modulos_config (
  modulo_id       text primary key,
  activo          boolean not null default true,
  hora_inicio     time,
  hora_fin        time,
  actualizado_en  timestamptz not null default now(),
  actualizado_por uuid,
  constraint modulos_config_id_chk check (modulo_id ~ '^[a-z0-9_]{1,60}$'),
  constraint modulos_config_horario_chk check (
    (hora_inicio is null and hora_fin is null)
    or (hora_inicio is not null and hora_fin is not null and hora_inicio <> hora_fin)
  ),
  -- La pantalla de Configuración no puede ocultarse a sí misma
  constraint modulos_config_fijo_chk check (
    modulo_id <> 'configuracion' or (activo and hora_inicio is null)
  )
);

-- ---------------------------------------------------------------------
-- 2) Seguridad (RLS): desde el navegador solo se LEE; se guarda con la función de abajo
-- ---------------------------------------------------------------------
alter table public.modulos_config enable row level security;

revoke all on public.modulos_config from public, anon, authenticated;
grant select on public.modulos_config to authenticated;

drop policy if exists "modulos_config_select" on public.modulos_config;
create policy "modulos_config_select" on public.modulos_config
  for select to authenticated using (true);

-- ---------------------------------------------------------------------
-- 3) Guardar (solo SUPERADMIN). Se guardan todos los cambios o ninguno.
--    p_cambios = [{ "modulo_id": "lup", "activo": true, "hora_inicio": "08:00", "hora_fin": "17:00" }]
-- ---------------------------------------------------------------------
create or replace function public.modulos_config_guardar(p_cambios jsonb)
returns setof public.modulos_config
language plpgsql security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.empleados
    where id = auth.uid()
      and upper(trim(coalesce(estado, ''))) = 'ACTIVO'
      and upper(trim(coalesce(rol, ''))) = 'SUPERADMIN'
  ) then
    raise exception 'Solo el SUPERADMIN puede cambiar la configuración de módulos.' using errcode = '42501';
  end if;

  return query
  insert into public.modulos_config as m
    (modulo_id, activo, hora_inicio, hora_fin, actualizado_en, actualizado_por)
  select c.modulo_id, c.activo, c.hora_inicio, c.hora_fin, now(), auth.uid()
  from jsonb_to_recordset(p_cambios)
    as c(modulo_id text, activo boolean, hora_inicio time, hora_fin time)
  on conflict (modulo_id) do update
    set activo          = excluded.activo,
        hora_inicio     = excluded.hora_inicio,
        hora_fin        = excluded.hora_fin,
        actualizado_en  = excluded.actualizado_en,
        actualizado_por = excluded.actualizado_por
  returning m.*;
end;
$$;

revoke all on function public.modulos_config_guardar(jsonb) from public, anon;
grant execute on function public.modulos_config_guardar(jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- 4) Tiempo real: el menú abierto se actualiza solo
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'modulos_config'
  ) then
    alter publication supabase_realtime add table public.modulos_config;
  end if;
end $$;

-- Para que la API reconozca la función nueva de inmediato
notify pgrst, 'reload schema';

-- Verificación: debe salir 1 fila
select tablename as en_tiempo_real
from pg_publication_tables
where pubname = 'supabase_realtime' and tablename = 'modulos_config';
