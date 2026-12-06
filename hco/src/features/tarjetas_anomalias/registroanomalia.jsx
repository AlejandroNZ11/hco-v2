import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FaCamera, FaImages, FaTrashAlt, FaCheckDouble, FaLock } from 'react-icons/fa';

import Loading from '../../layouts/Loading';
import {
  obtenerCatalogosAnomalias,
  obtenerAnomaliaPorId,
  crearAnomalia,
  actualizarAnomalia,
  cerrarAnomalia,
  notificarAnomalia,
  obtenerFechaHoraLima,
  obtenerFechaCortaLima,
  calcularEstadoAnomalia,
  estadoVisualAnomalia,
  fuentesParaTipoEmpleado,
  tipoTarjetaDesdeTexto,
  puedeCerrarAnomalia,
  esRolAnalista,
  esRolSuperAdmin,
  rolNormalizado,
  esAreaBpe,
  esPendienteEnvio,
  normalizar,
  sumarDiasFecha,
  fechaPlanPermitida,
  primerDiaFuturo,
  MESES_FUTURO,
  urlImagenDrive,
  TIPOS_TARJETA,
  NIVELES_RIESGO,
  EMPRESAS_RESPONSABLES,
  DIAS_MAX_FECHA_PLAN,
} from '../../services/anomaliasService';
import FechaPlanPicker from './FechaPlanPicker';
import './registroanomalia.css';

const DESC_MIN = 10;
const DESC_MAX = 150;
const COMENTARIO_MIN = 5;
const COMENTARIO_MAX = 150;

function getStoredAuthUser() {
  const raw = localStorage.getItem('authUser') || sessionStorage.getItem('authUser');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

const soloFecha = (v) => (v ? String(v).slice(0, 10) : '');
const fechaHoraTexto = (v) => (v ? String(v).replace('T', ' ').slice(0, 19) : '');

/** Comprime la foto a JPEG (máx. 1280 px) para subirla rápido a Drive. */
const comprimirImagen = (file, maxWidth = 1280, calidad = 0.75) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const escala = Math.min(1, maxWidth / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * escala);
        canvas.height = Math.round(img.height * escala);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', calidad));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

const FORM_VACIO = {
  // Registro
  id_anomalia: '',
  fecha_registro: '',
  usuario_registro_id: null,
  usuario_registro: '',
  area_registro_id: null,
  area_registro: '',
  cargo_registro: '',
  jefe_directo_id: null,
  jefe_directo: '',
  tipo_tarjeta: '',
  reason_code: '',
  descripcion_reason: '',
  fuente: '',
  ubicacion: '',
  id_ubicacion: null,
  id_zonas: null,
  zona_asignada: '',
  usuario_asignado_id: null,
  usuario_asignado: '',
  descripcion: '',
  foto_inicial: '',
  // Análisis
  area_responsable_id: '',
  area_responsable: '',
  responsable_cierre_id: '',
  responsable_cierre: '',
  empresa_responsable: '',
  nivel_riesgo: '',
  estado_seguridad: '',
  fecha_planificada: '',
  segunda_fecha_planificada: '',
  comentario_segunda_fecha_planificada: '',
  tercera_fecha_planificada_elevacion: '',
  comentario_tercera_fecha_planificada_elevacion: '',
  fecha_cancelacion: '',
  comentario_cancelacion: '',
  // Cierre / auditoría
  fecha_cierre: '',
  foto_cierre: '',
  cerrado_por: '',
  fechahora_actualiza: '',
  usuario_actualiza: '',
};

/* ---------- Texto de solo lectura que crece con su contenido (laptop y celular) ---------- */
function TextareaAuto({ value, placeholder }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ajustar = () => {
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + 2 + 'px';
    };
    ajustar();
    window.addEventListener('resize', ajustar);
    return () => window.removeEventListener('resize', ajustar);
  }, [value]);
  return <textarea ref={ref} rows={1} className="textarea-auto" value={value || ''} placeholder={placeholder} readOnly />;
}

/* ---------- Bloque de foto (tomar / galería / vista previa) ---------- */
function CampoFoto({ titulo, badge, valor, editable, onCambiar, onQuitar, onVer, vacioTexto }) {
  const camaraRef = useRef(null);
  const galeriaRef = useRef(null);

  const elegir = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) onCambiar(file);
  };

  const src = valor && String(valor).startsWith('data:') ? valor : urlImagenDrive(valor, 900);

  return (
    <div className={`field ${editable ? 'field-manual' : 'field-auto'}`}>
      <label>
        {titulo} <span className={`field-badge ${editable ? 'manual' : 'auto'}`}>{badge}</span>
      </label>

      {editable && (
        <div className="photo-actions">
          <input ref={camaraRef} type="file" accept="image/*" capture="environment" hidden onChange={elegir} />
          <input ref={galeriaRef} type="file" accept="image/*" hidden onChange={elegir} />
          <button type="button" className="photo-btn" onClick={() => camaraRef.current?.click()}>
            <FaCamera /> Tomar foto
          </button>
          <button type="button" className="photo-btn" onClick={() => galeriaRef.current?.click()}>
            <FaImages /> Abrir galería
          </button>
        </div>
      )}

      {valor ? (
        <div className="photo-preview">
          <img src={src} alt={titulo} onClick={() => onVer(src)} />
          {editable && onQuitar && (
            <button type="button" className="link-btn" onClick={onQuitar}>
              <FaTrashAlt /> Quitar foto
            </button>
          )}
        </div>
      ) : (
        !editable && <div className="photo-empty">{vacioTexto || 'Sin foto'}</div>
      )}
    </div>
  );
}

