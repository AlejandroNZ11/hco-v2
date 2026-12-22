-- =========================================================================================
-- MÓDULO DE ALMUERZOS (reemplaza al Apps Script + Google Sheet "EXCEL ALMUERZOS")
-- =========================================================================================
-- Correr COMPLETO en el SQL Editor de Supabase. Se puede volver a correr sin romper nada.
--
-- Requisitos (Dashboard → Database → Extensions): pg_cron y pg_net activados
-- (ya lo están por el reporte de anomalías).
--
-- Hojas → tablas:
--   COMIDA             → almuerzo_menu      (una fila por semana + día + tipo de plato)
--   CONFIGURACION      → almuerzo_config    (una sola fila; "personal" se cuenta en vivo)
--   PEDIDOS_HISTORICO  → almuerzo_pedidos   (un pedido por persona y por fecha)
--   TOKENS_PUSH        → almuerzo_push_tokens
--   PEDIDOS_BACKUP     → ya no existe: los pedidos quedan como historial
--
-- Calendario automático (hora de Lima):
--   Lun–Vie 08:00  → Inactivo (cierre de pedidos)
--   Lun–Jue 14:00  → Activo para el día siguiente (si su menú existe)
--   Viernes 14:00  → no abre (falta el menú de la semana siguiente)
--   Sábado  08:00  → limpieza semanal (la pantalla queda vacía; los pedidos quedan como historial)
--   Menú nuevo guardado (sáb/dom o lunes antes de 08:00) → Activo para el Lunes
--   Recordatorios push cada 30 min mientras esté Activo, solo a quien no envió.
--
-- Pokayokes (los valida la base, no la pantalla):
--   · un pedido por persona y fecha (unique)          · solo platos válidos (check)
--   · el pedido se guarda con auth.uid()              · con el sistema Inactivo no se puede pedir
--   · solo se pide para un día que tiene menú         · menú: solo SUPERADMIN
--   · adicionales: SUPERADMIN y SUPERVISOR de RR.HH.
--   · Estado/Día: solo SUPERADMIN y SUPERVISOR        · el "actualizado por" lo pone el servidor
--   · menú completo (5 días × 4 platos) y calorías 0–3000 · no se edita el menú de semanas pasadas
--   · las tablas no se escriben directo desde el navegador: solo por estas funciones
-- =========================================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;


-- =========================================================================================
-- 1. TABLAS
-- =========================================================================================

create table if not exists public.almuerzo_menu (
  semana          date        not null,          -- lunes de la semana
  dia             smallint    not null,          -- 1 = Lunes … 5 = Viernes
  tipo            text        not null,          -- ENTRADA | FONDO_1 | FONDO_2 | DIETA
  nombre          text        not null,
  calorias        integer     not null,
  actualizado_por uuid        references public.empleados(id) on delete set null,
  actualizado_en  timestamp   not null default (now() at time zone 'America/Lima'),
  primary key (semana, dia, tipo),
  constraint almuerzo_menu_semana_lunes check (extract(isodow from semana) = 1),
  constraint almuerzo_menu_dia_valido   check (dia between 1 and 5),
  constraint almuerzo_menu_tipo_valido  check (tipo in ('ENTRADA', 'FONDO_1', 'FONDO_2', 'DIETA')),
  constraint almuerzo_menu_nombre       check (length(trim(nombre)) between 2 and 200),
  constraint almuerzo_menu_calorias     check (calorias between 0 and 3000)
);

create table if not exists public.almuerzo_config (
  id                     smallint    primary key default 1,
  estado                 text        not null default 'Inactivo',
  fecha_activa           date,                    -- fecha del almuerzo que se está pidiendo
  actualizado_por        uuid        references public.empleados(id) on delete set null,
  actualizado_por_nombre text,
  actualizado_en         timestamp   not null default (now() at time zone 'America/Lima'),
  ultima_limpieza        date,
  constraint almuerzo_config_una_fila check (id = 1),
  constraint almuerzo_config_estado   check (estado in ('Activo', 'Inactivo')),
  constraint almuerzo_config_activo_con_fecha check (estado = 'Inactivo' or fecha_activa is not null),
  constraint almuerzo_config_fecha_habil check (fecha_activa is null or extract(isodow from fecha_activa) between 1 and 5)
);

insert into public.almuerzo_config (id, estado, actualizado_por_nombre)
values (1, 'Inactivo', 'SISTEMA (instalación)')
on conflict (id) do nothing;

create table if not exists public.almuerzo_pedidos (
  id             bigint      generated always as identity primary key,
  empleado_id    uuid        not null references public.empleados(id) on delete cascade,
  fecha          date        not null,
  plato          text        not null,
  es_adicional   boolean     not null default false,
  registrado_por uuid        references public.empleados(id) on delete set null,
  creado_en      timestamp   not null default (now() at time zone 'America/Lima'),
  actualizado_en timestamp   not null default (now() at time zone 'America/Lima'),
  constraint almuerzo_pedidos_unico  unique (empleado_id, fecha),
  constraint almuerzo_pedidos_plato  check (plato in ('FONDO_1', 'FONDO_2', 'DIETA', 'ADICIONAL')),
  constraint almuerzo_pedidos_adicional check ((plato = 'ADICIONAL') = es_adicional),
  constraint almuerzo_pedidos_fecha_habil check (extract(isodow from fecha) between 1 and 5)
);

create index if not exists almuerzo_pedidos_fecha_idx on public.almuerzo_pedidos (fecha);

create table if not exists public.almuerzo_push_tokens (
  token           text        primary key,
  empleado_id     uuid        not null references public.empleados(id) on delete cascade,
  user_agent      text,
  activo          boolean     not null default true,
  creado_en       timestamp   not null default (now() at time zone 'America/Lima'),
  ultimo_refresh  timestamp   not null default (now() at time zone 'America/Lima'),
  ultimo_envio    timestamp,
  ultimo_error    text,
  constraint almuerzo_push_token_largo check (length(token) between 20 and 4096)
);

