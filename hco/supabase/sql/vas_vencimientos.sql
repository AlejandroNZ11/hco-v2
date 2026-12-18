-- =================================================================================
-- VAS · CONSULTA DE FECHAS DE VENCIMIENTO
-- Pegar TODO en Supabase → SQL Editor → Run. Se puede correr más de una vez sin problema.
--
--   1. vas_vencimientos         → SKU (Legacy Stock Number) + Lote (Batch) + Vencimiento
--                                 (Shelf Life Expiration) del Excel diario, solo Perú
--   2. vas_vencimientos_cargas  → historial de cargas (archivo, filas, cambios, quién y cuándo).
--                                 La última fila es la "versión" de la base.
--   3. vas_venc_cargar          → deja la base IGUAL al Excel nuevo en una sola transacción
--   4. vas_venc_estado          → versión actual (1 fila, pocos bytes)
--   5. vas_venc_descargar       → base completa en texto compacto (solo si cambió la versión)
--
-- Egress (lo que sale de Supabase y se cobra):
--   · Subir el Excel es tráfico de ENTRADA: no consume egress.
--   · La base NO se descarga para comparar: el servidor compara y solo escribe la diferencia
--     (borra lo que ya no viene, inserta lo que falta, lo que no cambió no se toca).
--   · Si el archivo es idéntico a la última carga no se escribe nada.
--   · La respuesta de la carga son unos pocos números.
--   · Cada equipo descarga la base UNA vez por carga nueva (luego la consulta es local y sin internet).
--
-- Poka-yokes en la base:
--   · Solo ADMIN / SUPERVISOR / SUPERADMIN pueden cargar (se valida aquí, no solo en la web).
--   · Todo o nada: si algo falla, la base anterior queda intacta.
--   · Nunca se acepta una carga vacía (borraría la base por error).
--   · Si el archivo trae menos de la mitad de registros que la base actual, pide confirmación.
--   · Dos cargas al mismo tiempo no se mezclan (candado).
--   · SKU / lote sin espacios ni minúsculas; fechas solo entre 2000 y 2100; sin duplicados (PK).
-- =================================================================================

-- 1 ------------------------------------------------------------------------------
create table if not exists public.vas_vencimientos (
  sku                text not null check (length(sku)  between 1 and 80),
  lote               text not null check (length(lote) between 1 and 80),
  fecha_vencimiento  date not null check (fecha_vencimiento between date '2000-01-01' and date '2100-12-31'),
  constraint vas_vencimientos_pk primary key (sku, lote, fecha_vencimiento)
);

create index if not exists idx_vas_vencimientos_lote on public.vas_vencimientos (lote);

-- 2 ------------------------------------------------------------------------------
create table if not exists public.vas_vencimientos_cargas (
  id              bigint generated always as identity primary key,
  archivo         text,
  hash            text    not null,
  filas           integer not null,
  insertados      integer not null default 0,
  eliminados      integer not null default 0,
  detalle         jsonb,                           -- filas del Excel, de Perú, duplicados, descartados…
  usuario_id      uuid,
  usuario_nombre  text,
  fecha           timestamp not null default (now() at time zone 'America/Lima')
);

-- Seguridad: todos los usuarios con sesión pueden VER; nadie escribe directo (solo con la función)
alter table public.vas_vencimientos        enable row level security;
alter table public.vas_vencimientos_cargas enable row level security;

drop policy if exists "vas_vencimientos_select" on public.vas_vencimientos;
create policy "vas_vencimientos_select" on public.vas_vencimientos
  for select to authenticated using (true);

drop policy if exists "vas_vencimientos_cargas_select" on public.vas_vencimientos_cargas;
create policy "vas_vencimientos_cargas_select" on public.vas_vencimientos_cargas
  for select to authenticated using (true);

-- ¿Puede cargar el Excel?
create or replace function public.vas_venc_puede_cargar()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select upper(trim(rol)) in ('ADMIN', 'SUPERVISOR', 'SUPERADMIN') from public.empleados where id = auth.uid()),
    false
  );
