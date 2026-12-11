-- =========================================================================================
-- SEGURIDAD: activar RLS en las tablas que el Security Advisor marca como CRÍTICO
-- ("RLS Disabled in Public").
-- =========================================================================================
-- Problema: sin RLS, cualquiera que tenga la URL del proyecto y la clave "anon" (que va dentro
-- del frontend publicado, es pública) puede LEER, EDITAR y BORRAR estas tablas sin iniciar sesión.
--
-- Qué hace este script (correr en el SQL Editor de Supabase, una sola vez; se puede repetir):
--   1. Activa RLS en cada tabla.
--   2. Crea una política "solo usuarios con sesión": los usuarios logueados en HCO siguen
--      leyendo y escribiendo igual que hoy; el acceso anónimo (sin login) queda bloqueado.
--   3. Quita los permisos de la clave anon sobre esas tablas.
--
-- No afecta: funciones/edge functions con service_role (se saltan RLS), ni el tiempo real
-- para usuarios logueados (Realtime respeta la política y la cumple).
-- Si una tabla no existe con ese nombre, se salta y se avisa (NOTICE).
-- =========================================================================================

do $$
declare
  t text;
begin
  foreach t in array array[
    'inspecciones', 'categorias_equipos', 'empresas_transporte', 'equipos', 'conductores',
    'respuestas_inspeccion', 'items_checklist', 'checklist_items', 'prestamos_historial', 'placas', 'clientes',
    'tipos_paleta', 'prestamos'
  ] loop
    if to_regclass('public.' || t) is null then
      raise notice 'Tabla public.% no existe, se salta', t;
      continue;
    end if;

    execute format('alter table public.%I enable row level security', t);

    execute format('drop policy if exists "hco_solo_con_sesion" on public.%I', t);
    execute format(
      'create policy "hco_solo_con_sesion" on public.%I for all to authenticated using (true) with check (true)',
      t
    );

    execute format('revoke all on table public.%I from anon', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);

    raise notice 'RLS activado en public.%', t;
  end loop;
end;
$$;

-- Verificación: todas deben salir con rls = true
select c.relname as tabla, c.relrowsecurity as rls
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'inspecciones', 'categorias_equipos', 'empresas_transporte', 'equipos', 'conductores',
    'respuestas_inspeccion', 'items_checklist', 'checklist_items', 'prestamos_historial', 'placas', 'clientes',
    'tipos_paleta', 'prestamos'
  )
order by 1;