function RegistroAnomaliaContenido() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const anomaliaId = searchParams.get('id');
  const modoCierre = searchParams.get('modo') === 'cierre';
  const esEdicion = Boolean(anomaliaId);

  const [currentUser] = useState(() => getStoredAuthUser());
  const [loading, setLoading] = useState(false);
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  const [catalogos, setCatalogos] = useState({ empleados: [], areas: [], cargos: [], reasonCodes: [], ubicaciones: [] });
  const [miFicha, setMiFicha] = useState(null);
  const [original, setOriginal] = useState(null); // registro tal como está guardado
  const [form, setForm] = useState(FORM_VACIO);
  const [fotoInicialNueva, setFotoInicialNueva] = useState('');
  const [fotoCierre, setFotoCierre] = useState('');

  const [busquedaUbicacion, setBusquedaUbicacion] = useState('');
  const [mostrarUbicaciones, setMostrarUbicaciones] = useState(false);
  const [imagenAmpliada, setImagenAmpliada] = useState('');

  const cierreRef = useRef(null);

  const [aviso, setAviso] = useState({ visible: false, tipo: 'warning', titulo: '', mensaje: '', extra: '', onClose: null });
  const mostrarAviso = (tipo, titulo, mensaje, extra = '', onClose = null) =>
    setAviso({ visible: true, tipo, titulo, mensaje, extra, onClose });
  const cerrarAviso = () => {
    const cb = aviso.onClose;
    setAviso((p) => ({ ...p, visible: false, onClose: null }));
    if (typeof cb === 'function') cb();
  };

  const set = (campo, valor) => setForm((p) => ({ ...p, [campo]: valor }));

  // ---------------------------------------------------------------- permisos
  const hoy = obtenerFechaCortaLima();
  const esAnalista = esRolAnalista(currentUser);
  const esSuper = esRolSuperAdmin(currentUser);
  const areaUsuario = useMemo(() => {
    const a = catalogos.areas.find((x) => String(x.id) === String(miFicha?.area_id || currentUser?.area_id));
    return a?.nombre || currentUser?.area_nombre || '';
  }, [catalogos.areas, miFicha, currentUser]);

  const estadoGuardado = original ? estadoVisualAnomalia(original) : 'ANOMALIA';
  const finalizada = ['CERRADO', 'CANCELADO'].includes(estadoGuardado);
  const tipoActual = tipoTarjetaDesdeTexto(form.tipo_tarjeta);
  const esTarjetaSeguridad = tipoActual === 'SEGURIDAD';

  const puedeEditarDetalle = !esEdicion || (esSuper && !esPendienteEnvio(original));
  const puedeAnalizar = esEdicion && esAnalista && (!finalizada || esSuper);
  const puedeCerrar = esEdicion && puedeCerrarAnomalia(original, currentUser);
  const puedeReprogramar = esEdicion && !finalizada && (puedeAnalizar || puedeCerrar);
  const cancelando = Boolean(form.fecha_cancelacion);
  // Una tarjeta cancelada (o que se está cancelando) ya no requiere validación de seguridad
  const seguridadCancelada = estadoGuardado === 'CANCELADO' || cancelando;

  const esValidador = ['qhse', 'bpe'].includes(normalizar(areaUsuario));
  // BPE + supervisor y el superadmin validan en cualquier estado; el resto de validadores solo si no está finalizada
  const validaEnCualquierEstado = esSuper || (esAreaBpe(areaUsuario) && rolNormalizado(currentUser) === 'supervisor');
  const puedeValidar =
    esEdicion && esTarjetaSeguridad && !seguridadCancelada &&
    (validaEnCualquierEstado || (esValidador && !finalizada));

  // Fechas: la 1ª se fija al analizar; la 2ª solo si la 1ª ya venció; la 3ª solo si la 2ª ya venció
  const primeraGuardada = soloFecha(original?.fecha_planificada);
  const segundaGuardada = soloFecha(original?.segunda_fecha_planificada);
  const terceraGuardada = soloFecha(original?.tercera_fecha_planificada_elevacion);
  // Fechas permitidas: hasta DIAS_MAX_FECHA_PLAN días, o a más de MESES_FUTURO meses (FUTURO). El super admin no tiene límite.
  const limitarFechas = !esSuper;
  const fechaFueraDeRango = (valor, guardada) => limitarFechas && valor && valor !== guardada && !fechaPlanPermitida(valor, hoy);
  const textoRangoFechas = `${sumarDiasFecha(hoy, DIAS_MAX_FECHA_PLAN).split('-').reverse().join('/')} o desde el ${primerDiaFuturo(hoy).split('-').reverse().join('/')}`;
  const permitidoCalendario = (f) => !limitarFechas || fechaPlanPermitida(f, hoy);
  const saltosCalendario = limitarFechas ? [{ texto: `+${MESES_FUTURO} meses`, fecha: primerDiaFuturo(hoy) }] : [];
  const ayudaFecha = (valor, guardada) => {
    if (fechaFueraDeRango(valor, guardada)) {
      return <small className="fecha-plan-ayuda error">Solo hasta {DIAS_MAX_FECHA_PLAN} días o a más de {MESES_FUTURO} meses (hasta el {textoRangoFechas}).</small>;
    }
    if (valor && valor >= primerDiaFuturo(hoy)) {
      return <small className="fecha-plan-ayuda futuro">Más de {MESES_FUTURO} meses: la anomalía quedará en estado FUTURO.</small>;
    }
    return null;
  };

  const habilitaPrimera = puedeAnalizar && !cancelando && !segundaGuardada && (!primeraGuardada || primeraGuardada >= hoy || esSuper);
  const habilitaSegunda = puedeReprogramar && !cancelando && primeraGuardada && primeraGuardada < hoy && !terceraGuardada && !(segundaGuardada && segundaGuardada < hoy);
  const habilitaTercera = puedeReprogramar && !cancelando && segundaGuardada && segundaGuardada < hoy && !(terceraGuardada && terceraGuardada < hoy && !esSuper);

  const estadoCalculado = calcularEstadoAnomalia({ ...form, estado: original?.estado });

  async function inicializar() {
    setLoading(true);
    try {
      const cat = await obtenerCatalogosAnomalias();
      setCatalogos(cat);

      const yo = cat.empleados.find(
        (e) => (currentUser?.id && String(e.id) === String(currentUser.id)) || (currentUser?.dni && String(e.dni) === String(currentUser.dni)),
      ) || currentUser;
      setMiFicha(yo);

      if (esEdicion) {
        const reg = await obtenerAnomaliaPorId(anomaliaId);
        if (!reg) {
          mostrarAviso('danger', 'No encontrado', 'No se encontró la anomalía seleccionada.', '', () => navigate('/anomalias/tracking'));
          return;
        }
        setOriginal(reg);

        const creador = cat.empleados.find((e) => String(e.id) === String(reg.usuario_registro_id));
        const cargo = cat.cargos.find((c) => String(c.id) === String(creador?.cargo_id))?.nombre || '';
        const respEmp = cat.empleados.find((e) => String(e.id) === String(reg.responsable_cierre_id));

        const datos = {};
        Object.keys(FORM_VACIO).forEach((k) => {
          datos[k] = reg[k] ?? FORM_VACIO[k];
        });
        ['fecha_planificada', 'segunda_fecha_planificada', 'tercera_fecha_planificada_elevacion', 'fecha_cancelacion'].forEach((k) => {
          datos[k] = soloFecha(reg[k]);
        });
        datos.tipo_tarjeta = tipoTarjetaDesdeTexto(reg.tipo_tarjeta);
        datos.cargo_registro = cargo;
        datos.area_responsable_id = reg.area_responsable_id || respEmp?.area_id || '';
        if (!datos.area_responsable && datos.area_responsable_id) {
          datos.area_responsable = cat.areas.find((a) => String(a.id) === String(datos.area_responsable_id))?.nombre || '';
        }
        if (!datos.empresa_responsable && esRolAnalista(currentUser)) datos.empresa_responsable = 'CEVA';
        setForm(datos);
        setBusquedaUbicacion(reg.ubicacion || '');
      } else {
        const area = cat.areas.find((a) => String(a.id) === String(yo?.area_id));
        const cargo = cat.cargos.find((c) => String(c.id) === String(yo?.cargo_id));
        const jefe = cat.empleados.find((e) => String(e.id) === String(yo?.jefe_directo_id));
        setForm({
          ...FORM_VACIO,
          usuario_registro_id: yo?.id || null,
          usuario_registro: yo?.nombre || currentUser?.nombre || '',
          area_registro_id: area?.id ?? yo?.area_id ?? null,
          area_registro: area?.nombre || currentUser?.area_nombre || '',
          cargo_registro: cargo?.nombre || currentUser?.cargo || '',
          jefe_directo_id: jefe?.id || yo?.jefe_directo_id || null,
          jefe_directo: jefe?.nombre || '',
        });
      }
    } catch (err) {
      console.error(err);
      mostrarAviso('danger', 'Error al cargar', err.message || 'No se pudieron cargar los datos.');
    } finally {
      setLoading(false);
    }
  }

  // ---------------------------------------------------------------- carga
  useEffect(() => {
    const on = () => setIsOnline(true);
    const off = () => setIsOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  useEffect(() => {
    if (!currentUser) {
      navigate('/');
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial de datos al montar
    inicializar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anomaliaId]);

  useEffect(() => {
    if (modoCierre && original && cierreRef.current) {
      setTimeout(() => cierreRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 250);
    }
  }, [modoCierre, original]);

  // ---------------------------------------------------------------- listas
  const empleadosActivos = useMemo(
    () => catalogos.empleados.filter((e) => !normalizar(e.estado).includes('inactivo')),
    [catalogos.empleados],
  );

  const fuentesDisponibles = useMemo(() => {
    const lista = fuentesParaTipoEmpleado(miFicha?.tipo);
    return form.fuente && !lista.includes(form.fuente) ? [form.fuente, ...lista] : lista;
  }, [miFicha, form.fuente]);

  const reasonSeleccionado = useMemo(
    () => catalogos.reasonCodes.find((r) => r.reason_code === form.reason_code) || null,
    [catalogos.reasonCodes, form.reason_code],
  );
  // El tipo sale del reason code; solo se elige a mano si el reason no tiene tipo en la tabla
  const tipoManual = Boolean(form.reason_code) && !reasonSeleccionado?.tipo_tarjeta && puedeEditarDetalle;

  const areaZona = useMemo(() => {
    const z = (catalogos.zonas || []).find(
      (x) => (form.id_zonas && String(x.id_zonas) === String(form.id_zonas)) || normalizar(x.zona_asignada) === normalizar(form.zona_asignada),
    );
    return z?.zona_fisica || '';
  }, [catalogos.zonas, form.id_zonas, form.zona_asignada]);

  const areaResponsableZona = useMemo(() => {
    const emp = catalogos.empleados.find(
      (e) => (form.usuario_asignado_id && String(e.id) === String(form.usuario_asignado_id)) ||
        (form.usuario_asignado && normalizar(e.nombre) === normalizar(form.usuario_asignado)),
    );
    return catalogos.areas.find((a) => String(a.id) === String(emp?.area_id))?.nombre || '';
  }, [catalogos.empleados, catalogos.areas, form.usuario_asignado_id, form.usuario_asignado]);

  const ubicacionesSugeridas = useMemo(() => {
    const q = normalizar(busquedaUbicacion);
    if (!q) return [];
    return catalogos.ubicaciones.filter((u) => normalizar(u.ubicacion).includes(q)).slice(0, 10);
  }, [busquedaUbicacion, catalogos.ubicaciones]);

  const empleadosDelArea = useMemo(() => {
    if (!form.area_responsable_id) return empleadosActivos;
    return empleadosActivos.filter((e) => String(e.area_id) === String(form.area_responsable_id));
  }, [empleadosActivos, form.area_responsable_id]);

  // ---------------------------------------------------------------- handlers
  const elegirTipo = (tipo) => {
    setForm((p) => ({ ...p, tipo_tarjeta: tipo, nivel_riesgo: tipo === 'SEGURIDAD' ? p.nivel_riesgo : '' }));
  };

  const elegirReason = (codigo) => {
    const r = catalogos.reasonCodes.find((x) => x.reason_code === codigo);
    const tipo = r?.tipo_tarjeta || '';
    setForm((p) => ({
      ...p,
      reason_code: codigo,
      descripcion_reason: r?.descripcion || '',
      tipo_tarjeta: tipo,
      nivel_riesgo: tipo === 'SEGURIDAD' ? p.nivel_riesgo : '',
    }));
  };

  const elegirUbicacion = (u) => {
    setBusquedaUbicacion(u.ubicacion);
    setMostrarUbicaciones(false);
    setForm((p) => ({
      ...p,
      ubicacion: u.ubicacion,
      id_ubicacion: u.id_ubicacion,
      id_zonas: u.id_zonas,
      zona_asignada: u.zona_asignada,
      usuario_asignado_id: u.dueno_id,
      usuario_asignado: u.dueno_nombre,
    }));
  };

  const escribirUbicacion = (texto) => {
    setBusquedaUbicacion(texto);
    setMostrarUbicaciones(true);
    const exacta = catalogos.ubicaciones.find((u) => normalizar(u.ubicacion) === normalizar(texto));
    if (exacta) {
      elegirUbicacion(exacta);
      setMostrarUbicaciones(true);
    } else {
      setForm((p) => ({ ...p, ubicacion: '', id_ubicacion: null, id_zonas: null, zona_asignada: '', usuario_asignado_id: null, usuario_asignado: '' }));
    }
  };

  const elegirAreaResponsable = (idArea) => {
    const area = catalogos.areas.find((a) => String(a.id) === String(idArea));
    setForm((p) => {
      const emp = empleadosActivos.find((e) => String(e.id) === String(p.responsable_cierre_id));
      const sigue = area && emp && String(emp.area_id) === String(area.id);
      return {
        ...p,
        area_responsable_id: area?.id ?? '',
        area_responsable: area?.nombre || '',
        responsable_cierre_id: sigue ? p.responsable_cierre_id : '',
        responsable_cierre: sigue ? p.responsable_cierre : '',
      };
    });
  };

  const elegirResponsable = (idEmp) => {
    const emp = empleadosActivos.find((e) => String(e.id) === String(idEmp));
    setForm((p) => {
      const area = !p.area_responsable_id && emp ? catalogos.areas.find((a) => String(a.id) === String(emp.area_id)) : null;
      return {
        ...p,
        responsable_cierre_id: emp?.id || '',
        responsable_cierre: emp?.nombre || '',
        ...(area ? { area_responsable_id: area.id, area_responsable: area.nombre } : {}),
      };
    });
  };

  const cambiarCancelacion = (fecha) => {
    setForm((p) => ({ ...p, fecha_cancelacion: fecha, comentario_cancelacion: fecha ? p.comentario_cancelacion : '' }));
  };

  const cargarFoto = async (file, destino) => {
    try {
      const dataUrl = await comprimirImagen(file);
      if (destino === 'inicial') setFotoInicialNueva(dataUrl);
      else setFotoCierre(dataUrl);
    } catch {
      mostrarAviso('danger', 'Imagen no válida', 'No se pudo procesar la imagen seleccionada.');
    }
  };

  // ---------------------------------------------------------------- validaciones
  const validarDetalle = () => {
    if (!form.ubicacion) return ['Ubicación inválida', 'Escriba y seleccione una ubicación válida de la lista.'];
    if (!form.usuario_asignado) return ['Zona sin responsable', `La zona ${form.zona_asignada || ''} no tiene personal asignado. Avise al administrador.`];
    if (!form.reason_code) return ['Reason Code requerido', 'Seleccione un Reason Code de la lista.'];
    if (!form.tipo_tarjeta) return ['Tipo de tarjeta requerido', 'El Reason Code no tiene tipo asignado: seleccione el tipo de tarjeta.'];
    if (!form.fuente) return ['Fuente requerida', 'Seleccione la fuente de la anomalía.'];
    const d = form.descripcion.trim();
    if (d.length < DESC_MIN || d.length > DESC_MAX) return ['Descripción', `La descripción debe tener entre ${DESC_MIN} y ${DESC_MAX} caracteres.`];
    if (!esEdicion && !fotoInicialNueva) return ['Foto inicial requerida', 'Tome o adjunte una foto de evidencia de la anomalía.'];
    return null;
  };

  const comentarioOk = (txt) => txt.trim().length >= COMENTARIO_MIN && txt.trim().length <= COMENTARIO_MAX;

  const validarAnalisis = () => {
    if (cancelando) {
      if (!comentarioOk(form.comentario_cancelacion)) return ['Comentario de cancelación', `Escriba el motivo de la cancelación (${COMENTARIO_MIN} a ${COMENTARIO_MAX} caracteres).`];
      return null;
    }
    const tocaAnalisis = puedeAnalizar && (form.fecha_planificada || form.responsable_cierre_id || primeraGuardada);
    if (tocaAnalisis) {
      if (!form.responsable_cierre) return ['Responsable de cierre', 'Seleccione la persona responsable de cerrar la anomalía.'];
      if (!form.empresa_responsable) return ['Empresa responsable', 'Seleccione la empresa responsable (CEVA o 3M).'];
      if (esTarjetaSeguridad && !form.nivel_riesgo) return ['Nivel de riesgo', 'Las tarjetas de SEGURIDAD requieren nivel de riesgo.'];
      if (!form.fecha_planificada) return ['Fecha planificada', 'Seleccione la fecha planificada.'];
    }
    const rangoMsg = `Elija una fecha dentro de los próximos ${DIAS_MAX_FECHA_PLAN} días o a más de ${MESES_FUTURO} meses (estado FUTURO).`;
    if (fechaFueraDeRango(form.fecha_planificada, primeraGuardada)) return ['Fecha planificada', rangoMsg];
    if (fechaFueraDeRango(form.segunda_fecha_planificada, segundaGuardada)) return ['Segunda fecha', rangoMsg];
    if (fechaFueraDeRango(form.tercera_fecha_planificada_elevacion, terceraGuardada)) return ['Fecha de elevación', rangoMsg];
    if (form.segunda_fecha_planificada !== segundaGuardada || form.comentario_segunda_fecha_planificada !== (original?.comentario_segunda_fecha_planificada || '')) {
      if (form.segunda_fecha_planificada && !comentarioOk(form.comentario_segunda_fecha_planificada)) {
        return ['Comentario de 2ª fecha', `La segunda fecha planificada requiere comentario (${COMENTARIO_MIN} a ${COMENTARIO_MAX} caracteres).`];
      }
    }
    if (form.tercera_fecha_planificada_elevacion && !comentarioOk(form.comentario_tercera_fecha_planificada_elevacion)) {
      return ['Comentario de elevación', `La tercera fecha (elevación) requiere comentario (${COMENTARIO_MIN} a ${COMENTARIO_MAX} caracteres).`];
    }
    return null;
  };

  // ---------------------------------------------------------------- guardar
  const registrar = async () => {
    const error = validarDetalle();
    if (error) return mostrarAviso('warning', error[0], error[1]);

    setLoading(true);
    try {
      const payload = {
        usuario_registro_id: form.usuario_registro_id,
        usuario_registro: form.usuario_registro,
        area_registro_id: form.area_registro_id ? Number(form.area_registro_id) : null,
        area_registro: form.area_registro || null,
        jefe_directo_id: form.jefe_directo_id || null,
        jefe_directo: form.jefe_directo || null,
        tipo_tarjeta: form.tipo_tarjeta,
        reason_code: form.reason_code,
        descripcion_reason: form.descripcion_reason || null,
        fuente: form.fuente,
        id_ubicacion: form.id_ubicacion,
        ubicacion: form.ubicacion,
        id_zonas: form.id_zonas,
        zona_asignada: form.zona_asignada,
        descripcion: form.descripcion.trim(),
        usuario_asignado_id: form.usuario_asignado_id || null,
        usuario_asignado: form.usuario_asignado,
        // Por defecto cierra el dueño de la zona; el analista puede reasignarlo
        responsable_cierre_id: form.usuario_asignado_id || null,
        responsable_cierre: form.usuario_asignado,
        usuario_actualiza: currentUser?.nombre || '',
      };
      const res = await crearAnomalia(payload, fotoInicialNueva);
      mostrarAviso(
        'success',
        'Anomalía registrada',
        res._sincronizado === false
          ? 'Guardada en el dispositivo (sin conexión). Se enviará automáticamente al recuperar señal.'
          : `La anomalía ${res.id_anomalia} fue registrada con éxito.`,
        `Asignada a: ${res.usuario_asignado || '-'}`,
        () => navigate('/anomalias/tracking'),
      );
    } catch (err) {
      console.error(err);
      mostrarAviso('danger', 'Error al registrar', err.message || 'Ocurrió un error inesperado.');
    } finally {
      setLoading(false);
    }
  };

  const guardarCambios = async () => {
    if (puedeEditarDetalle) {
      const e1 = validarDetalle();
      if (e1) return mostrarAviso('warning', e1[0], e1[1]);
    }
    const e2 = validarAnalisis();
    if (e2) return mostrarAviso('warning', e2[0], e2[1]);

    setLoading(true);
    try {
      const cambios = { usuario_actualiza: currentUser?.nombre || '' };

      if (puedeEditarDetalle) {
        Object.assign(cambios, {
          tipo_tarjeta: form.tipo_tarjeta,
          reason_code: form.reason_code,
          descripcion_reason: form.descripcion_reason || null,
          fuente: form.fuente,
          id_ubicacion: form.id_ubicacion,
          ubicacion: form.ubicacion,
          id_zonas: form.id_zonas,
          zona_asignada: form.zona_asignada,
          usuario_asignado_id: form.usuario_asignado_id || null,
          usuario_asignado: form.usuario_asignado,
          descripcion: form.descripcion.trim(),
        });
      }

      if (puedeAnalizar) {
        Object.assign(cambios, {
          area_responsable_id: form.area_responsable_id ? Number(form.area_responsable_id) : null,
          area_responsable: form.area_responsable || null,
          responsable_cierre_id: form.responsable_cierre_id || null,
          responsable_cierre: form.responsable_cierre || null,
          empresa_responsable: form.empresa_responsable || null,
          nivel_riesgo: esTarjetaSeguridad ? form.nivel_riesgo || null : null,
          fecha_planificada: form.fecha_planificada || null,
          fecha_cancelacion: form.fecha_cancelacion || null,
          comentario_cancelacion: form.fecha_cancelacion ? form.comentario_cancelacion.trim() : null,
        });
        if (form.fecha_planificada && !original?.fecha_en_proceso) cambios.fecha_en_proceso = obtenerFechaHoraLima();

        // Seguridad: asignar o cambiar el nivel de riesgo deja la tarjeta POR VALIDAR
        if (esTarjetaSeguridad && form.nivel_riesgo) {
          const cambioRiesgo = normalizar(form.nivel_riesgo) !== normalizar(original?.nivel_riesgo);
          if (cambioRiesgo || !original?.estado_seguridad) {
            cambios.estado_seguridad = 'POR VALIDAR';
            cambios.validado_por = null;
            cambios.fecha_validacion = null;
          }
        }
      }

      if (puedeReprogramar) {
        Object.assign(cambios, {
          segunda_fecha_planificada: form.segunda_fecha_planificada || null,
          comentario_segunda_fecha_planificada: form.segunda_fecha_planificada ? form.comentario_segunda_fecha_planificada.trim() : null,
          tercera_fecha_planificada_elevacion: form.tercera_fecha_planificada_elevacion || null,
          comentario_tercera_fecha_planificada_elevacion: form.tercera_fecha_planificada_elevacion
            ? form.comentario_tercera_fecha_planificada_elevacion.trim()
            : null,
        });
        if (form.tercera_fecha_planificada_elevacion !== terceraGuardada) cambios.correo_elevacion_enviado = false;
      }

      cambios.estado = calcularEstadoAnomalia({ ...original, ...cambios });

      const res = await actualizarAnomalia(anomaliaId, cambios);

      // Correos automáticos (no bloquean el guardado)
      const avisos = [];
      if (res._sincronizado !== false) {
        if (cambios.tercera_fecha_planificada_elevacion && cambios.tercera_fecha_planificada_elevacion !== terceraGuardada) {
          const ok = await notificarAnomalia('elevacion', anomaliaId);
          avisos.push(ok ? 'Se envió el correo de elevación a gerencia.' : 'No se pudo enviar el correo de elevación.');
        }
        if (esTarjetaSeguridad && normalizar(cambios.nivel_riesgo) === 'alto' && normalizar(original?.nivel_riesgo) !== 'alto') {
          const ok = await notificarAnomalia('riesgo_alto', anomaliaId);
          avisos.push(ok ? 'Se envió la alerta de riesgo ALTO a EHS.' : 'No se pudo enviar la alerta de riesgo ALTO.');
        }
      }

      mostrarAviso(
        'success',
        'Anomalía actualizada',
        res._sincronizado === false
          ? 'Cambios guardados en el dispositivo. Se enviarán al recuperar señal.'
          : `Los cambios de ${res.id_anomalia || 'la anomalía'} se guardaron correctamente.`,
        [`Estado: ${res.estado}`, ...avisos].join(' · '),
        () => navigate('/anomalias/tracking'),
      );
    } catch (err) {
      console.error(err);
      mostrarAviso('danger', 'Error al guardar', err.message || 'Ocurrió un error inesperado.');
    } finally {
      setLoading(false);
    }
  };

  const validarSeguridad = async () => {
    if (!original?.nivel_riesgo) {
      return mostrarAviso('warning', 'Falta nivel de riesgo', 'Guarde primero un nivel de riesgo con el botón Guardar antes de validar.');
    }
    if (normalizar(form.nivel_riesgo) !== normalizar(original.nivel_riesgo)) {
      return mostrarAviso('warning', 'Cambios sin guardar', 'Guarde primero el cambio de nivel de riesgo antes de validar.');
    }
    setLoading(true);
    try {
      await actualizarAnomalia(anomaliaId, {
        estado_seguridad: 'VALIDADO',
        validado_por: currentUser?.nombre || '',
        fecha_validacion: obtenerFechaHoraLima(),
        usuario_actualiza: currentUser?.nombre || '',
      });
      mostrarAviso('success', 'Validación registrada', 'El estado de seguridad quedó VALIDADO.', '', () => navigate('/anomalias/tracking'));
    } catch (err) {
      mostrarAviso('danger', 'Error al validar', err.message || 'No se pudo validar.');
    } finally {
      setLoading(false);
    }
  };

  const cerrar = async () => {
    if (!isOnline) return mostrarAviso('warning', 'Sin conexión', 'El cierre solo se puede enviar con internet.');
    if (!fotoCierre) return mostrarAviso('warning', 'Foto de cierre requerida', 'Tome o adjunte la foto de evidencia del cierre.');
    setLoading(true);
    try {
      const res = await cerrarAnomalia(anomaliaId, fotoCierre, currentUser);
      mostrarAviso('success', 'Anomalía cerrada', `La anomalía ${res.id_anomalia} quedó CERRADA.`, '', () => navigate('/anomalias/tracking'));
    } catch (err) {
      console.error(err);
      mostrarAviso('danger', 'Error al cerrar', err.message || 'No se pudo cerrar la anomalía.');
    } finally {
      setLoading(false);
    }
  };

  const onSubmit = (e) => {
    e.preventDefault();
    if (esEdicion) guardarCambios();
    else registrar();
  };

  const mostrarGuardar = !esEdicion || puedeEditarDetalle || puedeAnalizar || puedeReprogramar;

  // ---------------------------------------------------------------- helpers de UI
  const cls = (editable) => `field ${editable ? 'field-manual' : 'field-auto'}`;
  const badge = ({ editable, req = true, texto } = {}) => (
    <span className={`field-badge ${editable ? (req ? 'manual' : 'optional') : 'auto'}`}>
      {texto || (editable ? (req ? 'OBLIGATORIO' : 'OPCIONAL') : 'LECTURA')}
    </span>
  );

  const fotoInicialValor = fotoInicialNueva || form.foto_inicial;

  return (
    <div className="anomalia-form-page">
      {loading && <Loading />}

      {/* AVISO FLOTANTE */}
      {aviso.visible && (
        <div className="tw-modal-backdrop" onClick={cerrarAviso}>
          <div className={`tw-modal-card tw-modal-${aviso.tipo}`} onClick={(e) => e.stopPropagation()}>
            <div className="tw-modal-header">
              <div className={`tw-modal-icon-circle ${aviso.tipo}`}>
                {aviso.tipo === 'danger' && '✕'}
                {aviso.tipo === 'warning' && '⚠️'}
                {aviso.tipo === 'success' && '✓'}
              </div>
              <div className="tw-modal-text">
                <h3 className="tw-modal-title">{aviso.titulo}</h3>
                <p className="tw-modal-desc">{aviso.mensaje}</p>
                {aviso.extra && <div className="tw-modal-extra-box">{aviso.extra}</div>}
              </div>
            </div>
            <div className="tw-modal-footer">
              <button type="button" className={`tw-modal-btn ${aviso.tipo}`} onClick={cerrarAviso}>Entendido</button>
            </div>
          </div>
        </div>
      )}

      {/* VISOR DE IMAGEN */}
      {imagenAmpliada && (
        <div className="image-viewer" onClick={() => setImagenAmpliada('')}>
          <button type="button" className="image-viewer-close" aria-label="Cerrar">×</button>
          <img src={imagenAmpliada} alt="Vista ampliada" onClick={(e) => e.stopPropagation()} />
        </div>
      )}

      <section className="anomalia-card">
        <div className="card-head-modern">
          <div className="card-head-left">
            <h2>
              {esEdicion ? `Detalle de Anomalía ${form.id_anomalia ? `(${form.id_anomalia})` : ''}` : 'Nueva Tarjeta de Anomalía'}
              {esEdicion && <span className={`estado-chip ${normalizar(estadoGuardado).replace(/\s+/g, '-')}`}>{estadoGuardado}</span>}
            </h2>
            <p>Usuario activo: <strong>{currentUser?.nombre}</strong></p>
          </div>
          <div className="card-head-right">
            <div className="legend-item"><span className="legend-dot auto" /> <span>Automático / Lectura</span></div>
            <div className="legend-item"><span className="legend-dot manual" /> <span>Debe completar</span></div>
          </div>
        </div>

        {!isOnline && (
          <div className="offline-banner">
            Sin conexión. Puede registrar la anomalía y quedará pendiente de envío; el cierre solo se envía con internet.
          </div>
        )}

        <form onSubmit={onSubmit} noValidate>
          {/* ========================= 1. DATOS DEL REGISTRO (solo en detalle) ========================= */}
          {esEdicion && (
            <>
              <div className="section-title-row first">
                <div className="section-title">1. Datos del registro</div>
              </div>

              <div className="grid-4-cols">
                <div className="field field-auto">
                  <label>Fecha y hora (Lima) {badge({ texto: 'AUTO' })}</label>
                  <input type="text" value={fechaHoraTexto(form.fecha_registro)} readOnly />
                </div>
                <div className="field field-auto">
                  <label>Registrado por {badge({ texto: 'AUTO' })}</label>
                  <input type="text" value={form.usuario_registro} readOnly />
                </div>
                <div className="field field-auto">
                  <label>Área {badge({ texto: 'AUTO' })}</label>
                  <input type="text" value={form.area_registro || 'Sin área'} readOnly />
                </div>
                <div className="field field-auto">
                  <label>Jefe directo {badge({ texto: 'AUTO' })}</label>
                  <input type="text" value={form.jefe_directo || '-'} readOnly />
                </div>
              </div>
            </>
          )}

          {/* ========================= UBICACIÓN Y CLASIFICACIÓN ========================= */}
          <div className={`section-title-row ${esEdicion ? '' : 'first'}`}>
            <div className="section-title">{esEdicion ? '2. Ubicación y clasificación' : 'Ubicación y clasificación'}</div>
            {esEdicion && <span className="section-mode">{puedeEditarDetalle ? 'Modo edición' : 'Solo lectura'}</span>}
          </div>

          {/* Fila 1: Ubicación (manual) · Zona (auto) · Área de zona (auto) · Reason Code (manual) */}
          <div className="grid-4-cols">
            <div className={`${cls(puedeEditarDetalle)} autocomplete-wrap`}>
              <label>Ubicación {badge({ editable: puedeEditarDetalle })}</label>
              <input
                type="text"
                placeholder="Escriba y seleccione una ubicación..."
                value={busquedaUbicacion}
                onChange={(e) => escribirUbicacion(e.target.value)}
                onFocus={() => setMostrarUbicaciones(true)}
                onBlur={() => setTimeout(() => setMostrarUbicaciones(false), 180)}
                disabled={!puedeEditarDetalle}
                autoComplete="off"
              />
              {mostrarUbicaciones && puedeEditarDetalle && ubicacionesSugeridas.length > 0 && (
                <div className="suggestions">
                  {ubicacionesSugeridas.map((u) => (
                    <div key={u.id_ubicacion} className="suggestion-item" onMouseDown={() => elegirUbicacion(u)}>
                      <span>{u.ubicacion}</span>
                      <small>{u.zona_asignada}</small>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="field field-auto">
              <label>Zona {badge({ texto: 'AUTO' })}</label>
              <input type="text" value={form.zona_asignada} placeholder="-" readOnly />
            </div>
            <div className="field field-auto">
              <label>Área de zona {badge({ texto: 'AUTO' })}</label>
              <input type="text" value={areaZona} placeholder="-" readOnly />
            </div>
            <div className={cls(puedeEditarDetalle)}>
              <label>Reason Code {badge({ editable: puedeEditarDetalle })}</label>
              <select value={form.reason_code} onChange={(e) => elegirReason(e.target.value)} disabled={!puedeEditarDetalle}>
                <option value="">Seleccione un reason code...</option>
                {form.reason_code && !reasonSeleccionado && <option value={form.reason_code}>{form.reason_code}</option>}
                {catalogos.reasonCodes.map((r) => (
                  <option key={r.id_reason} value={r.reason_code}>{r.reason_code}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Fila 2: Descripción del reason (crece según el texto) */}
          <div className="field field-auto mt-12">
            <label>Descripción del reason {badge({ texto: 'AUTO' })}</label>
            <TextareaAuto value={form.descripcion_reason} placeholder="Se completa al elegir el reason code" />
          </div>

          {/* Fila 3: Tipo de tarjeta (auto) · Fuente (manual) */}
          <div className="grid-2-cols mt-12">
            <div className={cls(tipoManual)}>
              <label>Tipo de tarjeta {badge({ editable: tipoManual, texto: tipoManual ? 'ELEGIR' : 'AUTO' })}</label>
              {tipoManual ? (
                <select value={form.tipo_tarjeta} onChange={(e) => elegirTipo(e.target.value)}>
                  <option value="">Seleccione el tipo...</option>
                  {TIPOS_TARJETA.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              ) : (
                <input
                  type="text"
                  value={tipoActual}
                  placeholder="Se completa al elegir el reason code"
                  readOnly
                  className={tipoActual ? `tipo-input tipo-${normalizar(tipoActual).replace(/\s+/g, '-')}` : ''}
                />
              )}
            </div>
            <div className={cls(puedeEditarDetalle)}>
              <label>Fuente {badge({ editable: puedeEditarDetalle })}</label>
              <select value={form.fuente} onChange={(e) => set('fuente', e.target.value)} disabled={!puedeEditarDetalle}>
                <option value="">Seleccione una fuente...</option>
                {fuentesDisponibles.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </div>
          </div>

          {/* ========================= DETALLE Y EVIDENCIA ========================= */}
          <div className="section-title-row">
            <div className="section-title">Detalle y evidencia</div>
          </div>

          <div className="grid-2-cols">
            <div className={cls(puedeEditarDetalle)}>
              <label>Descripción de la anomalía {badge({ editable: puedeEditarDetalle })}</label>
              <textarea
                rows="4"
                maxLength={DESC_MAX}
                placeholder="Describa qué se observó..."
                value={form.descripcion}
                onChange={(e) => set('descripcion', e.target.value)}
                disabled={!puedeEditarDetalle}
              />
              <div className="counter">{form.descripcion.length}/{DESC_MAX}</div>
            </div>

            <CampoFoto
              titulo="Foto inicial"
              badge={esEdicion ? 'LECTURA' : 'OBLIGATORIO'}
              valor={fotoInicialValor}
              editable={!esEdicion}
              onCambiar={(f) => cargarFoto(f, 'inicial')}
              onQuitar={() => setFotoInicialNueva('')}
              onVer={setImagenAmpliada}
            />
          </div>

          {/* Asignación automática (solo visible) */}
          <div className="asignacion-auto">
            <span className="asignacion-titulo">Asignación automática</span>
            <div className="asignacion-item">
              <small>Responsable de zona</small>
              <strong>{form.usuario_asignado || '-'}</strong>
            </div>
            <div className="asignacion-item">
              <small>Área del responsable</small>
              <strong>{areaResponsableZona || '-'}</strong>
            </div>
          </div>

          {/* ========================= 3. ANÁLISIS Y PLANIFICACIÓN ========================= */}
          {esEdicion && (
            <>
              <div className="section-title-row">
                <div className="section-title">3. Análisis y asignación</div>
                <span className="section-mode">
                  {puedeAnalizar ? (cancelando ? 'Cancelando: solo comentario' : 'Modo edición') : finalizada ? `Anomalía ${estadoGuardado.toLowerCase()} (solo lectura)` : 'Solo lectura'}
                </span>
              </div>

              <div className="grid-4-cols">
                <div className={cls(puedeAnalizar && !cancelando)}>
                  <label>Área responsable {badge({editable: puedeAnalizar && !cancelando, req: false})}</label>
                  <select value={form.area_responsable_id || ''} onChange={(e) => elegirAreaResponsable(e.target.value)} disabled={!puedeAnalizar || cancelando}>
                    <option value="">Todas las áreas</option>
                    {catalogos.areas.map((a) => <option key={a.id} value={a.id}>{a.nombre}</option>)}
                  </select>
                </div>

                <div className={cls(puedeAnalizar && !cancelando)}>
                  <label>Responsable de cierre {badge({editable: puedeAnalizar && !cancelando})}</label>
                  <select value={form.responsable_cierre_id || ''} onChange={(e) => elegirResponsable(e.target.value)} disabled={!puedeAnalizar || cancelando}>
                    <option value="">Seleccione responsable...</option>
                    {form.responsable_cierre_id && !empleadosDelArea.some((e) => String(e.id) === String(form.responsable_cierre_id)) && (
                      <option value={form.responsable_cierre_id}>{form.responsable_cierre}</option>
                    )}
                    {empleadosDelArea.map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}
                  </select>
                </div>

                <div className={cls(puedeAnalizar && !cancelando)}>
                  <label>Empresa responsable {badge({editable: puedeAnalizar && !cancelando})}</label>
                  <select value={form.empresa_responsable || ''} onChange={(e) => set('empresa_responsable', e.target.value)} disabled={!puedeAnalizar || cancelando}>
                    <option value="">Seleccione...</option>
                    {EMPRESAS_RESPONSABLES.map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                </div>

                <div className={cls(puedeAnalizar && !cancelando && esTarjetaSeguridad)}>
                  <label>
                    Nivel de riesgo{' '}
                    {badge({editable: puedeAnalizar && !cancelando && esTarjetaSeguridad, texto: esTarjetaSeguridad ? undefined : 'SOLO SEGURIDAD'})}
                  </label>
                  <select
                    value={form.nivel_riesgo || ''}
                    onChange={(e) => set('nivel_riesgo', e.target.value)}
                    disabled={!puedeAnalizar || cancelando || !esTarjetaSeguridad}
                    className={`riesgo-${normalizar(form.nivel_riesgo)}`}
                  >
                    <option value="">{esTarjetaSeguridad ? 'Seleccione...' : 'No aplica'}</option>
                    {NIVELES_RIESGO.map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                </div>
              </div>

              {esTarjetaSeguridad && !seguridadCancelada && (
                <div className="seguridad-box">
                  <div>
                    <span className="seguridad-label">Estado de seguridad</span>
                    <span className={`badge-seg ${normalizar(form.estado_seguridad) === 'validado' ? 'validado' : form.estado_seguridad ? 'por-validar' : 'vacio'}`}>
                      {form.estado_seguridad || 'SIN NIVEL DE RIESGO'}
                    </span>
                    {original?.validado_por && normalizar(form.estado_seguridad) === 'validado' && (
                      <small className="seguridad-detalle">por {original.validado_por} · {fechaHoraTexto(original.fecha_validacion)}</small>
                    )}
                  </div>
                  {puedeValidar && (
                    <button
                      type="button"
                      className="validate-btn"
                      onClick={validarSeguridad}
                      disabled={normalizar(form.estado_seguridad) === 'validado'}
                    >
                      <FaCheckDouble /> {normalizar(form.estado_seguridad) === 'validado' ? 'Validado' : 'Validar'}
                    </button>
                  )}
                </div>
              )}

              {/* -------- Planificación (1ª, 2ª, 3ª fecha) -------- */}
              <div className="section-subtitle">Planificación</div>
              <div className="plan-timeline">
                <div className={`plan-step ${primeraGuardada ? 'done' : ''} ${primeraGuardada && primeraGuardada < hoy ? 'late' : ''}`}>
                  <div className="plan-step-head">
                    <span className="plan-step-num">1</span>
                    <span className="plan-step-title">Fecha planificada</span>
                    {!habilitaPrimera && primeraGuardada && <FaLock className="plan-lock" />}
                  </div>
                  <div className={cls(habilitaPrimera)}>
                    <label>Fecha {badge({editable: habilitaPrimera, texto: habilitaPrimera && limitarFechas ? `${DIAS_MAX_FECHA_PLAN} DÍAS O +${MESES_FUTURO} MESES` : undefined})}</label>
                    <FechaPlanPicker
                      hoy={hoy}
                      value={form.fecha_planificada}
                      onChange={(v) => set('fecha_planificada', v)}
                      permitido={permitidoCalendario}
                      saltos={saltosCalendario}
                      disabled={!habilitaPrimera}
                    />
                    {habilitaPrimera && ayudaFecha(form.fecha_planificada, primeraGuardada)}
                  </div>
                </div>

                <div className={`plan-step ${segundaGuardada ? 'done' : ''} ${segundaGuardada && segundaGuardada < hoy ? 'late' : ''} ${!habilitaSegunda && !segundaGuardada ? 'off' : ''}`}>
                  <div className="plan-step-head">
                    <span className="plan-step-num">2</span>
                    <span className="plan-step-title">Segunda fecha</span>
                    <small>Se habilita si la 1ª venció</small>
                  </div>
                  <div className={cls(habilitaSegunda)}>
                    <label>Fecha {badge({editable: habilitaSegunda, texto: habilitaSegunda ? 'REPROGRAMAR' : undefined})}</label>
                    <FechaPlanPicker
                      hoy={hoy}
                      value={form.segunda_fecha_planificada}
                      onChange={(v) => set('segunda_fecha_planificada', v)}
                      permitido={permitidoCalendario}
                      saltos={saltosCalendario}
                      disabled={!habilitaSegunda}
                    />
                    {habilitaSegunda && ayudaFecha(form.segunda_fecha_planificada, segundaGuardada)}
                  </div>
                  <div className={cls(habilitaSegunda && form.segunda_fecha_planificada)}>
                    <label>Comentario {badge({editable: habilitaSegunda && !!form.segunda_fecha_planificada})}</label>
                    <textarea
                      rows="2"
                      maxLength={COMENTARIO_MAX}
                      placeholder="¿Por qué se reprograma?"
                      value={form.comentario_segunda_fecha_planificada}
                      onChange={(e) => set('comentario_segunda_fecha_planificada', e.target.value)}
                      disabled={!habilitaSegunda || !form.segunda_fecha_planificada}
                    />
                  </div>
                </div>

                <div className={`plan-step escalation ${terceraGuardada ? 'done' : ''} ${terceraGuardada && terceraGuardada < hoy ? 'late' : ''} ${!habilitaTercera && !terceraGuardada ? 'off' : ''}`}>
                  <div className="plan-step-head">
                    <span className="plan-step-num">3</span>
                    <span className="plan-step-title">Elevación</span>
                    <small>Se habilita si la 2ª venció · avisa a gerencia</small>
                  </div>
                  <div className={cls(habilitaTercera)}>
                    <label>Fecha {badge({editable: habilitaTercera, texto: habilitaTercera ? 'ELEVAR' : undefined})}</label>
                    <FechaPlanPicker
                      hoy={hoy}
                      value={form.tercera_fecha_planificada_elevacion}
                      onChange={(v) => set('tercera_fecha_planificada_elevacion', v)}
                      permitido={permitidoCalendario}
                      saltos={saltosCalendario}
                      disabled={!habilitaTercera}
                    />
                    {habilitaTercera && ayudaFecha(form.tercera_fecha_planificada_elevacion, terceraGuardada)}
                  </div>
                  <div className={cls(habilitaTercera && form.tercera_fecha_planificada_elevacion)}>
                    <label>Comentario {badge({editable: habilitaTercera && !!form.tercera_fecha_planificada_elevacion})}</label>
                    <textarea
                      rows="2"
                      maxLength={COMENTARIO_MAX}
                      placeholder="Motivo de la elevación..."
                      value={form.comentario_tercera_fecha_planificada_elevacion}
                      onChange={(e) => set('comentario_tercera_fecha_planificada_elevacion', e.target.value)}
                      disabled={!habilitaTercera || !form.tercera_fecha_planificada_elevacion}
                    />
                  </div>
                  {original?.correo_elevacion_enviado && <div className="plan-note">✓ Correo de elevación enviado a gerencia</div>}
                </div>
              </div>

              {/* -------- Cancelación -------- */}
              <div className="grid-cancel mt-12">
                <div className={cls(puedeAnalizar && !finalizada)}>
                  <label>Fecha de cancelación {badge({editable: puedeAnalizar && !finalizada, req: false, texto: puedeAnalizar && !finalizada ? 'CANCELAR' : undefined})}</label>
                  <input
                    type="date"
                    value={form.fecha_cancelacion}
                    onChange={(e) => cambiarCancelacion(e.target.value)}
                    disabled={!puedeAnalizar || (finalizada && !esSuper)}
                  />
                </div>
                <div className={cls(puedeAnalizar && cancelando)}>
                  <label>Comentario de cancelación {badge({editable: puedeAnalizar && cancelando, texto: cancelando ? undefined : 'BLOQUEADO'})}</label>
                  <input
                    type="text"
                    maxLength={COMENTARIO_MAX}
                    placeholder={cancelando ? 'Escriba el motivo de la cancelación...' : 'Seleccione primero una fecha de cancelación'}
                    value={form.comentario_cancelacion}
                    onChange={(e) => set('comentario_cancelacion', e.target.value)}
                    disabled={!puedeAnalizar || !cancelando}
                  />
                </div>
              </div>

              <div className="grid-3-cols mt-12">
                <div className="field field-auto">
                  <label>Estado calculado {badge({texto: "AUTO"})}</label>
                  <input type="text" value={estadoCalculado} readOnly />
                </div>
                <div className="field field-auto">
                  <label>Última actualización {badge({texto: "AUTO"})}</label>
                  <input type="text" value={fechaHoraTexto(form.fechahora_actualiza) || '-'} readOnly />
                </div>
                <div className="field field-auto">
                  <label>Actualizado por {badge({texto: "AUTO"})}</label>
                  <input type="text" value={form.usuario_actualiza || '-'} readOnly />
                </div>
              </div>

              {/* ========================= 4. CIERRE ========================= */}
              <div ref={cierreRef} className="section-title-row">
                <div className="section-title">4. Cierre de la anomalía</div>
                <span className="section-mode">Cierra: responsable de cierre o dueño de la zona</span>
              </div>

              {estadoGuardado === 'CERRADO' ? (
                <div className="grid-3-cols">
                  <div className="field field-auto">
                    <label>Fecha de cierre {badge({texto: "AUTO"})}</label>
                    <input type="text" value={fechaHoraTexto(form.fecha_cierre)} readOnly />
                  </div>
                  <div className="field field-auto">
                    <label>Cerrado por {badge({texto: "AUTO"})}</label>
                    <input type="text" value={form.cerrado_por || '-'} readOnly />
                  </div>
                  <CampoFoto titulo="Foto de cierre" badge="LECTURA" valor={form.foto_cierre} editable={false} onVer={setImagenAmpliada} />
                </div>
              ) : puedeCerrar ? (
                <div className={`cierre-box ${modoCierre ? 'highlight' : ''}`}>
                  <CampoFoto
                    titulo="Foto de cierre"
                    badge="OBLIGATORIO"
                    valor={fotoCierre}
                    editable
                    onCambiar={(f) => cargarFoto(f, 'cierre')}
                    onQuitar={() => setFotoCierre('')}
                    onVer={setImagenAmpliada}
                  />
                  <div className="cierre-actions">
                    <p>Al cerrar, la anomalía pasa a <strong>CERRADO</strong> y se registra la fecha y la foto de evidencia.</p>
                    <button type="button" className="close-btn" onClick={cerrar} disabled={!isOnline || !fotoCierre}>
                      Cerrar anomalía
                    </button>
                  </div>
                </div>
              ) : (
                <div className="cierre-info">
                  {estadoGuardado === 'CANCELADO'
                    ? 'La anomalía fue cancelada.'
                    : estadoGuardado === 'EN PROCESO' || estadoGuardado === 'ATRASADO'
                      ? `Solo puede cerrarla ${form.responsable_cierre || 'el responsable de cierre'} (responsable), ${form.usuario_asignado || 'el dueño de la zona'} o ${form.usuario_registro || 'quien la registró'}.`
                      : 'El cierre se habilita cuando la anomalía tiene fecha planificada (EN PROCESO o ATRASADO).'}
                </div>
              )}
            </>
          )}

          <div className="submit-row">
            <button type="button" className="secondary-btn" onClick={() => navigate('/anomalias/tracking')}>
              Volver al Tracking
            </button>
            {mostrarGuardar && (
              <button type="submit" className="primary-btn" disabled={loading}>
                {esEdicion ? 'Guardar cambios' : 'Registrar anomalía'}
              </button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}

// Envoltorio: los estilos de este módulo solo aplican dentro de este div
export default function RegistroAnomalia(props) {
  return (
    <div className="hco-scope hco-registro-anomalia">
      <RegistroAnomaliaContenido {...props} />
    </div>
  );
}
