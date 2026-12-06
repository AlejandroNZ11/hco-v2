import { supabase } from '../config/supabaseClient';
import { localDb } from './localDb';
import { consultaCacheada, estaFresco, invalidarConsultas, MIN } from './cacheConsultas';
import { sincronizarTabla } from './syncIncremental';
import { subirImagenDrive } from './driveService';
import { obtenerFechaHoraLima, obtenerFechaCortaLima } from './sugerenciasService';

export { obtenerFechaHoraLima, obtenerFechaCortaLima };

const TABLA = 'tarjetas_anomalias';

// =========================================================================
// REGLAS DEL NEGOCIO (compartidas por Tracking y Registro)
// =========================================================================
export const TIPOS_TARJETA = ['SEGURIDAD', 'OPERACION', 'NO CONFORME', 'MANTENIMIENTO'];
export const NIVELES_RIESGO = ['ALTO', 'MEDIO', 'BAJO'];
export const EMPRESAS_RESPONSABLES = ['CEVA', '3M'];
export const ESTADOS_ANOMALIA = ['ANOMALIA', 'EN PROCESO', 'FUTURO', 'ATRASADO', 'CERRADO', 'CANCELADO'];
export const ESTADO_PENDIENTE_ENVIO = 'PENDIENTE DE ENVÍO';

/** Días hacia adelante que se habilitan en el calendario de fecha planificada. */
export const DIAS_MAX_FECHA_PLAN = 9;

/** Fuentes: `white` solo las ve personal White Collar; `ambos` las ve White y Blue. */
export const FUENTES_ANOMALIA = [
  { nombre: 'SEE&ACT', para: 'white' },
  { nombre: 'EHS OPP', para: 'white' },
  { nombre: 'FIP&FOC', para: 'white' },
  { nombre: 'AUDITORIAS', para: 'white' },
  { nombre: 'SIMULACRO', para: 'ambos' },
  { nombre: 'ACTAS DE REUNION', para: 'white' },
  { nombre: 'COTIDIANO', para: 'ambos' },
  { nombre: 'MIÉRCOLES DE 5S', para: 'ambos' },
  { nombre: 'AUDITORIA 5S', para: 'ambos' },
  { nombre: 'CHECKLIST', para: 'ambos' },
  { nombre: 'EQUIPO PIV', para: 'ambos' },
  { nombre: 'GEMBA', para: 'white' },
  { nombre: 'WECARE', para: 'white' },
  { nombre: '5s Lean OFFICE', para: 'ambos' },
];

