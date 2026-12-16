-- =====================================================================
-- DETECTAR PERSONAL (Visión Artificial): permite guardar sus eventos
-- =====================================================================
-- Cómo usarlo: Supabase Dashboard → SQL Editor → pegar todo → Run.
-- Requiere haber ejecutado antes vision_cv.sql. Es seguro ejecutarlo varias veces.
--
-- No crea tablas: cada "Personal no reconocido" es una fila de vision_eventos con
-- module = 'personal' y la foto en Google Drive, igual que los demás módulos.
-- Los rostros del personal NO se guardan en Supabase: se calculan en cada equipo
-- a partir de empleados.foto_url.
-- =====================================================================
alter table public.vision_eventos drop constraint if exists vision_eventos_module_chk;
alter table public.vision_eventos add constraint vision_eventos_module_chk check (module in (
  'epp','conteo_objetos','aforo','ergonomia','montacargas','pasillos','ocr','celular','fatiga','personal'));