create index if not exists almuerzo_push_tokens_empleado_idx
  on public.almuerzo_push_tokens (empleado_id) where activo;

-- Horas de almuerzo_push_tokens en hora de Lima (timestamp sin zona).
-- Si la tabla venía con timestamptz, se convierte una sola vez; si ya es timestamp, no se toca.
do $$
declare c text;
begin
  foreach c in array array['creado_en', 'ultimo_refresh', 'ultimo_envio'] loop
    if exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'almuerzo_push_tokens'
                  and column_name = c and data_type = 'timestamp with time zone') then
      execute format('alter table public.almuerzo_push_tokens alter column %I type timestamp using (%I at time zone %L)',
                     c, c, 'America/Lima');
    end if;
  end loop;
end $$;
alter table public.almuerzo_push_tokens alter column creado_en      set default (now() at time zone 'America/Lima');
alter table public.almuerzo_push_tokens alter column ultimo_refresh set default (now() at time zone 'America/Lima');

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


-- =========================================================================================
-- 2. FUNCIONES DE APOYO
-- =========================================================================================

-- Fecha y hora actuales en Lima
create or replace function public.almuerzo_ahora()
returns timestamp
language sql stable
as $$ select (now() at time zone 'America/Lima') $$;

-- Lunes de la semana de una fecha
create or replace function public.almuerzo_lunes(p_fecha date)
returns date
language sql immutable
as $$ select p_fecha - (extract(isodow from p_fecha)::int - 1) $$;

create or replace function public.almuerzo_nombre_dia(p_fecha date)
returns text
language sql immutable
as $$
  select (array['Lunes','Martes','Miercoles','Jueves','Viernes','Sabado','Domingo'])[extract(isodow from p_fecha)::int]
$$;

-- Rol (en mayúsculas) del usuario conectado, solo si está Activo
create or replace function public.almuerzo_rol_actual()
returns text
language sql stable security definer
set search_path = public
as $$
  select upper(trim(coalesce(rol, '')))
  from public.empleados
  where id = auth.uid()
    and upper(trim(coalesce(estado, ''))) = 'ACTIVO'
$$;

create or replace function public.almuerzo_es_gestor()
returns boolean
language sql stable security definer
set search_path = public
as $$ select coalesce(public.almuerzo_rol_actual() in ('SUPERADMIN', 'SUPERVISOR'), false) $$;

create or replace function public.almuerzo_es_superadmin()
returns boolean
language sql stable security definer
set search_path = public
as $$ select coalesce(public.almuerzo_rol_actual() = 'SUPERADMIN', false) $$;

-- ¿Puede usar "Adicionar almuerzo" (ADICIONAL)? SUPERADMIN, o SUPERVISOR del área de RR.HH.
-- Reconoce el área como "RR.HH.", "RRHH", "RR. HH." o "Recursos Humanos".
create or replace function public.almuerzo_puede_adicionar()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select public.almuerzo_es_superadmin() or exists (
    select 1
    from public.empleados e
    join public.areas a on a.id = e.area_id
    where e.id = auth.uid()
      and public.almuerzo_rol_actual() = 'SUPERVISOR'
      and upper(regexp_replace(a.nombre::text, '[^[:alpha:]]', '', 'g')) ~ '(RRHH|RECURSOSHUMANOS)'
  )
$$;

-- ¿Este empleado debe pedir almuerzo? (cuenta para "personal" y recibe recordatorios)
create or replace function public.almuerzo_es_comensal(p_estado text, p_rol text)
returns boolean
language sql immutable
as $$
  select upper(trim(coalesce(p_estado, ''))) = 'ACTIVO'
     and upper(trim(coalesce(p_rol, ''))) in ('USUARIO', 'ADMIN', 'SUPERVISOR', 'SUPERADMIN')
$$;

-- ¿Hay menú completo (los 4 platos) para esa fecha?
create or replace function public.almuerzo_hay_menu_dia(p_fecha date)
returns boolean
language sql stable
set search_path = public
as $$
  select count(*) = 4
  from public.almuerzo_menu
  where semana = public.almuerzo_lunes(p_fecha)
    and dia = extract(isodow from p_fecha)::int
$$;

create or replace function public.almuerzo_hay_menu_semana(p_semana date)
returns boolean
language sql stable
set search_path = public
as $$ select count(*) = 20 from public.almuerzo_menu where semana = p_semana $$;

-- Menú de una semana con la misma forma que usaba el Apps Script:
-- { "Lunes": { entrada, calEntrada, fondo1, calFondo1, fondo2, calFondo2, dieta, calDieta }, … }
create or replace function public.almuerzo_menu_json(p_semana date)
returns jsonb
language sql stable
set search_path = public
as $$
  with dias(n, nombre) as (
    values (1, 'Lunes'), (2, 'Martes'), (3, 'Miercoles'), (4, 'Jueves'), (5, 'Viernes')
  )
  select jsonb_object_agg(x.nombre, x.platos order by x.n)
  from (
    select d.n, d.nombre,
           jsonb_build_object(
             'entrada',    max(m.nombre)   filter (where m.tipo = 'ENTRADA'),
             'calEntrada', max(m.calorias) filter (where m.tipo = 'ENTRADA'),
             'fondo1',     max(m.nombre)   filter (where m.tipo = 'FONDO_1'),
             'calFondo1',  max(m.calorias) filter (where m.tipo = 'FONDO_1'),
             'fondo2',     max(m.nombre)   filter (where m.tipo = 'FONDO_2'),
             'calFondo2',  max(m.calorias) filter (where m.tipo = 'FONDO_2'),
             'dieta',      max(m.nombre)   filter (where m.tipo = 'DIETA'),
             'calDieta',   max(m.calorias) filter (where m.tipo = 'DIETA')
           ) as platos
    from dias d
    left join public.almuerzo_menu m on m.semana = p_semana and m.dia = d.n
    group by d.n, d.nombre
  ) x