export const normalizar = (txt) =>
  String(txt || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim();

/** Fuentes visibles según empleados.tipo (WHITE / BLUE). Si el tipo no se conoce, se muestran todas. */
export const fuentesParaTipoEmpleado = (tipoEmpleado) => {
  const t = normalizar(tipoEmpleado);
  if (t.includes('blue')) return FUENTES_ANOMALIA.filter((f) => f.para === 'ambos').map((f) => f.nombre);
  return FUENTES_ANOMALIA.map((f) => f.nombre);
};

/** Lleva cualquier texto de tipo (reason_code.tipo, datos antiguos) a uno de los 4 tipos de tarjeta. */
export const tipoTarjetaDesdeTexto = (txt) => {
  const t = normalizar(txt).replace(/\s+/g, ' ');
  if (!t) return '';
  if (t.startsWith('seguridad') || t === 'hse' || t === 'ehs') return 'SEGURIDAD';
  if (t.startsWith('operacion')) return 'OPERACION';
  if (t.startsWith('mantenimiento')) return 'MANTENIMIENTO';
  if (t.includes('conform') || t === 'noconformidad') return 'NO CONFORME';
  return String(txt).toUpperCase().trim();
};

export const esSeguridad = (item) => tipoTarjetaDesdeTexto(item?.tipo_tarjeta) === 'SEGURIDAD';

const soloFecha = (v) => (v ? String(v).slice(0, 10) : '');

export const sumarDiasFecha = (fechaStr, dias) => {
  const p = soloFecha(fechaStr).split('-').map(Number);
  if (p.length !== 3 || p.some(isNaN)) return '';
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};

export const sumarMesesFecha = (fechaStr, meses) => {
  const p = soloFecha(fechaStr).split('-').map(Number);
  if (p.length !== 3 || p.some(isNaN)) return '';
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  d.setUTCMonth(d.getUTCMonth() + meses);
  return d.toISOString().slice(0, 10);
};

/** Meses hacia adelante a partir de los cuales la anomalía queda como FUTURO. */
export const MESES_FUTURO = 3;

/** Primer día que cuenta como FUTURO (hoy + 3 meses + 1 día). */
export const primerDiaFuturo = (hoy = obtenerFechaCortaLima()) => sumarDiasFecha(sumarMesesFecha(hoy, MESES_FUTURO), 1);

/**
 * Fecha planificada permitida: dentro de los próximos DIAS_MAX_FECHA_PLAN días
 * o a más de MESES_FUTURO meses (estado FUTURO). El tramo intermedio no se permite.
 */
export const fechaPlanPermitida = (fecha, hoy = obtenerFechaCortaLima()) => {
  const f = soloFecha(fecha);
  if (!f) return true;
  return f <= sumarDiasFecha(hoy, DIAS_MAX_FECHA_PLAN) || f >= primerDiaFuturo(hoy);
};

/** Fecha planificada que manda hoy: 3ª (elevación) → 2ª → 1ª. */
export const fechaPlanVigente = (d) =>
  soloFecha(d?.tercera_fecha_planificada_elevacion) ||
  soloFecha(d?.segunda_fecha_planificada) ||
  soloFecha(d?.fecha_planificada);

/** Qué número de fecha está vigente (1, 2, 3) o 0 si no hay. */
export const numeroFechaVigente = (d) => {
  if (soloFecha(d?.tercera_fecha_planificada_elevacion)) return 3;
  if (soloFecha(d?.segunda_fecha_planificada)) return 2;
  if (soloFecha(d?.fecha_planificada)) return 1;
  return 0;
};

/**
 * Estado según las reglas:
 *   cancelación → CANCELADO | cierre → CERRADO | sin fecha plan → ANOMALIA
 *   fecha vigente < hoy → ATRASADO | > hoy + 3 meses → FUTURO | resto → EN PROCESO
 */
export const calcularEstadoAnomalia = (d, hoy = obtenerFechaCortaLima()) => {
  if (!d) return 'ANOMALIA';
  if (d.fecha_cancelacion) return 'CANCELADO';
  if (d.fecha_cierre || normalizar(d.estado) === 'cerrado') return 'CERRADO';
  const vigente = fechaPlanVigente(d);
  if (!vigente) return 'ANOMALIA';
  if (vigente < hoy) return 'ATRASADO';
  if (vigente > sumarMesesFecha(hoy, MESES_FUTURO)) return 'FUTURO';
  return 'EN PROCESO';
};

export const esPendienteEnvio = (item) =>
  item?._sincronizado === false || String(item?.id || '').startsWith('local_');

/** Estado que se muestra en pantalla (incluye ATRASADO calculado al vuelo y PENDIENTE DE ENVÍO). */
export const estadoVisualAnomalia = (item) => {
  if (esPendienteEnvio(item)) return ESTADO_PENDIENTE_ENVIO;
  return calcularEstadoAnomalia(item);
};

/** ¿El empleado coincide con una referencia (id o nombre)? */
export const esMismaPersona = (usuario, id, nombre) => {
  if (!usuario) return false;
  if (id && usuario.id && String(id) === String(usuario.id)) return true;
  const n = normalizar(nombre);
  return Boolean(n) && (n === normalizar(usuario.nombre) || n === normalizar(usuario.usuario));
};

/**
 * Pueden cerrar la tarjeta (EN PROCESO / ATRASADO):
 *   1) el responsable de cierre (principal; por defecto el dueño de la zona, se puede cambiar en el análisis)
 *   2) el dueño de la zona (usuario_asignado)
 *   3) quien la registró (usuario_registro)
 */
export const puedeCerrarAnomalia = (item, usuario) => {
  if (!item || esPendienteEnvio(item)) return false;
  const est = estadoVisualAnomalia(item);
  if (est !== 'EN PROCESO' && est !== 'ATRASADO') return false;
  return (
    esMismaPersona(usuario, item.responsable_cierre_id, item.responsable_cierre) ||
    esMismaPersona(usuario, item.usuario_asignado_id, item.usuario_asignado) ||
    esMismaPersona(usuario, item.usuario_registro_id, item.usuario_registro)
  );
};

export const rolNormalizado = (u) => normalizar(u?.rol || u?.role || u?.roles?.nombre || '');
export const esRolAnalista = (u) => ['admin', 'supervisor', 'superadmin', 'super_admin'].includes(rolNormalizado(u));
export const esRolSuperAdmin = (u) => ['superadmin', 'super_admin', 'super administrador'].includes(rolNormalizado(u));

/** URL de Drive (…/file/d/ID/view) → imagen embebible. */
export const urlImagenDrive = (url, ancho = 1000) => {
  const s = String(url || '');
  const m = s.match(/\/d\/([a-zA-Z0-9_-]+)/) || s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return m ? `https://lh3.googleusercontent.com/d/${m[1]}=w${ancho}` : s;
};

// =========================================================================
// CATÁLOGOS (empleados, áreas, cargos, reason codes, ubicaciones, zonas)
// =========================================================================
const KEY_CATALOGOS = 'hco_catalogos_anomalias_v1';
const COLUMNAS_EMPLEADO = 'id, dni, usuario, nombre, tipo, rol, estado, area_id, cargo_id, jefe_directo_id, foto_url';

const descargarTodo = async (tabla, columnas, orden) => {
  const filas = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await supabase.from(tabla).select(columnas).order(orden).range(i, i + 999);
    if (error) throw error;
    filas.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return filas;
};

const armarUbicaciones = (ubicaciones, zonas) => {
  const zonaPorId = new Map(zonas.map((z) => [String(z.id_zonas), z]));
  const zonaPorNombre = new Map(zonas.map((z) => [normalizar(z.zona_asignada), z]));
  return ubicaciones
    .filter((u) => u.ubicacion && !normalizar(u.estado).includes('inactiv'))
    .map((u) => {
      const z = zonaPorId.get(String(u.id_zonas)) || zonaPorNombre.get(normalizar(u.zona_asignada)) || {};
      return {
        id_ubicacion: u.id_ubicacion,
        ubicacion: String(u.ubicacion).trim(),
        id_zonas: u.id_zonas ?? z.id_zonas ?? null,
        zona_asignada: u.zona_asignada || z.zona_asignada || '',
        zona_fisica: z.zona_fisica || '',
        dueno_id: z.id_personal_asignado || null,
        dueno_nombre: z.personal_asignado || '',
      };
    })
    .sort((a, b) => a.ubicacion.localeCompare(b.ubicacion));
};

const descargarCatalogos = async () => {
  const [empleados, areas, cargos, reasons, ubicaciones, zonas] = await Promise.all([
    descargarTodo('empleados', COLUMNAS_EMPLEADO, 'nombre'),
    supabase.from('areas').select('id, nombre').order('nombre').then((r) => r.data || []),
    supabase.from('cargos').select('id, nombre').order('nombre').then((r) => r.data || []),
    supabase.from('reason_code').select('id_reason, reason_code, descripcion, tipo').order('reason_code').then((r) => r.data || []),
    descargarTodo('ubicaciones_almacen', 'id_ubicacion, ubicacion, id_zonas, zona_asignada, estado', 'id_ubicacion'),
    supabase.from('zona_almacen').select('id_zonas, zona_asignada, zona_fisica, personal_asignado, id_personal_asignado').then((r) => r.data || []),
  ]);

  const catalogos = {
    empleados,
    areas,
    cargos,
    reasonCodes: reasons
      .filter((r) => r.reason_code)
      .map((r) => ({ ...r, tipo_tarjeta: tipoTarjetaDesdeTexto(r.tipo) })),
    ubicaciones: armarUbicaciones(ubicaciones, zonas),
    zonas,
  };

  try {
    localStorage.setItem(KEY_CATALOGOS, JSON.stringify({ ts: Date.now(), data: catalogos }));
  } catch {
    // cuota llena / modo privado: solo se pierde la copia offline
  }
  return catalogos;
};

const leerCatalogosGuardados = () => {
  try {
    const raw = localStorage.getItem(KEY_CATALOGOS);
    return raw ? JSON.parse(raw).data : null;
  } catch {
    return null;
  }
};

const CATALOGOS_VACIOS = { empleados: [], areas: [], cargos: [], reasonCodes: [], ubicaciones: [], zonas: [] };

export const obtenerCatalogosAnomalias = async () => {
  if (navigator.onLine) {
    try {
      return await consultaCacheada('catalogos:anomalias', descargarCatalogos, 10 * MIN);
    } catch (e) {
      console.warn('Catálogos de anomalías desde la copia local:', e);
    }
  }
  return leerCatalogosGuardados() || CATALOGOS_VACIOS;
};

// =========================================================================
// ZONAS (responsable de cada zona del almacén; solo el área BPE las edita)
// =========================================================================
export const esAreaBpe = (nombreArea) => normalizar(nombreArea) === 'bpe';

export const obtenerZonasAlmacen = async () => {
  const { data, error } = await supabase
    .from('zona_almacen')
    .select('id_zonas, zona_asignada, zona_fisica, personal_asignado, id_personal_asignado')
    .order('id_zonas');
  if (error) throw error;
  return data || [];
};

/** cambios: [{ id_zonas, id_personal_asignado, personal_asignado }] */
export const guardarResponsablesZonas = async (cambios) => {
  for (const c of cambios) {
    const { data, error } = await supabase
      .from('zona_almacen')
      .update({ id_personal_asignado: c.id_personal_asignado, personal_asignado: c.personal_asignado })
      .eq('id_zonas', c.id_zonas)
      .select('id_zonas');
    if (error) throw error;
    // Con RLS, un update sin permiso no da error: simplemente no cambia filas
    if (!data?.length) throw new Error('No tiene permiso para editar zonas (solo personal del área BPE).');
  }
  // El registro de anomalías debe ver ya el nuevo dueño de zona
  invalidarConsultas('catalogos:anomalias');
  try { localStorage.removeItem(KEY_CATALOGOS); } catch { /* sin storage */ }
};

// =========================================================================
// LECTURA
// =========================================================================
export const obtenerAnomalias = async () => {
  if (navigator.onLine) {
    try {
      if (!estaFresco(TABLA)) await sincronizarAnomaliasPendientes();
      await sincronizarTabla({
        tabla: TABLA,
        columnas: '*',
        clave: 'id',
        tablaLocal: localDb.tarjetas_anomalias,
        esPendiente: esPendienteEnvio,
      });
    } catch (err) {
      console.warn('Sin conexión estable, leyendo anomalías desde Dexie local...', err);
    }
  }
  return localDb.tarjetas_anomalias.toArray();
};

export const obtenerAnomaliaPorId = async (id) => {
  if (navigator.onLine && !String(id).startsWith('local_')) {
    try {
      const { data, error } = await supabase.from(TABLA).select('*').eq('id', id).maybeSingle();
      if (!error && data) {
        await localDb.tarjetas_anomalias.put({ ...data, _sincronizado: true });
        return data;
      }
    } catch (e) {
      console.warn('Leyendo anomalía desde Dexie local...', e);
    }
  }
  return localDb.tarjetas_anomalias.get(id);
};

// =========================================================================
// ESCRITURA
// =========================================================================
const nombreFoto = (prefijo, quien) =>
  `${prefijo}_${String(quien || 'usuario').replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 40)}_${Date.now()}.jpg`;

const subirFoto = (dataUrl, prefijo, quien) =>
  subirImagenDrive(dataUrl, nombreFoto(prefijo, quien), { destino: 'anomalias' });

/** Correos automáticos (no bloquean el guardado si fallan). */
export const notificarAnomalia = async (tipo, id) => {
  try {
    const { error } = await supabase.functions.invoke('notificar-anomalia', { body: { tipo, id } });
    if (error) throw error;
    return true;
  } catch (e) {
    console.warn(`No se pudo enviar el correo (${tipo}):`, e);
    return false;
  }
};

const insertarEnSupabase = async (datos, fotoDataUrl) => {
  const foto_inicial = fotoDataUrl ? await subirFoto(fotoDataUrl, 'ANOMALIA', datos.usuario_registro) : datos.foto_inicial || null;
  const { data, error } = await supabase.from(TABLA).insert([{ ...datos, foto_inicial }]).select().single();
  if (error) throw error;
  await localDb.tarjetas_anomalias.put({ ...data, _sincronizado: true });
  return { ...data, _sincronizado: true };
};

/**
 * Registra una anomalía. Con internet: sube la foto a Drive e inserta.
 * Sin internet (o si falla la red): queda en Dexie + cola, con la foto en base64.
 */
export const crearAnomalia = async (payload, fotoDataUrl) => {
  const ahora = obtenerFechaHoraLima();
  const datos = {
    ...payload,
    estado: 'ANOMALIA',
    fecha_registro: payload.fecha_registro || ahora,
    fechahora_actualiza: ahora,
  };

  if (navigator.onLine) {
    try {
      return await insertarEnSupabase(datos, fotoDataUrl);
    } catch (err) {
      const esRed = /fetch|network|load failed|timeout/i.test(String(err?.message || err));
      if (!esRed) throw err;
      console.warn('Fallo de red al registrar anomalía, guardando offline...', err);
    }
  }

  const idLocal = 'local_' + Date.now();
  const registroOffline = { ...datos, id: idLocal, id_anomalia: 'PENDIENTE', foto_inicial: fotoDataUrl, _sincronizado: false };
  await localDb.tarjetas_anomalias.put(registroOffline);
  await localDb.sync_queue.add({ tabla: TABLA, operacion: 'INSERT', payload: { idLocal, datos, fotoDataUrl } });
  return registroOffline;
};

// =========================================================================
// TARJETA AUTOMÁTICA DESDE EL CHECKLIST MHE / PIV (equipo INOPERATIVO)
// =========================================================================
export const MHE_AUTO_UBICACION = 'ZONA QHSE';
export const MHE_AUTO_REASON = 'MANTENIMIENTO DE EQUIPOS, HERRAMIENTAS Y PIV - LOTO';
export const MHE_AUTO_FUENTE = 'CHECKLIST';

/**
 * Crea la tarjeta de anomalía cuando un checklist MHE/PIV sale INOPERATIVO.
 * Ubicación ZONA QHSE, reason code de mantenimiento PIV - LOTO, fuente CHECKLIST.
 * Funciona sin internet (queda en cola con la foto, igual que un registro manual).
 *
 * @param {Object} p
 * @param {Object} p.usuario      - authUser de quien hizo el checklist
 * @param {string} p.descripcion  - texto de "Describa las observaciones"
 * @param {string} p.fotoDataUrl  - foto de la inoperatividad (data URL)
 * @param {string} [p.serieEquipo]
 */
export const crearAnomaliaPorMheInoperativo = async ({ usuario, descripcion, fotoDataUrl, serieEquipo }) => {
  const cat = await obtenerCatalogosAnomalias();

  const ubic =
    cat.ubicaciones.find((u) => normalizar(u.ubicacion) === normalizar(MHE_AUTO_UBICACION)) ||
    cat.ubicaciones.find((u) => normalizar(u.zona_asignada) === normalizar(MHE_AUTO_UBICACION));
  if (!ubic) throw new Error(`No se encontró la ubicación "${MHE_AUTO_UBICACION}" en el catálogo.`);

  const sinEspacios = (t) => normalizar(t).replace(/\s+/g, ' ');
  const reason = cat.reasonCodes.find((r) => sinEspacios(r.reason_code) === sinEspacios(MHE_AUTO_REASON));
  if (!reason) throw new Error(`No se encontró el reason code "${MHE_AUTO_REASON}".`);

  const yo = cat.empleados.find((e) => String(e.id) === String(usuario?.id));
  const area = cat.areas.find((a) => String(a.id) === String(yo?.area_id ?? usuario?.area_id));
  const jefe = cat.empleados.find((e) => String(e.id) === String(yo?.jefe_directo_id));
  const nombre = yo?.nombre || usuario?.nombre || '';

  const texto = String(descripcion || '').trim();
  const payload = {
    usuario_registro_id: yo?.id || usuario?.id || null,
    usuario_registro: nombre,
    area_registro_id: area?.id ?? null,
    area_registro: area?.nombre || usuario?.area_nombre || null,
    jefe_directo_id: jefe?.id || null,
    jefe_directo: jefe?.nombre || null,
    tipo_tarjeta: reason.tipo_tarjeta || 'MANTENIMIENTO',
    reason_code: reason.reason_code,
    descripcion_reason: reason.descripcion || null,
    fuente: MHE_AUTO_FUENTE,
    id_ubicacion: ubic.id_ubicacion,
    ubicacion: ubic.ubicacion,
    id_zonas: ubic.id_zonas,
    zona_asignada: ubic.zona_asignada,
    descripcion: serieEquipo ? `Equipo ${serieEquipo}: ${texto}` : texto,
    usuario_asignado_id: ubic.dueno_id || null,
    usuario_asignado: ubic.dueno_nombre || '',
    responsable_cierre_id: ubic.dueno_id || null,
    responsable_cierre: ubic.dueno_nombre || '',
    usuario_actualiza: nombre,
  };

  return crearAnomalia(payload, fotoDataUrl);
};

/** Actualiza análisis / reprogramación / cancelación (encola si no hay red). */
export const actualizarAnomalia = async (id, cambios) => {
  const payload = { ...cambios, fechahora_actualiza: obtenerFechaHoraLima() };

  if (String(id).startsWith('local_')) {
    const actual = await localDb.tarjetas_anomalias.get(id);
    const fusionado = { ...(actual || {}), ...payload, id, _sincronizado: false };
    await localDb.tarjetas_anomalias.put(fusionado);
    const enCola = await localDb.sync_queue.filter((i) => i.tabla === TABLA && i.payload?.idLocal === id).toArray();
    for (const item of enCola) {
      await localDb.sync_queue.update(item.id, { payload: { ...item.payload, datos: { ...item.payload.datos, ...payload } } });
    }
    return fusionado;
  }

  if (navigator.onLine) {
    try {
      const { data, error } = await supabase.from(TABLA).update(payload).eq('id', id).select().single();
      if (error) throw error;
      await localDb.tarjetas_anomalias.put({ ...data, _sincronizado: true });
      return { ...data, _sincronizado: true };
    } catch (err) {
      const esRed = /fetch|network|load failed|timeout/i.test(String(err?.message || err));
      if (!esRed) throw err;
      console.warn('Fallo de red al actualizar anomalía, encolando...', err);
    }
  }

  const previo = await localDb.tarjetas_anomalias.get(id);
  const local = { ...(previo || {}), ...payload, _sincronizado: false };
  await localDb.tarjetas_anomalias.put(local);
  await localDb.sync_queue.add({ tabla: TABLA, operacion: 'UPDATE', payload: { idRegistro: id, cambios: payload } });
  return local;
};

/** Cierre con foto: solo con internet (la foto debe quedar en Drive en el momento). */
export const cerrarAnomalia = async (id, fotoDataUrl, usuario) => {
  if (!navigator.onLine) throw new Error('Sin conexión. El cierre solo se puede enviar con internet.');
  if (!fotoDataUrl) throw new Error('Debe adjuntar la foto de cierre.');
  const foto_cierre = await subirFoto(fotoDataUrl, 'ANOMALIA_CIERRE', usuario?.nombre);
  const ahora = obtenerFechaHoraLima();
  const { data, error } = await supabase
    .from(TABLA)
    .update({
      estado: 'CERRADO',
      fecha_cierre: ahora,
      foto_cierre,
      cerrado_por: usuario?.nombre || '',
      usuario_actualiza: usuario?.nombre || '',
      fechahora_actualiza: ahora,
    })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  await localDb.tarjetas_anomalias.put({ ...data, _sincronizado: true });
  return data;
};

// =========================================================================
// SINCRONIZACIÓN OFFLINE → SUPABASE (la llama useSync)
// =========================================================================
export const sincronizarAnomaliasPendientes = async () => {
  if (!navigator.onLine) return { synced: 0, failed: 0 };
  let synced = 0;
  let failed = 0;

  const pendientes = await localDb.sync_queue.filter((i) => i.tabla === TABLA).toArray();
  for (const item of pendientes) {
    try {
      if (item.operacion === 'INSERT') {
        const { idLocal, datos, fotoDataUrl } = item.payload;
        const limpio = { ...datos };
        delete limpio.id;
        delete limpio.id_anomalia;
        delete limpio._sincronizado;
        await insertarEnSupabase(limpio, fotoDataUrl);
        if (idLocal) await localDb.tarjetas_anomalias.delete(idLocal);
      } else if (item.operacion === 'UPDATE') {
        const { idRegistro, cambios } = item.payload;
        const limpio = { ...cambios };
        delete limpio._sincronizado;
        const { data, error } = await supabase.from(TABLA).update(limpio).eq('id', idRegistro).select().single();
        if (error) throw error;
        await localDb.tarjetas_anomalias.put({ ...data, _sincronizado: true });
      }
      await localDb.sync_queue.delete(item.id);
      synced++;
    } catch (err) {
      console.error('Error sincronizando anomalía:', err);
      failed++;
    }
  }
  return { synced, failed };
};

// =========================================================================
// TIEMPO REAL: aplica un evento de 'tarjetas_anomalias' en Dexie
// =========================================================================
export const registrarCambioRemotoAnomalia = async (cambio) => {
  try {
    if (cambio.tipo === 'DELETE') {
      if (cambio.anterior?.id === undefined) return false;
      await localDb.tarjetas_anomalias.delete(cambio.anterior.id);
      return true;
    }
    const fila = cambio.nuevo;
    if (!fila || fila.id === undefined) return false;
    const local = await localDb.tarjetas_anomalias.get(fila.id);
    if (local && local._sincronizado === false) return false;
    await localDb.tarjetas_anomalias.put({ ...fila, _sincronizado: true });
    return true;
  } catch (err) {
    console.warn('No se pudo aplicar el cambio remoto de anomalías:', err);
    return false;
  }
};
