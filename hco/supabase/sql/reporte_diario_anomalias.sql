-- =====================================================================
-- REPORTE DIARIO DE ANOMALÍAS – lunes a viernes 10:00 (hora de Lima)
-- Llama a la Edge Function reporte-diario-anomalias.
-- =====================================================================
-- Requisitos (Dashboard → Database → Extensions): pg_cron y pg_net activados.
--
-- ANTES de ejecutar este script:
--   1) Inventa un texto largo aleatorio (ej. 40+ caracteres) = TU_SECRETO.
--   2) Guárdalo como secreto de la función:
--        npx supabase secrets set REPORTE_ANOMALIAS_CRON_SECRET=TU_SECRETO
--   3) Reemplaza TU_SECRETO abajo (solo en el paso del Vault) y ejecuta todo en el SQL Editor.
--
-- 10:00 Lima = 15:00 UTC (Perú no tiene horario de verano).
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Guarda (o actualiza) el secreto en Vault para no dejarlo escrito en el job
do $$
declare
  v_id uuid;
begin
  select id into v_id from vault.secrets where name = 'reporte_anomalias_cron_secret';
  if v_id is null then
    perform vault.create_secret('TU_SECRETO', 'reporte_anomalias_cron_secret');
  else
    perform vault.update_secret(v_id, 'TU_SECRETO');
  end if;
end $$;

-- Función que dispara el envío (también sirve para probar a mano: select public.enviar_reporte_anomalias(true);)
create or replace function public.enviar_reporte_anomalias(forzar boolean default false)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_secreto text;
begin
  select decrypted_secret into v_secreto
    from vault.decrypted_secrets
   where name = 'reporte_anomalias_cron_secret';

  return net.http_post(
    url := 'https://snzmglvicniapxizcdos.supabase.co/functions/v1/reporte-diario-anomalias',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secreto),
    body := jsonb_build_object('forzar', forzar),
    timeout_milliseconds := 60000
  );
end;
$$;

-- Solo el servidor puede llamarla (no los usuarios de la app)
revoke all on function public.enviar_reporte_anomalias(boolean) from public, anon, authenticated;

-- Programación: lunes a viernes 15:00 UTC = 10:00 Lima
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'reporte_diario_anomalias';
  perform cron.schedule('reporte_diario_anomalias', '0 15 * * 1-5', 'select public.enviar_reporte_anomalias()');
end $$;

-- Comprobaciones útiles:
--   select * from cron.job where jobname = 'reporte_diario_anomalias';
--   select * from cron.job_run_details order by start_time desc limit 10;
--   select * from net._http_response order by created desc limit 5;   -- respuesta de la función
