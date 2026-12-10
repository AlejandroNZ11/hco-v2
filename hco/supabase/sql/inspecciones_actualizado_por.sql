-- =========================================================================================
-- INSPECCIONES MHE: quién y cuándo se EDITÓ un checklist (distinto de quién lo registró)
-- =========================================================================================
-- Correr ANTES de publicar el frontend: la app pide estas columnas al sincronizar.
-- Se puede correr varias veces sin problema.
-- =========================================================================================

alter table public.inspecciones add column if not exists actualizado_por_id uuid;
alter table public.inspecciones add column if not exists actualizado_por_nombre character varying;
alter table public.inspecciones add column if not exists actualizado_el timestamptz;
