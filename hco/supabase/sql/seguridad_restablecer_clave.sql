-- =========================================================================================
-- SEGURIDAD: solo un SUPERADMIN activo puede restablecer la clave de otra persona
-- =========================================================================================
-- Correr en Supabase → SQL Editor CUANTO ANTES. No depende de publicar la app: el botón
-- "Restablecer Clave" sigue funcionando igual. Se puede correr varias veces.
--
-- Antes la función no revisaba quién la llamaba: cualquiera que pudiera ejecutarla podía cambiar
-- la clave de cualquier usuario, incluido un SUPERADMIN.
-- =========================================================================================

create or replace function public.restablecer_clave_admin(user_id uuid, nueva_clave text)
returns void
language plpgsql security definer
set search_path = public, extensions, pg_temp
as $$
begin
  if not exists (
    select 1 from public.empleados e
    where e.id = auth.uid()
      and upper(trim(coalesce(e.rol::text, ''))) = 'SUPERADMIN'
      and upper(trim(coalesce(e.estado::text, ''))) <> 'INACTIVO'
  ) then
    raise exception 'Solo un SUPERADMIN puede restablecer claves.' using errcode = '42501';
  end if;

  if length(trim(coalesce(nueva_clave, ''))) < 6 then
    raise exception 'La nueva clave debe tener al menos 6 caracteres.' using errcode = 'P0001';
  end if;

  update auth.users u
  set encrypted_password = crypt(nueva_clave, gen_salt('bf'))
  where u.id = restablecer_clave_admin.user_id;

  if not found then
    raise exception 'Este usuario no tiene cuenta de acceso.' using errcode = 'P0001';
  end if;
end;
$$;

-- Sin sesión iniciada ni siquiera se puede llamar
revoke all on function public.restablecer_clave_admin(uuid, text) from public, anon;
grant execute on function public.restablecer_clave_admin(uuid, text) to authenticated;

-- Comprobación: debe salir  anon = false,  con_sesion = true,  protegida = true
select has_function_privilege('anon', p.oid, 'execute')          as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as con_sesion,
       p.prosrc like '%Solo un SUPERADMIN%'                      as protegida
from pg_proc p
where p.oid = 'public.restablecer_clave_admin(uuid, text)'::regprocedure;
