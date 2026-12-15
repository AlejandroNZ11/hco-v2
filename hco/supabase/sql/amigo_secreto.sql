-- =====================================================================
-- AMIGO SECRETO (Excelencia Operativa) · sala en tiempo real
-- =====================================================================
-- Cómo usarlo: Supabase Dashboard → SQL Editor → pegar todo → Run.
-- Es seguro ejecutarlo varias veces: no borra salas, participantes ni resultados.
--
-- Flujo:
--   1. Sala ABIERTA  → cada persona que entra al módulo queda inscrita (amigo_secreto_entrar).
--   2. El SUPERADMIN cierra la puerta (amigo_secreto_cerrar): en ese momento el servidor sortea
--      TODO de una vez, con un único ciclo aleatorio A → B → C → … → A. Por eso nadie se saca a
--      sí mismo, nadie se repite y todos reciben a alguien, aunque aprieten a la vez.
--   3. Sala CERRADA  → el botón solo REVELA la asignación propia (amigo_secreto_revelar).
--
-- Tablas:
--   amigo_secreto_salas          → 1 sala activa a la vez (las anteriores quedan archivadas)
--   amigo_secreto_participantes  → quién entró (lo ve todo el personal, en vivo)
--   amigo_secreto_asignaciones   → quién le tocó a quién. SECRETA: sin permisos ni políticas para
--                                  el navegador y FUERA de Realtime. Solo la leen las funciones de
--                                  abajo, que devuelven únicamente la fila de quien pregunta.
--                                  NO agregarla a la publicación supabase_realtime.
--
-- Mínimo 4 participantes: con 3 y un solo ciclo, al ver tu amigo secreto ya deduces los demás.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Tablas
-- ---------------------------------------------------------------------
create table if not exists public.amigo_secreto_salas (
  id          uuid primary key default gen_random_uuid(),
  estado      text not null default 'abierta',
  activa      boolean not null default true,
  revelados   integer not null default 0,   -- cuántos ya apretaron el botón (sin decir quiénes)
  creada_en   timestamptz not null default now(),
  creada_por  uuid,
  cerrada_en  timestamptz,
  cerrada_por uuid,
  constraint amigo_secreto_salas_estado_chk check (estado in ('abierta', 'cerrada'))
);

-- Nunca hay dos salas activas a la vez
create unique index if not exists amigo_secreto_una_activa
  on public.amigo_secreto_salas (activa) where activa;

-- Nombre, cargo y foto se copian al entrar. empleado_id va sin clave foránea a propósito: si se
-- elimina un empleado, un borrado en cascada rompería el ciclo del sorteo.
create table if not exists public.amigo_secreto_participantes (
  sala_id     uuid not null references public.amigo_secreto_salas(id) on delete cascade,
  empleado_id uuid not null,
  nombre      text not null,
  cargo       text,
  foto_url    text,
  entro_en    timestamptz not null default now(),
  primary key (sala_id, empleado_id)
);

create table if not exists public.amigo_secreto_asignaciones (
  sala_id     uuid not null,
  empleado_id uuid not null,
  amigo_id    uuid not null,
  revelado_en timestamptz,
  primary key (sala_id, empleado_id),
  constraint amigo_secreto_sin_repetir unique (sala_id, amigo_id),
  constraint amigo_secreto_no_uno_mismo check (empleado_id <> amigo_id),
  constraint amigo_secreto_asig_persona_fk foreign key (sala_id, empleado_id)
    references public.amigo_secreto_participantes (sala_id, empleado_id) on delete cascade,
  constraint amigo_secreto_asig_amigo_fk foreign key (sala_id, amigo_id)
    references public.amigo_secreto_participantes (sala_id, empleado_id) on delete cascade
);

-- ---------------------------------------------------------------------
-- 2) Seguridad (RLS): desde el navegador solo se LEEN salas y participantes
-- ---------------------------------------------------------------------
alter table public.amigo_secreto_salas         enable row level security;
alter table public.amigo_secreto_participantes enable row level security;
alter table public.amigo_secreto_asignaciones  enable row level security;

revoke all on public.amigo_secreto_salas         from public, anon, authenticated;
revoke all on public.amigo_secreto_participantes from public, anon, authenticated;
revoke all on public.amigo_secreto_asignaciones  from public, anon, authenticated;
grant select on public.amigo_secreto_salas         to authenticated;
grant select on public.amigo_secreto_participantes to authenticated;

