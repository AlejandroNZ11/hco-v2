-- =========================================================================================
-- RECORDATORIOS PUSH DE TARJETAS DE ANOMALÍAS
-- Cada hora, de 8:00 a.m. a 6:00 p.m. (Lima), lunes a sábado, avisa a cada responsable_cierre
-- cuántas tarjetas tiene pendientes: "Diego, tienes 4 tarjetas de anomalías a tu nombre (2 atrasadas)".
--
-- Usa lo mismo que almuerzos:
--   · public.almuerzo_push_tokens  → un token por dispositivo (sirve para todos los módulos)
--   · vault 'almuerzo_cron_secret' → secreto para que pg_cron llame a la Edge Function
--   · Edge Function recordatorio-anomalias (supabase/functions/recordatorio-anomalias)
--
-- Requisito: haber corrido antes supabase/sql/almuerzos.sql (y almuerzos_cron_secreto.sql).
-- Correr en Supabase → SQL Editor. Se puede correr varias veces.
-- =========================================================================================

-- Pendiente de cerrar = estado ANOMALIA, EN PROCESO, FUTURO o ATRASADO (no CERRADO ni CANCELADO).

-- Índice para contar rápido las pendientes de cada responsable
create index if not exists idx_tarjetas_anomalias_resp_pendientes
  on public.tarjetas_anomalias (responsable_cierre_id)
  where upper(trim(estado)) in ('ANOMALIA', 'EN PROCESO', 'FUTURO', 'ATRASADO');

-- Para la Edge Function: un renglón por dispositivo activo de cada responsable con pendientes
-- (solo service_role). "atrasadas" incluye las EN PROCESO / FUTURO cuya fecha vigente ya pasó,
-- igual que la app lo calcula al leer.
create or replace function public.anomalias_tokens_pendientes()
returns table (token text, empleado_id uuid, nombre text, total int, atrasadas int)
language sql stable security definer
set search_path = public
as $$
  with pendientes as (
    select a.responsable_cierre_id as empleado_id,
           count(*)::int as total,
           count(*) filter (
             where upper(trim(a.estado)) = 'ATRASADO'
                or coalesce(a.tercera_fecha_planificada_elevacion, a.segunda_fecha_planificada, a.fecha_planificada)
                   < (now() at time zone 'America/Lima')::date
           )::int as atrasadas
    from public.tarjetas_anomalias a
    where a.responsable_cierre_id is not null
      and upper(trim(a.estado)) in ('ANOMALIA', 'EN PROCESO', 'FUTURO', 'ATRASADO')
    group by a.responsable_cierre_id
  )
  select t.token, e.id, e.nombre, p.total, p.atrasadas
  from pendientes p
  join public.empleados e on e.id = p.empleado_id and upper(trim(coalesce(e.estado, ''))) = 'ACTIVO'
  join public.almuerzo_push_tokens t on t.empleado_id = e.id and t.activo
$$;
revoke all on function public.anomalias_tokens_pendientes() from public, anon, authenticated;
grant execute on function public.anomalias_tokens_pendientes() to service_role;

-- pg_cron → Edge Function (mismo secreto del vault que almuerzos)
create or replace function public.anomalias_disparar_recordatorios()
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  v_secreto text;
begin
  select decrypted_secret into v_secreto
    from vault.decrypted_secrets
   where name = 'almuerzo_cron_secret';

  perform net.http_post(
    url := 'https://snzmglvicniapxizcdos.supabase.co/functions/v1/recordatorio-anomalias',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secreto),
    body := jsonb_build_object('origen', 'cron'),
    timeout_milliseconds := 30000
  );
  return 'disparado';
end;
$$;
revoke all on function public.anomalias_disparar_recordatorios() from public, anon, authenticated;

-- Cada hora en punto de 8:00 a.m. a 6:00 p.m. Lima, lunes a sábado.
-- pg_cron corre en UTC: Lima 08–18 h = UTC 13–23 h (mismo día).
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'anomalias_recordatorios';
  perform cron.schedule('anomalias_recordatorios', '0 13-23 * * 1-6', 'select public.anomalias_disparar_recordatorios()');
end $$;

-- Revisar:
--   select * from public.anomalias_tokens_pendientes();          -- a quién le llegaría
--   select public.anomalias_disparar_recordatorios();             -- enviar ahora (prueba)
--   select created at time zone 'America/Lima', status_code, left(content::text, 200)
--     from net._http_response order by created desc limit 5;