$$;

-- 3 ------------------------------------------------------------------------------
-- p_sku / p_lote / p_vence: tres arreglos del mismo largo (fila i = p_sku[i], p_lote[i], p_vence[i]).
--   Arreglos y no JSON de objetos: el envío pesa casi la mitad y se lee más rápido.
-- p_detalle: resumen de la lectura del Excel (solo para el historial).
-- p_forzar: true cuando el usuario ya confirmó que el archivo trae muchos menos registros.
create or replace function public.vas_venc_cargar(
  p_sku      text[],
  p_lote     text[],
  p_vence    date[],
  p_archivo  text    default null,
  p_detalle  jsonb   default null,
  p_forzar   boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n            integer;
  v_hash         text;
  v_hash_actual  text;
  v_filas_actual integer;
  v_ins          integer := 0;
  v_del          integer := 0;
  v_nombre       text;
  v_id           bigint;
begin
  if auth.uid() is null then
    raise exception 'Sesión no válida. Vuelve a iniciar sesión.';
  end if;
  if not public.vas_venc_puede_cargar() then
    raise exception 'Solo ADMIN, SUPERVISOR o SUPERADMIN pueden cargar las fechas de vencimiento.';
  end if;
  if p_sku is null or p_lote is null or p_vence is null
     or cardinality(p_sku) <> cardinality(p_lote) or cardinality(p_sku) <> cardinality(p_vence) then
    raise exception 'Los datos llegaron incompletos: no se reemplazó nada. Vuelve a intentarlo.';
  end if;
  if cardinality(p_sku) = 0 then
    raise exception 'El archivo no trae registros de Perú: no se reemplazó nada.';
  end if;
  if cardinality(p_sku) > 500000 then
    raise exception 'El archivo trae % registros (máximo 500 000). Revisa que sea el archivo correcto.', cardinality(p_sku);
  end if;

  -- una carga a la vez (si dos supervisores suben al mismo tiempo, la segunda espera a la primera)
  perform pg_advisory_xact_lock(hashtext('vas_venc_cargar'));

  -- lo que trae el Excel, limpio y sin duplicados
  create temp table _vas_venc_nuevo on commit drop as
  select distinct
         upper(regexp_replace(btrim(u.sku),  '[[:cntrl:]]', '', 'g')) as sku,
         upper(regexp_replace(btrim(u.lote), '[[:cntrl:]]', '', 'g')) as lote,
         u.vence                                                       as fecha_vencimiento
    from unnest(p_sku, p_lote, p_vence) as u(sku, lote, vence)
   where nullif(btrim(u.sku), '')  is not null
     and nullif(btrim(u.lote), '') is not null
     and length(btrim(u.sku))  <= 80
     and length(btrim(u.lote)) <= 80
     and u.vence between date '2000-01-01' and date '2100-12-31';
  get diagnostics v_n = row_count;

  if v_n = 0 then
    raise exception 'Ninguna fila tiene SKU, lote y fecha válidos: no se reemplazó nada.';
  end if;
  analyze _vas_venc_nuevo;

  -- huella del contenido (mismo cálculo que hace la web): si es igual a la última carga, no se toca nada
  select encode(sha256(convert_to(string_agg(
           sku || E'\t' || lote || E'\t' || to_char(fecha_vencimiento, 'YYYY-MM-DD'), E'\n'
           order by sku collate "C", lote collate "C", fecha_vencimiento), 'UTF8')), 'hex')
    into v_hash
    from _vas_venc_nuevo;

  select c.hash, c.filas into v_hash_actual, v_filas_actual
    from public.vas_vencimientos_cargas c
   order by c.id desc
   limit 1;

  if v_hash_actual = v_hash then
    return jsonb_build_object('sin_cambios', true, 'hash', v_hash, 'filas', v_n, 'insertados', 0, 'eliminados', 0);
  end if;

  if not p_forzar and coalesce(v_filas_actual, 0) >= 100 and v_n < v_filas_actual * 0.5 then
    raise exception 'REDUCCION|El archivo trae % registros y hoy hay % cargados (menos de la mitad).', v_n, v_filas_actual;
  end if;

  -- solo la diferencia: borra lo que ya no viene e inserta lo que falta
  delete from public.vas_vencimientos v
   where not exists (
     select 1 from _vas_venc_nuevo n
      where n.sku = v.sku and n.lote = v.lote and n.fecha_vencimiento = v.fecha_vencimiento
   );
  get diagnostics v_del = row_count;

  insert into public.vas_vencimientos (sku, lote, fecha_vencimiento)
  select sku, lote, fecha_vencimiento from _vas_venc_nuevo
  on conflict do nothing;
  get diagnostics v_ins = row_count;

  select coalesce(nullif(trim(e.nombre), ''), e.usuario, 'Usuario') into v_nombre
    from public.empleados e where e.id = auth.uid();

  insert into public.vas_vencimientos_cargas (archivo, hash, filas, insertados, eliminados, detalle, usuario_id, usuario_nombre)
  values (left(p_archivo, 200), v_hash, v_n, v_ins, v_del, p_detalle, auth.uid(), v_nombre)
  returning id into v_id;

  return jsonb_build_object(
    'sin_cambios', false, 'id', v_id, 'hash', v_hash, 'filas', v_n,
    'insertados', v_ins, 'eliminados', v_del, 'sin_cambio', v_n - v_ins
  );
end;
$$;

-- 4 ------------------------------------------------------------------------------
-- Versión actual: lo único que cada equipo pregunta al abrir la pantalla.
create or replace function public.vas_venc_estado()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when auth.uid() is null then null else (
    select jsonb_build_object(
      'id', c.id, 'hash', c.hash, 'filas', c.filas, 'archivo', c.archivo,
      'usuario', c.usuario_nombre, 'fecha', c.fecha,
      'insertados', c.insertados, 'eliminados', c.eliminados
    )
      from public.vas_vencimientos_cargas c
     order by c.id desc
     limit 1
  ) end;
$$;

-- 5 ------------------------------------------------------------------------------
-- Base completa en texto compacto: 1ª línea = hash; luego "SKU<TAB>LOTE<TAB>AAAAMMDD" por línea.
-- Pesa ~40 bytes por registro (2 000 registros ≈ 80 KB), la mitad que filas JSON con nombres de columna.
create or replace function public.vas_venc_descargar()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case when auth.uid() is null then null else
    coalesce((select c.hash from public.vas_vencimientos_cargas c order by c.id desc limit 1), '')
    || E'\n' ||
    coalesce((
      select string_agg(v.sku || E'\t' || v.lote || E'\t' || to_char(v.fecha_vencimiento, 'YYYYMMDD'), E'\n'
                        order by v.sku collate "C", v.lote collate "C", v.fecha_vencimiento)
        from public.vas_vencimientos v
    ), '')
  end;
$$;

-- Permisos: solo usuarios con sesión
revoke execute on function public.vas_venc_puede_cargar()                                  from public, anon;
revoke execute on function public.vas_venc_cargar(text[], text[], date[], text, jsonb, boolean) from public, anon;
revoke execute on function public.vas_venc_estado()                                        from public, anon;
revoke execute on function public.vas_venc_descargar()                                     from public, anon;
grant  execute on function public.vas_venc_puede_cargar()                                  to authenticated;
grant  execute on function public.vas_venc_cargar(text[], text[], date[], text, jsonb, boolean) to authenticated;
grant  execute on function public.vas_venc_estado()                                        to authenticated;
grant  execute on function public.vas_venc_descargar()                                     to authenticated;

-- Para que PostgREST vea las funciones nuevas al instante
notify pgrst, 'reload schema';