$$;

-- Semana del menú que se muestra: la de la fecha activa; sin fecha activa, la semana en curso
-- (sábado y domingo: la semana siguiente).
create or replace function public.almuerzo_semana_visible(p_fecha_activa date)
returns date
language sql stable
as $$
  select case
    when p_fecha_activa is not null then public.almuerzo_lunes(p_fecha_activa)
    when extract(isodow from public.almuerzo_ahora()) >= 6 then public.almuerzo_lunes(public.almuerzo_ahora()::date) + 7
    else public.almuerzo_lunes(public.almuerzo_ahora()::date)
  end
$$;

create or replace function public.almuerzo_config_json()
returns jsonb
language sql stable security definer
set search_path = public
as $$
  select jsonb_build_object(
    'estado',        c.estado,
    'fechaActiva',   c.fecha_activa,
    'diaActivo',     case when c.fecha_activa is null then '' else public.almuerzo_nombre_dia(c.fecha_activa) end,
    'semana',        public.almuerzo_semana_visible(c.fecha_activa),
    'actualizador',  coalesce(c.actualizado_por_nombre, '') ||
                     ' (' || to_char(c.actualizado_en, 'DD/MM/YYYY HH24:MI:SS') || ')',
    'actualizadoEn', c.actualizado_en
  )
  from public.almuerzo_config c
  where c.id = 1
$$;


-- =========================================================================================
-- 3. CAMBIOS DE ESTADO (los usan el calendario automático y el admin)
-- =========================================================================================

create or replace function public.almuerzo_set_config_(p_estado text, p_fecha date, p_quien uuid, p_quien_nombre text)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  update public.almuerzo_config
     set estado                 = p_estado,
         fecha_activa           = p_fecha,
         actualizado_por        = p_quien,
         actualizado_por_nombre = p_quien_nombre,
         actualizado_en         = public.almuerzo_ahora()
   where id = 1;
end;
$$;

-- 08:00 Lun–Vie: cierre de pedidos
create or replace function public.almuerzo_auto_cerrar()
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  v_fecha date;
begin
  select fecha_activa into v_fecha from public.almuerzo_config where id = 1;
  perform public.almuerzo_set_config_('Inactivo', v_fecha, null, 'SISTEMA (cierre 08:00)');
  return 'cerrado';
end;
$$;

-- 14:00 Lun–Jue: abre el día siguiente (si tiene menú)
create or replace function public.almuerzo_auto_abrir()
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  v_destino date := public.almuerzo_ahora()::date + 1;
begin
  if extract(isodow from v_destino) not between 2 and 5 then
    return 'sin apertura: el día siguiente no es Martes–Viernes';
  end if;

  if not public.almuerzo_hay_menu_dia(v_destino) then
    return 'sin apertura: no hay menú para ' || v_destino;
  end if;

  perform public.almuerzo_set_config_('Activo', v_destino, null, 'SISTEMA (apertura 14:00)');
  return 'abierto para ' || v_destino;
end;
$$;

-- Abre el Lunes si ya estamos en la ventana sábado 08:00 → lunes 08:00 y el menú de esa semana
-- está completo. La llaman la limpieza del sábado y el guardado del menú.
create or replace function public.almuerzo_intentar_abrir_lunes()
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  v_ahora  timestamp := public.almuerzo_ahora();
  v_dow    int       := extract(isodow from v_ahora)::int;
  v_lunes  date;
  v_config public.almuerzo_config;
begin
  if v_dow = 6 and v_ahora::time >= time '08:00' then
    v_lunes := v_ahora::date + 2;
  elsif v_dow = 7 then
    v_lunes := v_ahora::date + 1;
  elsif v_dow = 1 and v_ahora::time < time '08:00' then
    v_lunes := v_ahora::date;
  else
    return 'fuera de la ventana sábado 08:00 – lunes 08:00';
  end if;

  if not public.almuerzo_hay_menu_semana(v_lunes) then
    return 'falta el menú completo de la semana ' || v_lunes;
  end if;

  select * into v_config from public.almuerzo_config where id = 1;
  if v_config.estado = 'Activo' and v_config.fecha_activa = v_lunes then
    return 'ya estaba abierto';
  end if;

  perform public.almuerzo_set_config_('Activo', v_lunes, null, 'SISTEMA (menú nuevo publicado)');
  return 'abierto para el lunes ' || v_lunes;
end;
$$;

-- Sábado 08:00: limpieza semanal. Los pedidos quedan como historial (la pantalla se vacía porque
-- ya no hay fecha activa). Se borra el historial de más de 1 año para que la tabla no crezca.
create or replace function public.almuerzo_auto_limpieza_semanal()
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  v_resultado text;
begin
  perform public.almuerzo_set_config_('Inactivo', null, null, 'SISTEMA (limpieza sábado 08:00)');
  update public.almuerzo_config set ultima_limpieza = public.almuerzo_ahora()::date where id = 1;

  delete from public.almuerzo_pedidos where fecha < public.almuerzo_ahora()::date - 365;
  delete from public.almuerzo_menu    where semana < public.almuerzo_ahora()::date - 365;

  v_resultado := public.almuerzo_intentar_abrir_lunes();
  return 'limpieza hecha; ' || v_resultado;
end;
$$;


-- =========================================================================================
-- 4. FUNCIONES QUE USA LA APP (RPC)
-- =========================================================================================

