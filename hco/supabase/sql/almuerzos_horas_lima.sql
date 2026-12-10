-- =========================================================================================
-- ALMUERZOS: todas las horas en hora de Lima (timestamp SIN zona)
-- =========================================================================================
-- Problema: las columnas quedaron como `timestamp` (hora Lima), pero las funciones seguían
-- tratándolas como timestamptz:
--   * to_char(x at time zone 'America/Lima')  sobre un timestamp SIN zona hace la conversión
--     al revés → mostraba +5 horas (ej. 13:18 se veía 18:18).
--   * `actualizado_en = now()` guardaba la hora UTC (+5 h) en una columna sin zona.
-- Correr en Supabase → SQL Editor. Se puede correr varias veces.
-- =========================================================================================

-- 1. Columnas → timestamp hora Lima (solo convierte las que aún sean timestamptz)
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('almuerzo_menu', 'actualizado_en'),
      ('almuerzo_config', 'actualizado_en'),
      ('almuerzo_pedidos', 'creado_en'),
      ('almuerzo_pedidos', 'actualizado_en')
    ) as v(tabla, columna)
  loop
    if exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = r.tabla
                  and column_name = r.columna and data_type = 'timestamp with time zone') then
      execute format('alter table public.%I alter column %I type timestamp using (%I at time zone %L)',
                     r.tabla, r.columna, r.columna, 'America/Lima');
    end if;
    execute format('alter table public.%I alter column %I set default (now() at time zone %L)',
                   r.tabla, r.columna, 'America/Lima');
  end loop;
end;
$$;

-- 2. Funciones: escriben con almuerzo_ahora() (hora Lima) y muestran la hora tal cual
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

