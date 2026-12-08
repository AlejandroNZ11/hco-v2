-- =========================================================================================
-- almuerzo_push_tokens: horas en Lima + cerrar sesión ya no desactiva el token
-- Correr UNA SOLA VEZ en Supabase → SQL Editor (todo esto ya está incluido en almuerzos.sql).
-- =========================================================================================

-- Horas de almuerzo_push_tokens en hora de Lima (timestamp sin zona).
-- Si la tabla venía con timestamptz, se convierte una sola vez; si ya es timestamp, no se toca.
do $$
declare c text;
begin
  foreach c in array array['creado_en', 'ultimo_refresh', 'ultimo_envio'] loop
    if exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'almuerzo_push_tokens'
                  and column_name = c and data_type = 'timestamp with time zone') then
      execute format('alter table public.almuerzo_push_tokens alter column %I type timestamp using (%I at time zone %L)',
                     c, c, 'America/Lima');
    end if;
  end loop;
end $$;
alter table public.almuerzo_push_tokens alter column creado_en      set default (now() at time zone 'America/Lima');
alter table public.almuerzo_push_tokens alter column ultimo_refresh set default (now() at time zone 'America/Lima');

-- La app guarda ultimo_refresh en hora Lima
create or replace function public.almuerzo_registrar_token(p_token text, p_user_agent text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión.' using errcode = '42501';
  end if;
  if length(coalesce(p_token, '')) < 20 then
    raise exception 'Token inválido.' using errcode = '22023';
  end if;

  insert into public.almuerzo_push_tokens (token, empleado_id, user_agent, activo, ultimo_refresh, ultimo_error)
  values (p_token, auth.uid(), left(p_user_agent, 500), true, public.almuerzo_ahora(), null)
  on conflict (token) do update
    set empleado_id = excluded.empleado_id, user_agent = excluded.user_agent,
        activo = true, ultimo_refresh = public.almuerzo_ahora(), ultimo_error = null;

  return jsonb_build_object('ok', true);
end;
$$;

-- Cerrar sesión ya NO desactiva el token: el dispositivo sigue recibiendo los recordatorios de la
-- última persona que inició sesión en él (si otra persona entra, el token pasa a ella).
drop function if exists public.almuerzo_desactivar_token(text);

-- Corrige las horas que se guardaron en UTC (5 h adelantadas) antes de este cambio.
-- ⚠ Correr solo una vez.
update public.almuerzo_push_tokens
   set ultimo_refresh = ultimo_refresh - interval '5 hours'
 where ultimo_refresh >= creado_en + interval '4 hours 59 minutes';
update public.almuerzo_push_tokens
   set ultimo_envio = ultimo_envio - interval '5 hours'
 where ultimo_envio >= creado_en + interval '4 hours 59 minutes';

-- Reactiva los dispositivos que se habían desactivado por cerrar sesión
update public.almuerzo_push_tokens
   set activo = true, ultimo_error = null
 where not activo and ultimo_error = 'cierre de sesión';