-- Pantalla de Pedidos: estado, menú de la semana y el pedido del usuario para la fecha activa
create or replace function public.almuerzo_estado_usuario()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_config jsonb;
  v_fecha  date;
  v_pedido jsonb;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para ver el almuerzo.' using errcode = '42501';
  end if;

  v_config := public.almuerzo_config_json();
  v_fecha  := nullif(v_config->>'fechaActiva', '')::date;

  select jsonb_build_object(
           'id', p.id, 'fecha', p.fecha, 'dia', public.almuerzo_nombre_dia(p.fecha),
           'plato', p.plato, 'esAdicional', p.es_adicional, 'actualizadoEn', p.actualizado_en)
    into v_pedido
  from public.almuerzo_pedidos p
  where p.empleado_id = auth.uid() and p.fecha = v_fecha;

  return v_config || jsonb_build_object(
    'menu',   public.almuerzo_menu_json((v_config->>'semana')::date),
    'pedido', v_pedido,
    'debePedir', exists (
      select 1 from public.empleados e
      where e.id = auth.uid() and public.almuerzo_es_comensal(e.estado, e.rol)
    )
  );
end;
$$;

-- Guardar / cambiar el pedido del usuario conectado
create or replace function public.almuerzo_guardar_pedido(p_plato text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_plato  text := upper(trim(coalesce(p_plato, '')));
  v_config public.almuerzo_config;
  v_modo   text;
  v_fila   public.almuerzo_pedidos;
begin
  if v_uid is null then
    raise exception 'Inicia sesión para pedir tu almuerzo.' using errcode = '42501';
  end if;

  if not exists (select 1 from public.empleados where id = v_uid and upper(trim(coalesce(estado, ''))) = 'ACTIVO') then
    raise exception 'Tu cuenta no está activa.' using errcode = '42501';
  end if;

  if v_plato not in ('FONDO_1', 'FONDO_2', 'DIETA') then
    raise exception 'Debe seleccionar un plato válido.' using errcode = '22023';
  end if;

  select * into v_config from public.almuerzo_config where id = 1 for share;

  if v_config.estado <> 'Activo' or v_config.fecha_activa is null then
    raise exception 'El sistema de pedidos está cerrado. Se abre a las 2:00 p.m. y cierra a las 8:00 a.m.' using errcode = 'P0001';
  end if;

  if not public.almuerzo_hay_menu_dia(v_config.fecha_activa) then
    raise exception 'Todavía no hay menú para el %.', public.almuerzo_nombre_dia(v_config.fecha_activa) using errcode = 'P0001';
  end if;

  select * into v_fila from public.almuerzo_pedidos where empleado_id = v_uid and fecha = v_config.fecha_activa;

  if found and v_fila.es_adicional then
    raise exception 'Tu almuerzo de este día ya fue registrado como adicional por el administrador.' using errcode = 'P0001';
  end if;

  v_modo := case when found then 'updated' else 'created' end;

  insert into public.almuerzo_pedidos (empleado_id, fecha, plato, registrado_por)
  values (v_uid, v_config.fecha_activa, v_plato, v_uid)
  on conflict (empleado_id, fecha) do update
     set plato = excluded.plato, actualizado_en = public.almuerzo_ahora(), registrado_por = excluded.registrado_por
   where not public.almuerzo_pedidos.es_adicional
  returning * into v_fila;

  return jsonb_build_object(
    'mode', v_modo,
    'pedido', jsonb_build_object(
      'id', v_fila.id, 'fecha', v_fila.fecha, 'dia', public.almuerzo_nombre_dia(v_fila.fecha),
      'plato', v_fila.plato, 'esAdicional', v_fila.es_adicional, 'actualizadoEn', v_fila.actualizado_en)
  );
end;
$$;

-- Panel de administración: config, resumen y pedidos de la fecha activa
create or replace function public.almuerzo_dashboard()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_config jsonb;
  v_fecha  date;
  v_total  int;
  v_res    jsonb;
  v_lista  jsonb;
begin
  if not public.almuerzo_es_gestor() then
    raise exception 'No tienes permisos para el panel de almuerzos.' using errcode = '42501';
  end if;

  v_config := public.almuerzo_config_json();
  v_fecha  := nullif(v_config->>'fechaActiva', '')::date;

  select count(*) into v_total from public.empleados e where public.almuerzo_es_comensal(e.estado, e.rol);

  select jsonb_build_object(
           'totalEnviados', count(*),
           'fondo1',    count(*) filter (where p.plato = 'FONDO_1'),
           'fondo2',    count(*) filter (where p.plato = 'FONDO_2'),
           'dieta',     count(*) filter (where p.plato = 'DIETA'),
           'adicional', count(*) filter (where p.plato = 'ADICIONAL'),
           'pendientes', (
             select count(*) from public.empleados e
             where public.almuerzo_es_comensal(e.estado, e.rol)
               and not exists (select 1 from public.almuerzo_pedidos x where x.empleado_id = e.id and x.fecha = v_fecha)
           )
         ),
         coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'empleadoId', e.id, 'nombre', e.nombre, 'dni', e.dni, 'foto', e.foto_url,
           'plato', p.plato, 'esAdicional', p.es_adicional,
           'fecha', to_char(p.actualizado_en, 'DD/MM/YYYY HH24:MI:SS')
         ) order by p.actualizado_en) filter (where p.id is not null), '[]'::jsonb)
    into v_res, v_lista
  from public.almuerzo_pedidos p
  join public.empleados e on e.id = p.empleado_id
  where p.fecha = v_fecha;

  return jsonb_build_object(
    'config', v_config,
    'totalUsuarios', v_total,
    'resumen', v_res,
    'pedidos', v_lista,
    -- Lista "No enviaron" ya incluida: el modal se abre al instante, sin otra consulta
    'pendientesLista', coalesce((select jsonb_agg(to_jsonb(x) order by x.nombre) from public.almuerzo_pendientes() x), '[]'::jsonb)
  );
