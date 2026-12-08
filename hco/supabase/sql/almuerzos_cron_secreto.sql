-- Arregla el 401 "No autorizado" del envío automático: la Edge Function valida el secreto
-- del cron directo contra el vault. Correr en Supabase → SQL Editor (ya incluido en almuerzos.sql).

-- Para la Edge Function: ¿el secreto que mandó pg_cron es el del vault? (solo service_role).
-- Así la función no depende de copiar el secreto a mano en ALMUERZO_CRON_SECRET.
create or replace function public.almuerzo_cron_secreto_ok(p_secreto text)
returns boolean
language plpgsql stable security definer
set search_path = public
as $$
begin
  return coalesce(length(p_secreto) >= 32 and exists (
    select 1 from vault.decrypted_secrets
     where name = 'almuerzo_cron_secret' and decrypted_secret = p_secreto
  ), false);
end;
$$;
revoke all on function public.almuerzo_cron_secreto_ok(text) from public, anon, authenticated;
grant execute on function public.almuerzo_cron_secreto_ok(text) to service_role;

