-- =====================================================================
-- Zonas del almacén (zona_almacen): solo el personal del área BPE
-- puede cambiar el responsable de una zona.
-- Pantalla: /anomalias/zonas  (botón "Zonas" en Tracking de Anomalías)
-- Correr en el SQL Editor de Supabase.
-- =====================================================================

-- ¿Quien llama es del área BPE? (empleados.id = auth.uid())
create or replace function public.es_area_bpe()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.empleados e
    join public.areas a on a.id = e.area_id
    where e.id = auth.uid()
      and upper(trim(a.nombre)) = 'BPE'
  );
$$;

revoke all on function public.es_area_bpe() from public, anon;
grant execute on function public.es_area_bpe() to authenticated;

alter table public.zona_almacen enable row level security;

-- Leer: cualquier usuario con sesión (el registro de anomalías lo necesita)
drop policy if exists zona_almacen_select_auth on public.zona_almacen;
create policy zona_almacen_select_auth on public.zona_almacen
  for select to authenticated using (true);

-- Editar: solo BPE
drop policy if exists zona_almacen_update_bpe on public.zona_almacen;
create policy zona_almacen_update_bpe on public.zona_almacen
  for update to authenticated
  using (public.es_area_bpe())
  with check (public.es_area_bpe());

-- IMPORTANTE: las políticas se suman. Si zona_almacen ya tenía otra política
-- de UPDATE abierta a todos (p. ej. "using (true)"), cualquiera podría seguir
-- editando. Esta consulta las lista; borra las que no sean zona_almacen_update_bpe:
select policyname, cmd, roles, qual
from pg_policies
where schemaname = 'public' and tablename = 'zona_almacen'
order by cmd, policyname;
-- drop policy "<nombre>" on public.zona_almacen;