end;
$$;

-- Botón "No enviaron": personal que debe pedir y no tiene pedido en la fecha activa
create or replace function public.almuerzo_pendientes()
returns table (
  empleado_id uuid, nombre text, dni text, foto_url text, area text, cargo text,
  rol text, celular text, notificaciones boolean
)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_fecha date;
begin
  if not public.almuerzo_es_gestor() then
    raise exception 'No tienes permisos para ver los pendientes.' using errcode = '42501';
  end if;

  select fecha_activa into v_fecha from public.almuerzo_config where id = 1;

  return query
  select e.id, e.nombre, e.dni, e.foto_url, a.nombre::text, c.nombre::text, e.rol, e.celular,
         exists (select 1 from public.almuerzo_push_tokens t where t.empleado_id = e.id and t.activo)
  from public.empleados e
  left join public.areas  a on a.id = e.area_id
  left join public.cargos c on c.id = e.cargo_id
  where public.almuerzo_es_comensal(e.estado, e.rol)
    and not exists (
      select 1 from public.almuerzo_pedidos p where p.empleado_id = e.id and p.fecha = v_fecha
    )
  order by e.nombre;
end;
$$;

-- Estado / Día manual (SUPERADMIN y SUPERVISOR). p_dia: Lunes..Viernes → próxima fecha con ese
-- día (hoy incluido). Ej.: marcar "Lunes" un sábado = el lunes que viene.
create or replace function public.almuerzo_actualizar_config(p_estado text, p_dia text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_estado text := initcap(lower(trim(coalesce(p_estado, ''))));
  v_dia    text := lower(trim(translate(coalesce(p_dia, ''), 'áéíóúÁÉÍÓÚ', 'aeiouAEIOU')));
  v_dow    int;
  v_hoy    date := public.almuerzo_ahora()::date;
  v_fecha  date;
  v_nombre text;
begin
  if not public.almuerzo_es_gestor() then
    raise exception 'No tienes permisos para cambiar la configuración.' using errcode = '42501';
  end if;

  if v_estado not in ('Activo', 'Inactivo') then
    raise exception 'Estado inválido.' using errcode = '22023';
  end if;

  v_dow := array_position(array['lunes','martes','miercoles','jueves','viernes'], v_dia);
  if v_dow is null then
    raise exception 'Día inválido.' using errcode = '22023';
  end if;

  v_fecha := v_hoy + ((v_dow - extract(isodow from v_hoy)::int + 7) % 7);

  if v_estado = 'Activo' and not public.almuerzo_hay_menu_dia(v_fecha) then
    raise exception 'No se puede activar: falta el menú completo del % (%).',
      initcap(p_dia), to_char(v_fecha, 'DD/MM') using errcode = 'P0001';
  end if;

  select nombre into v_nombre from public.empleados where id = auth.uid();
  perform public.almuerzo_set_config_(v_estado, v_fecha, auth.uid(), coalesce(v_nombre, 'Desconocido'));

  return public.almuerzo_config_json();
end;
$$;

-- Menú de una semana (cualquier usuario conectado)
create or replace function public.almuerzo_obtener_menu(p_semana date)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'semana', public.almuerzo_lunes(p_semana),
    'menu', public.almuerzo_menu_json(public.almuerzo_lunes(p_semana)),
    'completo', public.almuerzo_hay_menu_semana(public.almuerzo_lunes(p_semana))
  );
end;
$$;

-- Guardar el menú de una semana completo (solo SUPERADMIN). p_menu con la forma de almuerzo_menu_json.
create or replace function public.almuerzo_guardar_menu(p_semana date, p_menu jsonb)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_semana date := public.almuerzo_lunes(p_semana);
  v_dias   text[] := array['Lunes','Martes','Miercoles','Jueves','Viernes'];
  v_tipos  text[] := array['ENTRADA','FONDO_1','FONDO_2','DIETA'];
  v_campos text[] := array['entrada','fondo1','fondo2','dieta'];
  v_cals   text[] := array['calEntrada','calFondo1','calFondo2','calDieta'];
  v_errores text[] := '{}';
  v_nombre text;
  v_cal_txt text;
  v_cal    int;
  i int; j int;
  v_apertura text;
begin
  if not public.almuerzo_es_superadmin() then
    raise exception 'Solo SUPERADMIN puede editar el menú.' using errcode = '42501';
  end if;

  if v_semana < public.almuerzo_lunes(public.almuerzo_ahora()::date) then
    raise exception 'No se puede modificar el menú de una semana pasada.' using errcode = 'P0001';
  end if;

  -- Validar TODO antes de guardar nada
  for i in 1..5 loop
    for j in 1..4 loop
      v_nombre  := trim(coalesce(p_menu -> v_dias[i] ->> v_campos[j], ''));
      v_cal_txt := trim(coalesce(p_menu -> v_dias[i] ->> v_cals[j], ''));
      if length(v_nombre) < 2 then
        v_errores := v_errores || format('%s: falta %s', v_dias[i], v_campos[j]);
      end if;
      if (case when v_cal_txt ~ '^\d{1,4}$' then v_cal_txt::int > 3000 else true end) then
        v_errores := v_errores || format('%s: calorías de %s inválidas (0–3000)', v_dias[i], v_campos[j]);
      end if;
    end loop;
  end loop;

  if array_length(v_errores, 1) > 0 then
    raise exception 'Menú incompleto: %', array_to_string(v_errores[1:6], '; ')
      || case when array_length(v_errores, 1) > 6 then format(' (y %s más)', array_length(v_errores, 1) - 6) else '' end
      using errcode = '22023';
  end if;

  for i in 1..5 loop
    for j in 1..4 loop
      v_nombre := trim(p_menu -> v_dias[i] ->> v_campos[j]);
      v_cal    := trim(p_menu -> v_dias[i] ->> v_cals[j])::int;
      insert into public.almuerzo_menu (semana, dia, tipo, nombre, calorias, actualizado_por, actualizado_en)
      values (v_semana, i, v_tipos[j], left(v_nombre, 200), v_cal, auth.uid(), public.almuerzo_ahora())
      on conflict (semana, dia, tipo) do update
        set nombre = excluded.nombre, calorias = excluded.calorias,
            actualizado_por = excluded.actualizado_por, actualizado_en = public.almuerzo_ahora();
    end loop;
  end loop;

  v_apertura := public.almuerzo_intentar_abrir_lunes();

  return jsonb_build_object(
    'semana', v_semana,
    'apertura', v_apertura,
    'config', public.almuerzo_config_json()
  );
