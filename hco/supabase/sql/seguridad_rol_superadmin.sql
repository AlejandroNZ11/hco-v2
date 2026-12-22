-- =========================================================================================
-- SEGURIDAD: solo un SUPERADMIN puede asignar o quitar el rol SUPERADMIN
-- =========================================================================================
-- Correr en Supabase → SQL Editor DESPUÉS de publicar la nueva versión de la app: la anterior podía
-- cambiar la sesión al usuario recién creado, y con esta regla no dejaría crear otro SUPERADMIN.
-- Se puede correr varias veces.
--
--   · Crear un empleado con rol SUPERADMIN, o cambiar un rol a/desde SUPERADMIN: solo SUPERADMIN.
--   · Los demás roles y los demás datos del empleado se siguen guardando igual que hoy.
--   · El SQL Editor y las Edge Functions (service_role) no se bloquean.
-- =========================================================================================

create or replace function public.empleados_proteger_superadmin()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_quien  text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
  v_antes  boolean := false;
  v_ahora  boolean := upper(trim(coalesce(new.rol::text, ''))) = 'SUPERADMIN';
begin
  if tg_op = 'UPDATE' then
    v_antes := upper(trim(coalesce(old.rol::text, ''))) = 'SUPERADMIN';
  end if;

  -- No se toca el rol SUPERADMIN, o no viene de la app (SQL Editor / service_role)
  if v_antes = v_ahora or v_quien not in ('anon', 'authenticated') then
    return new;
  end if;

  if not exists (
    select 1 from public.empleados e
    where e.id = auth.uid()
      and upper(trim(coalesce(e.rol::text, ''))) = 'SUPERADMIN'
      and upper(trim(coalesce(e.estado::text, ''))) <> 'INACTIVO'
  ) then
    raise exception 'Solo un SUPERADMIN puede asignar o quitar el rol SUPERADMIN.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

revoke all on function public.empleados_proteger_superadmin() from public, anon, authenticated;

drop trigger if exists empleados_proteger_superadmin on public.empleados;
create trigger empleados_proteger_superadmin
  before insert or update on public.empleados
  for each row execute function public.empleados_proteger_superadmin();

-- Para desactivar la regla si hiciera falta:
--   drop trigger if exists empleados_proteger_superadmin on public.empleados;

-- Comprobación: permisos actuales para crear/editar empleados (solo informativo)
select policyname, cmd, roles, qual, with_check
from pg_policies
where schemaname = 'public' and tablename = 'empleados'
order by cmd, policyname;