drop policy if exists "amigo_secreto_salas_select" on public.amigo_secreto_salas;
create policy "amigo_secreto_salas_select" on public.amigo_secreto_salas
  for select to authenticated using (true);

drop policy if exists "amigo_secreto_participantes_select" on public.amigo_secreto_participantes;
create policy "amigo_secreto_participantes_select" on public.amigo_secreto_participantes
  for select to authenticated using (true);

-- amigo_secreto_asignaciones: sin políticas ni permisos → nadie la lee desde el navegador

-- ---------------------------------------------------------------------
-- 3) Funciones internas (no se pueden llamar desde la app)
-- ---------------------------------------------------------------------
create or replace function public.amigo_secreto_minimo_()
returns integer language sql immutable as $$ select 4 $$;

-- Quién cuenta como personal: activo y con rol interno (EXTERNO no participa)
create or replace function public.amigo_secreto_es_personal_(p_estado text, p_rol text)
returns boolean
language sql immutable
as $$
  select upper(trim(coalesce(p_estado, ''))) = 'ACTIVO'
     and upper(trim(coalesce(p_rol, ''))) in ('USUARIO', 'ADMIN', 'SUPERVISOR', 'SUPERADMIN')
$$;

create or replace function public.amigo_secreto_es_superadmin_()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.empleados
    where id = auth.uid()
      and upper(trim(coalesce(estado, ''))) = 'ACTIVO'
      and upper(trim(coalesce(rol, ''))) = 'SUPERADMIN'
  )
$$;

-- ---------------------------------------------------------------------
-- 4) Funciones de la app
-- ---------------------------------------------------------------------

-- Todo lo que necesita la pantalla, en una sola consulta. `mi_amigo` solo viene si YA lo reveló.
create or replace function public.amigo_secreto_estado()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_sala public.amigo_secreto_salas;
begin
  if not exists (
    select 1 from public.empleados e
    where e.id = auth.uid() and public.amigo_secreto_es_personal_(e.estado, e.rol)
  ) then
    raise exception 'Tu usuario no está habilitado para el amigo secreto.' using errcode = '42501';
  end if;

  select * into v_sala from public.amigo_secreto_salas where activa;

  return jsonb_build_object(
    'yo', auth.uid(),
    'minimo', public.amigo_secreto_minimo_(),
    'es_superadmin', public.amigo_secreto_es_superadmin_(),
    'sala', case when v_sala.id is null then null else jsonb_build_object(
      'id', v_sala.id, 'estado', v_sala.estado, 'revelados', v_sala.revelados, 'cerrada_en', v_sala.cerrada_en
    ) end,
    'participantes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.empleado_id, 'nombre', p.nombre, 'cargo', p.cargo, 'foto_url', p.foto_url
             ) order by p.entro_en, p.empleado_id)
      from public.amigo_secreto_participantes p
      where p.sala_id = v_sala.id
    ), '[]'::jsonb),
    'mi_amigo', (
      select jsonb_build_object('id', p.empleado_id, 'nombre', p.nombre, 'cargo', p.cargo, 'foto_url', p.foto_url)
      from public.amigo_secreto_asignaciones a
      join public.amigo_secreto_participantes p on p.sala_id = a.sala_id and p.empleado_id = a.amigo_id
      where a.sala_id = v_sala.id
        and a.empleado_id = auth.uid()
        and a.revelado_en is not null
    )
  );
end;
$$;

-- Entrar a la sala. Con la puerta cerrada se rechaza aquí, en el servidor.
create or replace function public.amigo_secreto_entrar()
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_sala public.amigo_secreto_salas;
  v_emp  record;
begin
  select e.id, e.nombre, e.foto_url, c.nombre as cargo into v_emp
  from public.empleados e
  left join public.cargos c on c.id = e.cargo_id
  where e.id = auth.uid() and public.amigo_secreto_es_personal_(e.estado, e.rol);
  if not found then
    raise exception 'Tu usuario no está habilitado para el amigo secreto.' using errcode = '42501';
  end if;

  -- "for share": varios entran a la vez, pero nadie se cuela mientras se cierra la puerta
  select * into v_sala from public.amigo_secreto_salas where activa for share;
  if not found then
    raise exception 'Todavía no hay una sala abierta.' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.amigo_secreto_participantes
    where sala_id = v_sala.id and empleado_id = v_emp.id
  ) then
    return; -- ya estaba dentro
  end if;

  if v_sala.estado <> 'abierta' then
    raise exception 'La puerta ya está cerrada: no se puede entrar al sorteo.' using errcode = 'P0001';
  end if;

  insert into public.amigo_secreto_participantes (sala_id, empleado_id, nombre, cargo, foto_url, entro_en)
  values (v_sala.id, v_emp.id, coalesce(nullif(trim(v_emp.nombre), ''), 'Sin nombre'), v_emp.cargo, v_emp.foto_url, clock_timestamp())
  on conflict do nothing;