end;
$$;

-- Adicionales (SUPERADMIN y SUPERVISOR de RR.HH.) para la fecha activa; funciona aunque el sistema esté cerrado.
-- Quien ya tiene pedido ese día se omite (no se duplica).
create or replace function public.almuerzo_registrar_adicional(p_empleados uuid[])
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_fecha     date;
  v_insertados int;
  v_omitidos  text[];
begin
  if not public.almuerzo_puede_adicionar() then
    raise exception 'No tienes permisos para registrar adicionales.' using errcode = '42501';
  end if;

  if coalesce(array_length(p_empleados, 1), 0) = 0 then
    raise exception 'Debe seleccionar al menos una persona.' using errcode = '22023';
  end if;

  if array_length(p_empleados, 1) > 100 then
    raise exception 'Máximo 100 personas por registro.' using errcode = '22023';
  end if;

  select fecha_activa into v_fecha from public.almuerzo_config where id = 1;
  if v_fecha is null then
    raise exception 'No hay un día activo. Configura el día antes de registrar adicionales.' using errcode = 'P0001';
  end if;

  select coalesce(array_agg(e.nombre order by e.nombre), '{}') into v_omitidos
  from public.almuerzo_pedidos p join public.empleados e on e.id = p.empleado_id
  where p.fecha = v_fecha and p.empleado_id = any (p_empleados);

  insert into public.almuerzo_pedidos (empleado_id, fecha, plato, es_adicional, registrado_por)
  select distinct x, v_fecha, 'ADICIONAL', true, auth.uid()
  from unnest(p_empleados) as x
  where exists (select 1 from public.empleados e where e.id = x)
  on conflict (empleado_id, fecha) do nothing;

  get diagnostics v_insertados = row_count;

  return jsonb_build_object(
    'insertados', v_insertados,
    'omitidos', to_jsonb(v_omitidos),
    'message', format('Se registraron %s almuerzos adicionales.', v_insertados)
      || case when array_length(v_omitidos, 1) > 0
              then format(' Omitidos (ya tenían pedido): %s.', array_to_string(v_omitidos, ', '))
              else '' end
  );
end;
$$;

