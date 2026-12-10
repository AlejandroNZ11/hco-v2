-- =================================================================================
-- CONTEO CÍCLICO · VACIAR el maestro de SKU (ciclico_maestro)
-- ⚠ BORRA TODOS LOS SKU DEL MAESTRO. No se puede deshacer.
--   Antes: en la pantalla Maestro SKU → "Exportar" para tener una copia en Excel.
-- Pegar TODO en Supabase → SQL Editor → Run.
--
-- Se usa DELETE (no TRUNCATE) a propósito:
--   · el trigger anota cada SKU en registros_eliminados → los celulares lo quitan de su caché
--     ("Agregar línea" sin internet ya no ofrece SKU borrados);
--   · el historial guarda la BAJA de cada SKU con sus datos (descripción, UM, factor, precio…);
--   · el Dashboard recibe los eventos en vivo y deja de usar esos precios.
-- Las fichas y líneas ya cargadas NO cambian (guardan su propia descripción, UM y factor).
-- =================================================================================

begin;

-- Nombre que queda en el historial como "usuario" de la baja
select set_config('ciclico.usuario_nombre', 'SQL Editor (vaciado del maestro)', true);

-- Cuántos hay antes
select count(*) as sku_antes from public.ciclico_maestro;

delete from public.ciclico_maestro;

-- Debe dar 0
select count(*) as sku_despues from public.ciclico_maestro;

commit;

-- ---------------------------------------------------------------------------------
-- OPCIONAL: borrar también el historial de cambios del maestro (quite los "--" para usarlo).
-- Solo si quiere empezar de cero sin rastro; normalmente conviene conservarlo.
-- ---------------------------------------------------------------------------------
-- delete from public.ciclico_maestro_historial;