end;
$$;

-- Salir de la sala (uno mismo) o retirar a alguien (solo SUPERADMIN). Solo con la puerta abierta.
create or replace function public.amigo_secreto_salir(p_empleado_id uuid default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_sala    public.amigo_secreto_salas;
  v_persona uuid := coalesce(p_empleado_id, auth.uid());
begin
  if auth.uid() is null or (v_persona <> auth.uid() and not public.amigo_secreto_es_superadmin_()) then
    raise exception 'Solo el SUPERADMIN puede retirar a otra persona.' using errcode = '42501';
  end if;

  select * into v_sala from public.amigo_secreto_salas where activa for share;
  if not found or v_sala.estado <> 'abierta' then
    raise exception 'La puerta ya está cerrada: no se puede salir del sorteo.' using errcode = 'P0001';
  end if;

  delete from public.amigo_secreto_participantes
  where sala_id = v_sala.id and empleado_id = v_persona;
end;
$$;

-- Cerrar la puerta y sortear (solo SUPERADMIN)
create or replace function public.amigo_secreto_cerrar()
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_sala  public.amigo_secreto_salas;
  v_total integer;
begin
  if not public.amigo_secreto_es_superadmin_() then
    raise exception 'Solo el SUPERADMIN puede cerrar la puerta.' using errcode = '42501';
  end if;

  -- Espera a los que estén entrando en este instante y bloquea a los siguientes
  select * into v_sala from public.amigo_secreto_salas where activa for update;
  if not found then
    raise exception 'No hay una sala abierta.' using errcode = 'P0001';
  end if;
  if v_sala.estado <> 'abierta' then
    raise exception 'La puerta ya estaba cerrada.' using errcode = 'P0001';
  end if;

  select count(*) into v_total from public.amigo_secreto_participantes where sala_id = v_sala.id;
  if v_total < public.amigo_secreto_minimo_() then
    raise exception 'Se necesitan al menos % participantes (hay %).', public.amigo_secreto_minimo_(), v_total
      using errcode = 'P0001';
  end if;

  -- Orden al azar (gen_random_uuid es criptográfico) y cada uno regala al siguiente; el último, al primero
  with orden as materialized (
    select p.empleado_id, row_number() over (order by gen_random_uuid()) as n
    from public.amigo_secreto_participantes p
    where p.sala_id = v_sala.id
  )
  insert into public.amigo_secreto_asignaciones (sala_id, empleado_id, amigo_id)
  select v_sala.id, a.empleado_id, b.empleado_id
  from orden a
  join orden b on b.n = a.n % v_total + 1
  order by a.empleado_id; -- que el orden físico de las filas no cuente el ciclo

  update public.amigo_secreto_salas
     set estado = 'cerrada', revelados = 0, cerrada_en = now(), cerrada_por = auth.uid()
   where id = v_sala.id;
end;
$$;

-- "Escoger amigo secreto": revela la asignación propia. Apretar otra vez devuelve la misma persona.
create or replace function public.amigo_secreto_revelar()
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_sala  public.amigo_secreto_salas;
  v_amigo jsonb;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión.' using errcode = '42501';
  end if;

  select * into v_sala from public.amigo_secreto_salas where activa for update;
  if not found or v_sala.estado <> 'cerrada' then
    raise exception 'Espera a que el SUPERADMIN cierre la puerta.' using errcode = 'P0001';
  end if;

  select jsonb_build_object('id', p.empleado_id, 'nombre', p.nombre, 'cargo', p.cargo, 'foto_url', p.foto_url)
    into v_amigo
  from public.amigo_secreto_asignaciones a
  join public.amigo_secreto_participantes p on p.sala_id = a.sala_id and p.empleado_id = a.amigo_id
  where a.sala_id = v_sala.id and a.empleado_id = auth.uid();
  if v_amigo is null then
    raise exception 'No estás en este sorteo.' using errcode = '42501';
  end if;

  update public.amigo_secreto_asignaciones
     set revelado_en = now()
   where sala_id = v_sala.id and empleado_id = auth.uid() and revelado_en is null;
  if found then
    update public.amigo_secreto_salas set revelados = revelados + 1 where id = v_sala.id;
  end if;

  return v_amigo;
end;
$$;

-- Quién falta (solo SUPERADMIN). falta = 'entrar' (personal activo que no está en la sala) o
-- 'escoger' (está en el sorteo y aún no aprieta el botón). Nunca dice quién le tocó a quién.
create or replace function public.amigo_secreto_faltantes()
returns table (empleado_id uuid, nombre text, cargo text, falta text)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_sala uuid;
begin
  if not public.amigo_secreto_es_superadmin_() then
    raise exception 'Solo el SUPERADMIN puede ver quién falta.' using errcode = '42501';
  end if;
  select s.id into v_sala from public.amigo_secreto_salas s where s.activa;
  if v_sala is null then return; end if;

  return query
  select e.id, e.nombre::text, c.nombre::text, 'entrar'::text
  from public.empleados e
  left join public.cargos c on c.id = e.cargo_id
  where public.amigo_secreto_es_personal_(e.estado, e.rol)
    and not exists (
      select 1 from public.amigo_secreto_participantes p where p.sala_id = v_sala and p.empleado_id = e.id
    )
  union all
  select p.empleado_id, p.nombre, p.cargo, 'escoger'::text
  from public.amigo_secreto_asignaciones a
  join public.amigo_secreto_participantes p on p.sala_id = a.sala_id and p.empleado_id = a.empleado_id
  where a.sala_id = v_sala and a.revelado_en is null
  order by 4, 2;
end;
$$;

-- Reabrir la puerta (solo SUPERADMIN) para quien llegó tarde. Solo si NADIE vio aún su resultado:
-- se descarta ese sorteo y se vuelve a sortear al cerrar.
create or replace function public.amigo_secreto_reabrir()
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_sala public.amigo_secreto_salas;
begin
  if not public.amigo_secreto_es_superadmin_() then
    raise exception 'Solo el SUPERADMIN puede reabrir la puerta.' using errcode = '42501';
  end if;
  select * into v_sala from public.amigo_secreto_salas where activa for update;
  if not found or v_sala.estado <> 'cerrada' then
    raise exception 'La puerta no está cerrada.' using errcode = 'P0001';
  end if;
  if v_sala.revelados > 0 then
    raise exception 'Ya hay personas que vieron su amigo secreto: no se puede reabrir.' using errcode = 'P0001';
  end if;

  delete from public.amigo_secreto_asignaciones where sala_id = v_sala.id;
  update public.amigo_secreto_salas
     set estado = 'abierta', cerrada_en = null, cerrada_por = null
   where id = v_sala.id;
end;
$$;

-- Empezar otro sorteo (solo SUPERADMIN): archiva la sala actual y abre una vacía
create or replace function public.amigo_secreto_nueva_sala()
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.amigo_secreto_es_superadmin_() then
    raise exception 'Solo el SUPERADMIN puede abrir una sala nueva.' using errcode = '42501';
  end if;
  update public.amigo_secreto_salas set activa = false where activa;
  insert into public.amigo_secreto_salas (creada_por) values (auth.uid());
end;
$$;

-- ---------------------------------------------------------------------
-- 5) Permisos de las funciones
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'amigo_secreto_minimo_()', 'amigo_secreto_es_personal_(text, text)', 'amigo_secreto_es_superadmin_()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;

  -- Solo con sesión (cada una valida el rol por dentro)
  foreach f in array array[
    'amigo_secreto_estado()', 'amigo_secreto_entrar()', 'amigo_secreto_salir(uuid)',
    'amigo_secreto_cerrar()', 'amigo_secreto_revelar()', 'amigo_secreto_faltantes()',
    'amigo_secreto_reabrir()', 'amigo_secreto_nueva_sala()'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 6) Tiempo real: SOLO salas y participantes (nunca asignaciones)
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['amigo_secreto_salas', 'amigo_secreto_participantes'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 7) Primera sala, abierta (solo si no hay ninguna activa)
-- ---------------------------------------------------------------------
insert into public.amigo_secreto_salas (estado)
select 'abierta'
where not exists (select 1 from public.amigo_secreto_salas where activa);

-- Para que la API reconozca las funciones nuevas de inmediato
notify pgrst, 'reload schema';

-- Verificación: deben salir 2 filas (salas y participantes), NUNCA asignaciones
select tablename as en_tiempo_real
from pg_publication_tables
where pubname = 'supabase_realtime' and tablename like 'amigo_secreto%'
order by 1;
