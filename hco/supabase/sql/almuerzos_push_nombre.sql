-- Agrega el nombre de la persona a almuerzo_push_tokens (correr una vez en Supabase → SQL Editor).
-- Lo mismo ya está incluido en almuerzos.sql.

-- Nombre de la persona dueña del token (copia de empleados.nombre para verlo directo en la tabla).
-- Se llena solo por trigger: al registrar el token, al cambiar de dueño y si cambia el nombre en empleados.
alter table public.almuerzo_push_tokens add column if not exists nombre text;

create or replace function public.almuerzo_push_tokens_poner_nombre()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  select e.nombre into new.nombre from public.empleados e where e.id = new.empleado_id;
  return new;
end;
$$;

drop trigger if exists almuerzo_push_tokens_nombre on public.almuerzo_push_tokens;
create trigger almuerzo_push_tokens_nombre
  before insert or update of empleado_id on public.almuerzo_push_tokens
  for each row execute function public.almuerzo_push_tokens_poner_nombre();

create or replace function public.almuerzo_empleado_nombre_cambio()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  update public.almuerzo_push_tokens set nombre = new.nombre where empleado_id = new.id;
  return null;
end;
$$;

drop trigger if exists almuerzo_empleado_nombre_cambio on public.empleados;
create trigger almuerzo_empleado_nombre_cambio
  after update of nombre on public.empleados
  for each row when (old.nombre is distinct from new.nombre)
  execute function public.almuerzo_empleado_nombre_cambio();

-- Rellena los tokens que ya existían
update public.almuerzo_push_tokens t
   set nombre = e.nombre
  from public.empleados e
 where e.id = t.empleado_id and t.nombre is distinct from e.nombre;