-- "Almuerzo con fecha y hora" (solo SUPERADMIN): plato, fecha y hora de registro elegidos, para el día activo.
-- Funciona aunque el sistema esté cerrado. Quien ya tiene pedido ese día se omite.
create or replace function public.almuerzo_registrar_manual(
  p_empleados uuid[],
  p_plato     text,
  p_fecha     date,       -- día activo que el SUPERADMIN está viendo
  p_registro  timestamp   -- fecha y hora de registro (hora Lima)
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_plato      text := upper(trim(coalesce(p_plato, '')));
  v_ahora      timestamp := public.almuerzo_ahora();
  v_fecha      date;
  v_insertados int;
  v_omitidos   text[];
begin
  if not public.almuerzo_es_superadmin() then
    raise exception 'Solo SUPERADMIN puede adicionar almuerzos.' using errcode = '42501';
  end if;

  if coalesce(array_length(p_empleados, 1), 0) = 0 then
    raise exception 'Debe seleccionar al menos una persona.' using errcode = '22023';
  end if;

  if array_length(p_empleados, 1) > 100 then
    raise exception 'Máximo 100 personas por registro.' using errcode = '22023';
  end if;

  if v_plato not in ('FONDO_1', 'FONDO_2', 'DIETA') then
    raise exception 'Debe seleccionar un plato válido.' using errcode = '22023';
  end if;

  if p_registro is null then
    raise exception 'Debe indicar la fecha y hora.' using errcode = '22023';
  end if;

  if p_registro > v_ahora then
    raise exception 'La fecha y hora no pueden ser futuras.' using errcode = '22023';
  end if;

  if p_registro::date < v_ahora::date - 7 then
    raise exception 'La fecha no puede tener más de 7 días de antigüedad.' using errcode = '22023';
  end if;

  select fecha_activa into v_fecha from public.almuerzo_config where id = 1 for share;
  if v_fecha is null then
    raise exception 'No hay un día activo. Configura el día antes de adicionar almuerzos.' using errcode = 'P0001';
  end if;

  -- El día activo pudo cambiar (cron de las 14:00) mientras el formulario estaba abierto
  if p_fecha is distinct from v_fecha then
    raise exception 'El día activo cambió a % %. Revisa y vuelve a registrar.',
      public.almuerzo_nombre_dia(v_fecha), to_char(v_fecha, 'DD/MM') using errcode = 'P0001';
  end if;

  select coalesce(array_agg(e.nombre order by e.nombre), '{}') into v_omitidos
  from public.almuerzo_pedidos p join public.empleados e on e.id = p.empleado_id
  where p.fecha = v_fecha and p.empleado_id = any (p_empleados);

  insert into public.almuerzo_pedidos (empleado_id, fecha, plato, registrado_por, creado_en, actualizado_en)
  select e.id, v_fecha, v_plato, auth.uid(), p_registro, p_registro
  from public.empleados e
  where e.id = any (p_empleados)
    and upper(trim(coalesce(e.estado, ''))) = 'ACTIVO'
  on conflict (empleado_id, fecha) do nothing;

  get diagnostics v_insertados = row_count;

  return jsonb_build_object(
    'insertados', v_insertados,
    'omitidos', to_jsonb(v_omitidos),
    'message', case when v_insertados = 1 then 'Se registró 1 almuerzo.'
                    else format('Se registraron %s almuerzos.', v_insertados) end
      || case when array_length(v_omitidos, 1) > 0
              then format(' Omitidos (ya tenían pedido): %s.', array_to_string(v_omitidos, ', '))
              else '' end
  );
end;
$$;

-- Lista de personas para "Adicionar almuerzo" (SUPERADMIN y SUPERVISOR de RR.HH.)
create or replace function public.almuerzo_personas()
returns table (empleado_id uuid, nombre text, dni text, usuario text, foto_url text)
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.almuerzo_puede_adicionar() then
    raise exception 'No tienes permisos.' using errcode = '42501';
  end if;
  return query
  select e.id, e.nombre, e.dni, e.usuario, e.foto_url
  from public.empleados e
  where upper(trim(coalesce(e.estado, ''))) = 'ACTIVO'
  order by e.nombre;
end;
$$;

-- Token push del celular / laptop del usuario conectado. Si el token ya era de otra persona
-- (celular compartido), pasa a quien inició sesión ahora.
create or replace function public.almuerzo_registrar_token(p_token text, p_user_agent text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión.' using errcode = '42501';
  end if;
  if length(coalesce(p_token, '')) < 20 then
    raise exception 'Token inválido.' using errcode = '22023';
  end if;

  insert into public.almuerzo_push_tokens (token, empleado_id, user_agent, activo, ultimo_refresh, ultimo_error)
  values (p_token, auth.uid(), left(p_user_agent, 500), true, public.almuerzo_ahora(), null)
  on conflict (token) do update
    set empleado_id = excluded.empleado_id, user_agent = excluded.user_agent,
        activo = true, ultimo_refresh = public.almuerzo_ahora(), ultimo_error = null;

  return jsonb_build_object('ok', true);
end;
$$;

-- Cerrar sesión ya NO desactiva el token: el dispositivo sigue recibiendo los recordatorios de la
-- última persona que inició sesión en él (si otra persona entra, el token pasa a ella).
drop function if exists public.almuerzo_desactivar_token(text);

-- Para la Edge Function: ¿el secreto que mandó pg_cron es el del vault? (solo service_role).
-- Así la función no depende de copiar el secreto a mano en ALMUERZO_CRON_SECRET.
create or replace function public.almuerzo_cron_secreto_ok(p_secreto text)
returns boolean
language plpgsql stable security definer
set search_path = public
as $$
begin
  return coalesce(length(p_secreto) >= 32 and exists (
    select 1 from vault.decrypted_secrets
     where name = 'almuerzo_cron_secret' and decrypted_secret = p_secreto
  ), false);
end;
$$;
revoke all on function public.almuerzo_cron_secreto_ok(text) from public, anon, authenticated;
grant execute on function public.almuerzo_cron_secreto_ok(text) to service_role;

-- Para la Edge Function: tokens activos de quienes aún no enviaron (solo service_role)
create or replace function public.almuerzo_tokens_pendientes()
returns table (token text, empleado_id uuid, nombre text, fecha date, dia text)
language sql stable security definer
set search_path = public
as $$
  select t.token, e.id, e.nombre, c.fecha_activa, public.almuerzo_nombre_dia(c.fecha_activa)
  from public.almuerzo_config c
  join public.empleados e on public.almuerzo_es_comensal(e.estado, e.rol)
  join public.almuerzo_push_tokens t on t.empleado_id = e.id and t.activo
  where c.id = 1
    and c.estado = 'Activo'
    and c.fecha_activa is not null
    and not exists (
      select 1 from public.almuerzo_pedidos p where p.empleado_id = e.id and p.fecha = c.fecha_activa
    )
$$;


-- =========================================================================================
-- 5. PERMISOS Y RLS: el navegador solo LEE; todo cambio pasa por las funciones de arriba
-- =========================================================================================

alter table public.almuerzo_menu        enable row level security;
alter table public.almuerzo_config      enable row level security;
alter table public.almuerzo_pedidos     enable row level security;
alter table public.almuerzo_push_tokens enable row level security;

revoke all on public.almuerzo_menu, public.almuerzo_config, public.almuerzo_pedidos, public.almuerzo_push_tokens
  from anon, authenticated;
grant select on public.almuerzo_menu, public.almuerzo_config, public.almuerzo_pedidos to authenticated;
grant all on public.almuerzo_menu, public.almuerzo_config, public.almuerzo_pedidos, public.almuerzo_push_tokens
  to service_role;

drop policy if exists almuerzo_menu_select on public.almuerzo_menu;
create policy almuerzo_menu_select on public.almuerzo_menu
  for select to authenticated using (true);

drop policy if exists almuerzo_config_select on public.almuerzo_config;
create policy almuerzo_config_select on public.almuerzo_config
  for select to authenticated using (true);

-- Cada uno ve su pedido; SUPERADMIN y SUPERVISOR ven todos (lo necesita el tiempo real del panel)
drop policy if exists almuerzo_pedidos_select on public.almuerzo_pedidos;
create policy almuerzo_pedidos_select on public.almuerzo_pedidos
  for select to authenticated using (empleado_id = auth.uid() or public.almuerzo_es_gestor());

-- almuerzo_push_tokens: sin políticas → nadie la lee desde el navegador

do $$
declare
  f text;
begin
  -- Funciones internas: solo para el sistema (pg_cron / service_role)
  foreach f in array array[
    'almuerzo_set_config_(text, date, uuid, text)',
    'almuerzo_auto_cerrar()',
    'almuerzo_auto_abrir()',
    'almuerzo_auto_limpieza_semanal()',
    'almuerzo_intentar_abrir_lunes()',
    'almuerzo_tokens_pendientes()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;

  -- Funciones de la app: solo usuarios con sesión (cada una valida su rol por dentro)
  foreach f in array array[
    'almuerzo_estado_usuario()',
    'almuerzo_guardar_pedido(text)',
    'almuerzo_dashboard()',
    'almuerzo_pendientes()',
    'almuerzo_actualizar_config(text, text)',
    'almuerzo_obtener_menu(date)',
    'almuerzo_guardar_menu(date, jsonb)',
    'almuerzo_registrar_adicional(uuid[])',
    'almuerzo_registrar_manual(uuid[], text, date, timestamp)',
    'almuerzo_personas()',
    'almuerzo_registrar_token(text, text)',
    'almuerzo_config_json()',
    'almuerzo_es_gestor()',
    'almuerzo_es_superadmin()',
    'almuerzo_puede_adicionar()',
    'almuerzo_rol_actual()'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;


-- =========================================================================================
-- 6. TIEMPO REAL (panel y pantalla de pedidos se actualizan solos)
-- =========================================================================================
do $$
declare
  t text;
begin
  foreach t in array array['almuerzo_pedidos', 'almuerzo_config', 'almuerzo_menu'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;


-- =========================================================================================
-- 7. RECORDATORIOS PUSH → Edge Function "recordatorio-almuerzo"
-- =========================================================================================
-- Secreto compartido entre pg_cron y la función: se genera solo (aleatorio) la primera vez.
-- Para verlo y copiarlo al secreto ALMUERZO_CRON_SECRET de la Edge Function:
--   select decrypted_secret from vault.decrypted_secrets where name = 'almuerzo_cron_secret';
do $$
declare
  v_id uuid;
begin
  select id into v_id from vault.secrets where name = 'almuerzo_cron_secret';
  if v_id is null then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'almuerzo_cron_secret'
    );
  end if;
end $$;

create or replace function public.almuerzo_disparar_recordatorios()
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  v_secreto text;
  v_estado  text;
begin
  select estado into v_estado from public.almuerzo_config where id = 1;
  if v_estado <> 'Activo' then
    return 'inactivo: no se envía';
  end if;

  select decrypted_secret into v_secreto
    from vault.decrypted_secrets
   where name = 'almuerzo_cron_secret';

  perform net.http_post(
    url := 'https://snzmglvicniapxizcdos.supabase.co/functions/v1/recordatorio-almuerzo',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secreto),
    body := jsonb_build_object('origen', 'cron'),
    timeout_milliseconds := 30000
  );
  return 'disparado';
end;
$$;

revoke all on function public.almuerzo_disparar_recordatorios() from public, anon, authenticated;


-- =========================================================================================
-- 8. CALENDARIO (pg_cron corre en UTC; Lima = UTC-5 todo el año)
-- =========================================================================================
do $$
begin
  perform cron.unschedule(jobid) from cron.job
   where jobname in ('almuerzo_cierre', 'almuerzo_apertura', 'almuerzo_limpieza', 'almuerzo_recordatorios');

  perform cron.schedule('almuerzo_cierre',        '0 13 * * 1-5', 'select public.almuerzo_auto_cerrar()');            -- 08:00 Lun–Vie
  perform cron.schedule('almuerzo_apertura',      '0 19 * * 1-4', 'select public.almuerzo_auto_abrir()');             -- 14:00 Lun–Jue
  perform cron.schedule('almuerzo_limpieza',      '0 13 * * 6',   'select public.almuerzo_auto_limpieza_semanal()');  -- 08:00 Sábado
  perform cron.schedule('almuerzo_recordatorios', '*/30 * * * *', 'select public.almuerzo_disparar_recordatorios()'); -- cada 30 min si está Activo
end $$;

-- Revisar:
--   select jobname, schedule, active from cron.job where jobname like 'almuerzo%';
--   select * from cron.job_run_details where command like '%almuerzo%' order by start_time desc limit 20;
--   select * from public.almuerzo_config;


-- =========================================================================================
-- 9. MIGRACIÓN DESDE EL SHEET (opcional, correr una sola vez)
-- =========================================================================================
-- 9.a) Menú: se carga desde la pantalla "Editar menú semanal".
--
-- 9.b) Tokens push (hoja TOKENS_PUSH):
--   1. En el Sheet: Archivo → Descargar → CSV de la hoja TOKENS_PUSH.
--   2. Supabase → Table Editor → tabla almuerzo_tokens_import → Insert → Import data from CSV.
--   3. Correr el bloque "merge" de abajo.
create table if not exists public.almuerzo_tokens_import (
  "FECHA_REGISTRO" text, "USUARIO" text, "DNI" text, "NOMBRE" text, "TOKEN" text,
  "USER_AGENT" text, "ACTIVO" text, "ULTIMO_REFRESH" text
);
alter table public.almuerzo_tokens_import enable row level security;
revoke all on public.almuerzo_tokens_import from anon, authenticated;

-- merge (correr después de importar el CSV):
--   insert into public.almuerzo_push_tokens (token, empleado_id, user_agent, activo, ultimo_refresh)
--   select distinct on (trim(i."TOKEN")) trim(i."TOKEN"), e.id, left(i."USER_AGENT", 500), true, (now() at time zone 'America/Lima')
--   from public.almuerzo_tokens_import i
--   join public.empleados e on trim(e.dni) = trim(i."DNI")
--   where upper(trim(i."ACTIVO")) = 'SI' and length(trim(i."TOKEN")) >= 20
--   on conflict (token) do nothing;
--
--   drop table public.almuerzo_tokens_import;   -- cuando ya no se necesite
