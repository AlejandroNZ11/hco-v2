-- =========================================================================
-- AUDITORÍA DE EMPLEADOS (módulo Usuarios)
-- Quién y cuándo registró / actualizó por última vez a cada empleado.
-- Ejecutar UNA vez en el SQL Editor de Supabase ANTES de publicar el front.
-- =========================================================================

alter table public.empleados
  add column if not exists usuario_registra  text,
  add column if not exists fecha_registra    timestamptz,
  add column if not exists usuario_actualiza text,
  add column if not exists fecha_actualiza   timestamptz;

-- Los registros nuevos toman la fecha/hora del servidor si el front no la envía.
-- (Se pone el default DESPUÉS de crear la columna para que los empleados existentes
--  queden en NULL y no aparezcan como "registrados hoy".)
alter table public.empleados
  alter column fecha_registra set default now();
