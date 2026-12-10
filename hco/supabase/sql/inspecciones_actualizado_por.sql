-- =========================================================================================
-- INSPECCIONES MHE: quién y cuándo se EDITÓ un checklist (distinto de quién lo registró)
-- + horas en hora de Lima (timestamp SIN zona), igual que fecha_hora y revisado_el.
-- =========================================================================================
-- Correr ANTES de publicar el frontend: la app pide estas columnas al sincronizar.
-- Se puede correr varias veces sin problema.
-- =========================================================================================

alter table public.inspecciones add column if not exists actualizado_por_id uuid;
alter table public.inspecciones add column if not exists actualizado_por_nombre character varying;
alter table public.inspecciones add column if not exists actualizado_el timestamp;

-- chk_ant_fecha era timestamptz pero la app le manda la hora de Lima sin zona: Postgres la
-- tomaba como UTC y al mostrarla salía 5 horas antes. Se pasa a timestamp sin zona
-- recuperando la hora tal cual se envió (at time zone 'UTC').
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'inspecciones'
                and column_name = 'chk_ant_fecha' and data_type = 'timestamp with time zone') then
    alter table public.inspecciones
      alter column chk_ant_fecha type timestamp using (chk_ant_fecha at time zone 'UTC');
  end if;
end;
$$;
