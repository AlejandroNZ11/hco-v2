import { useState, useEffect, useMemo, useRef } from 'react';
import {
  FaEdit,
  FaEye,
  FaPlus,
  FaSearch,
  FaUndo,
  FaChevronLeft,
  FaChevronRight,
  FaPowerOff,
  FaCheck,
  FaTimes,
  FaSave,
  FaFileAlt,
  FaHistory,
  FaCodeBranch,
  FaFileImport,
  FaExternalLinkAlt,
} from 'react-icons/fa';
import * as XLSX from 'xlsx-js-style';
import Loading from '../../layouts/Loading';
import './versiones_it.css';

import { obtenerAreasCatalogo } from '../../services/lupService';
import {
  obtenerVersionesIt,
  crearVersionIt,
  actualizarVersionIt,
  cambiarEstadoIt,
  obtenerHistorialIt,
  publicarNuevaVersion,
  registrarRevisionSinCambio,
  importarVersionesIt,
} from '../../services/versionesItService';

const ITEMS_POR_PAGINA = 50;
const DIAS_VIGENCIA_REVISION = 365;
const DIAS_POR_VENCER = 30;
// Áreas que pueden registrar / editar IT (además de SUPERADMIN)
const AREAS_GESTION = ['BPE', 'QHSE', 'CALIDAD'];

const FILTROS_INICIALES = {
  buscar: '',
  area: 'Todos',
  proceso: 'Todos',
  estado: 'Todos',
  situacion: 'Todos',
};

function getStoredAuthUser() {
  const raw = localStorage.getItem('authUser') || sessionStorage.getItem('authUser');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function obtenerFechaHoyLima() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

const isoAUtc = (iso) => {
  const [a, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  if (!a || !m || !d) return null;
  return Date.UTC(a, m - 1, d);
};

/** Aging = (fecha_ultima_revision + 365) - HOY()  (en días; negativo = revisión vencida) */
function calcularAging(fechaRevision, hoyIso) {
  if (!fechaRevision) return null;
  const rev = isoAUtc(fechaRevision);
  const hoy = isoAUtc(hoyIso);
  if (rev === null || hoy === null) return null;
  return Math.round((rev - hoy) / 86400000) + DIAS_VIGENCIA_REVISION;
}

function formatearSoloFecha(fechaStr) {
  if (!fechaStr) return '-';
  const [anio, mes, dia] = String(fechaStr).slice(0, 10).split('-');
  if (!anio || !mes || !dia) return fechaStr;
  return `${dia}/${mes}/${anio}`;
}

function formatearFechaHoraLima(fechaIso) {
  if (!fechaIso) return '-';
  try {
    return new Date(fechaIso)
      .toLocaleString('es-PE', {
        timeZone: 'America/Lima',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false,
      })
      .replace(',', '');
  } catch {
    return String(fechaIso);
  }
}

// ---------- Escala de color de 3 colores (igual que el formato condicional de Excel) ----------
const COLOR_MIN = [248, 105, 107]; // rojo   #F8696B
const COLOR_MED = [255, 235, 132]; // amarillo #FFEB84
const COLOR_MAX = [99, 190, 123];  // verde  #63BE7B

const mezclar = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const aHex = (rgb) => rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();

function percentil(ordenados, p) {
  if (!ordenados.length) return 0;
  const pos = (ordenados.length - 1) * p;
  const base = Math.floor(pos);
  const resto = pos - base;
  const sig = ordenados[base + 1];
  return sig !== undefined ? ordenados[base] + resto * (sig - ordenados[base]) : ordenados[base];
}

function crearEscalaAging(valores) {
  const ordenados = valores.filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
  if (!ordenados.length) return () => null;
  const min = ordenados[0];
  const max = ordenados[ordenados.length - 1];
  const med = percentil(ordenados, 0.5);
  return (valor) => {
    if (valor === null || valor === undefined) return null;
    let rgb;
    if (max === min) rgb = COLOR_MED;
    else if (valor <= med) rgb = mezclar(COLOR_MIN, COLOR_MED, med === min ? 1 : (valor - min) / (med - min));
    else rgb = mezclar(COLOR_MED, COLOR_MAX, max === med ? 1 : (valor - med) / (max - med));
    return aHex(rgb);
  };
}

const formatearAging = (v) => (v === null || v === undefined ? '-' : v.toFixed(2));

const situacionAging = (aging) => {
  if (aging === null) return 'SIN REVISION';
  if (aging < 0) return 'VENCIDA';
  if (aging <= DIAS_POR_VENCER) return 'POR VENCER';
  return 'AL DIA';
};

// ---------- Importación desde Excel ----------
const normalizar = (t) =>
  String(t || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

// encabezado normalizado → campo de la tabla
const MAPA_ENCABEZADOS = [
  [/^codigo$/, 'codigo'],
  [/^titulo$/, 'titulo'],
  [/^version.?vigente$/, 'version_vigente'],
  [/^fecha.?anterior/, 'fecha_anterior_version'],
  [/^fecha.?(de la )?(version actual|ultima.?version)$/, 'fecha_ultima_version'],
  [/^fecha.?ultima.?(de )?revision$/, 'fecha_ultima_revision'],
  [/^proceso$/, 'proceso'],
  [/^area(_id)?$/, 'area'],
  [/^driver$/, 'driver'],
  [/^tiempo.?(de )?ciclo$/, 'tiempo_ciclo'],
  [/^productividad$/, 'productividad'],
  [/^metodo$/, 'metodo'],
  [/^estado$/, 'estado'],
  [/^responsable$/, 'responsable'],
  [/^enlace.?documento$/, 'enlace_documento'],
  [/^observaciones$/, 'observaciones'],
];

const campoDeEncabezado = (enc) => {
  const n = normalizar(enc).replace(/_/g, ' ');
  const hit = MAPA_ENCABEZADOS.find(([re]) => re.test(n) || re.test(n.replace(/ /g, '_')));
  return hit ? hit[1] : null;
};

const fechaExcelAIso = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date && !isNaN(v)) {
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  }
  if (typeof v === 'number') {
    const d = XLSX.SSF.parse_date_code(v);
    return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : null;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(s);
  return isNaN(d) ? null : fechaExcelAIso(d);
};

const textoONull = (v) => {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\r/g, '').trim();
  return s === '' ? null : s;
};

const normalizarEstado = (v) => (normalizar(v).startsWith('inac') ? 'Inactivo' : 'Activo');

const versionANumero = (v) => {
  const n = parseFloat(String(v || '').replace(',', '.'));
  return isNaN(n) ? null : n;
};

function TrackingVersionesItContenido() {
  const [currentUser] = useState(() => getStoredAuthUser());
  const [its, setIts] = useState([]);
  const [areas, setAreas] = useState([]);
  const [loading, setLoading] = useState(true);
  const hoyIso = obtenerFechaHoyLima();

  const nombreUsuarioSesion =
    currentUser?.nombre || currentUser?.username || currentUser?.usuario || currentUser?.email || 'SISTEMA';

  const rolUsuario = String(currentUser?.rol || currentUser?.role || currentUser?.roles?.nombre || '')
    .toLowerCase()
    .trim();
  const esSuperAdmin = rolUsuario.replace(/[\s_-]+/g, '') === 'superadmin';

  const tableContainerRef = useRef(null);
  const inputImportRef = useRef(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragData = useRef({ startX: 0, scrollLeft: 0 });

  const [filtrosForm, setFiltrosForm] = useState(FILTROS_INICIALES);
  const [filtrosActivos, setFiltrosActivos] = useState(FILTROS_INICIALES);
  const [paginaActual, setPaginaActual] = useState(1);

  // Modal registrar / editar
  const [modalOpen, setModalOpen] = useState(false);
  const [modoEdicion, setModoEdicion] = useState(false);
  const [registroSeleccionado, setRegistroSeleccionado] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [errorModal, setErrorModal] = useState('');

  // Modal nueva versión / revisión
  const [modalVersion, setModalVersion] = useState(null); // IT seleccionada
  const [formVersion, setFormVersion] = useState({});
  const [errorVersion, setErrorVersion] = useState('');

  // Modal historial
  const [modalHistorial, setModalHistorial] = useState(null);
  const [historial, setHistorial] = useState([]);
  const [cargandoHistorial, setCargandoHistorial] = useState(false);

  // Resultado de importación
  const [resumenImport, setResumenImport] = useState('');

  const estadoInicialFormulario = {
    codigo: '',
    titulo: '',
    version_vigente: '1',
    fecha_anterior_version: '',
    fecha_ultima_version: hoyIso,
    fecha_ultima_revision: hoyIso,
    proceso: '',
    area_id: '',
    driver: '',
    tiempo_ciclo: '',
    productividad: '',
    metodo: 'Toma de tiempos',
    estado: 'Activo',
    responsable: '',
    enlace_documento: '',
    observaciones: '',
  };
  const [formData, setFormData] = useState(estadoInicialFormulario);

  const cargarDatos = async () => {
    setLoading(true);
    try {
      const [dataIts, dataAreas] = await Promise.all([obtenerVersionesIt(), obtenerAreasCatalogo()]);
      setIts(dataIts || []);
      setAreas(dataAreas || []);
    } catch (error) {
      console.error('Error al cargar módulo Versiones IT:', error);
      alert('No se pudo cargar la lista de IT. ¿Ya se ejecutó supabase/sql/versiones_it.sql?');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial
    cargarDatos();
  }, []);

  const mapaAreasPorId = useMemo(() => {
    const mapa = {};
    areas.forEach((ar) => { mapa[String(ar.id)] = ar.nombre; });
    return mapa;
  }, [areas]);

  // Área del usuario logueado
  const areaUsuario = useMemo(() => {
    if (!currentUser) return '';
    const directo =
      currentUser?.area_nombre ||
      currentUser?.area?.nombre ||
      currentUser?.areas?.nombre ||
      (typeof currentUser?.area === 'string' ? currentUser.area : '');
    if (directo) return String(directo).toUpperCase().trim();
    const areaId = currentUser?.area_id;
    return areaId !== undefined && areaId !== null
      ? String(mapaAreasPorId[String(areaId)] || '').toUpperCase().trim()
      : '';
  }, [currentUser, mapaAreasPorId]);

  const puedeGestionar = esSuperAdmin || AREAS_GESTION.includes(areaUsuario);

  // IT con campos calculados: área, aging y situación
  const itsCalculadas = useMemo(
    () =>
      its.map((it) => {
        const aging = calcularAging(it.fecha_ultima_revision, hoyIso);
        return {
          ...it,
          area_nombre: it.area_id !== null && it.area_id !== undefined ? mapaAreasPorId[String(it.area_id)] || '' : '',
          aging,
          situacion: situacionAging(aging),
          activa: String(it.estado || 'Activo').toLowerCase() !== 'inactivo',
        };
      }),
    [its, mapaAreasPorId, hoyIso]
  );

  // La escala de color se calcula sobre todas las IT (como el formato condicional de la columna en Excel)
  const colorAging = useMemo(() => crearEscalaAging(itsCalculadas.map((i) => i.aging)), [itsCalculadas]);

  const procesosUnicos = useMemo(
    () => [...new Set(its.map((i) => (i.proceso || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [its]
  );

  const kpis = useMemo(() => {
    const activas = itsCalculadas.filter((i) => i.activa);
    return {
      total: itsCalculadas.length,
      activas: activas.length,
      inactivas: itsCalculadas.length - activas.length,
      vencidas: activas.filter((i) => i.situacion === 'VENCIDA').length,
      porVencer: activas.filter((i) => i.situacion === 'POR VENCER').length,
    };
  }, [itsCalculadas]);

  // Filtrado + orden por aging ascendente (las más urgentes arriba, igual que el Excel)
  const registrosFiltrados = useMemo(() => {
    const q = filtrosActivos.buscar.toLowerCase().trim();
    return itsCalculadas
      .filter((reg) => {
        if (filtrosActivos.area !== 'Todos') {
          if (filtrosActivos.area === 'SIN_AREA' ? reg.area_id !== null && reg.area_id !== undefined : String(reg.area_id) !== filtrosActivos.area) return false;
        }
        if (filtrosActivos.proceso !== 'Todos' && (reg.proceso || '').trim() !== filtrosActivos.proceso) return false;
        if (filtrosActivos.estado !== 'Todos' && (reg.activa ? 'Activo' : 'Inactivo') !== filtrosActivos.estado) return false;
        if (filtrosActivos.situacion !== 'Todos' && reg.situacion !== filtrosActivos.situacion) return false;
        if (q) {
          const texto = [reg.codigo, reg.titulo, reg.proceso, reg.area_nombre, reg.driver, reg.responsable, reg.metodo]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!texto.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.aging === null && b.aging === null) return String(a.codigo).localeCompare(String(b.codigo));
        if (a.aging === null) return 1;
        if (b.aging === null) return -1;
        return a.aging - b.aging || String(a.codigo).localeCompare(String(b.codigo));
      });
  }, [itsCalculadas, filtrosActivos]);

  const totalPaginas = Math.max(1, Math.ceil(registrosFiltrados.length / ITEMS_POR_PAGINA));
  const indiceInicio = (paginaActual - 1) * ITEMS_POR_PAGINA;
  const registrosPaginados = registrosFiltrados.slice(indiceInicio, indiceInicio + ITEMS_POR_PAGINA);

  // ---------- Arrastre horizontal de la tabla ----------
  const handleMouseDown = (e) => {
    if (e.target.closest('button') || e.target.closest('a')) return;
    const container = tableContainerRef.current;
    if (!container) return;
    setIsDragging(true);
    dragData.current.startX = e.pageX - container.offsetLeft;
    dragData.current.scrollLeft = container.scrollLeft;
  };
  const handleMouseUpOrLeave = () => setIsDragging(false);
  const handleMouseMove = (e) => {
    if (!isDragging) return;
    e.preventDefault();
    const container = tableContainerRef.current;
    if (!container) return;
    const x = e.pageX - container.offsetLeft;
    container.scrollLeft = dragData.current.scrollLeft - (x - dragData.current.startX) * 1.4;
  };

  // ---------- Filtros ----------
  const handleAplicarFiltros = () => {
    setFiltrosActivos({ ...filtrosForm });
    setPaginaActual(1);
  };
  const handleLimpiarFiltros = () => {
    setFiltrosForm(FILTROS_INICIALES);
    setFiltrosActivos(FILTROS_INICIALES);
    setPaginaActual(1);
  };
  const filtrarPorSituacion = (situacion) => {
    const nuevos = { ...FILTROS_INICIALES, estado: 'Activo', situacion };
    setFiltrosForm(nuevos);
    setFiltrosActivos(nuevos);
    setPaginaActual(1);
  };

  // ---------- Registrar / editar ----------
  const handleAbrirModalCrear = () => {
    if (!puedeGestionar) return alert(`Solo ${AREAS_GESTION.join(', ')} o SUPERADMIN pueden registrar IT.`);
    setModoEdicion(false);
    setRegistroSeleccionado(null);
    setErrorModal('');
    setFormData({ ...estadoInicialFormulario });
    setModalOpen(true);
  };

  const handleAbrirModalEditar = (reg) => {
    setModoEdicion(true);
    setRegistroSeleccionado(reg);
    setErrorModal('');
    setFormData({
      codigo: reg.codigo || '',
      titulo: reg.titulo || '',
      version_vigente: reg.version_vigente || '',
      fecha_anterior_version: reg.fecha_anterior_version ? String(reg.fecha_anterior_version).slice(0, 10) : '',
      fecha_ultima_version: reg.fecha_ultima_version ? String(reg.fecha_ultima_version).slice(0, 10) : '',
      fecha_ultima_revision: reg.fecha_ultima_revision ? String(reg.fecha_ultima_revision).slice(0, 10) : '',
      proceso: reg.proceso || '',
      area_id: reg.area_id ?? '',
      driver: reg.driver || '',
      tiempo_ciclo: reg.tiempo_ciclo || '',
      productividad: reg.productividad || '',
      metodo: reg.metodo || '',
      estado: reg.activa ? 'Activo' : 'Inactivo',
      responsable: reg.responsable || '',
      enlace_documento: reg.enlace_documento || '',
      observaciones: reg.observaciones || '',
    });
    setModalOpen(true);
  };

  const handleCerrarModal = () => {
    if (guardando) return;
    setModalOpen(false);
    setRegistroSeleccionado(null);
    setErrorModal('');
  };

  const soloLectura = modoEdicion && !puedeGestionar;

  const handleGuardar = async (e) => {
    e.preventDefault();
    setErrorModal('');
    if (soloLectura) return setErrorModal('No tiene permisos para editar IT.');

    const codigo = String(formData.codigo || '').trim().toUpperCase();
    const titulo = String(formData.titulo || '').trim();
    if (!codigo) return setErrorModal('El código de la IT es obligatorio.');
    if (!titulo) return setErrorModal('El título de la IT es obligatorio.');
    if (!String(formData.version_vigente || '').trim()) return setErrorModal('La versión vigente es obligatoria.');
    if (!formData.fecha_ultima_version) return setErrorModal('La fecha de la versión actual es obligatoria.');
    if (!formData.fecha_ultima_revision) return setErrorModal('La fecha de última revisión es obligatoria.');

    const duplicado = its.find(
      (i) => String(i.codigo).toUpperCase().trim() === codigo && i.id !== registroSeleccionado?.id
    );
    if (duplicado) return setErrorModal(`Ya existe una IT con el código ${codigo}.`);

    const payload = {
      codigo,
      titulo,
      version_vigente: String(formData.version_vigente).trim(),
      fecha_anterior_version: formData.fecha_anterior_version || null,
      fecha_ultima_version: formData.fecha_ultima_version,
      fecha_ultima_revision: formData.fecha_ultima_revision,
      proceso: textoONull(formData.proceso),
      area_id: formData.area_id !== '' ? Number(formData.area_id) : null,
      driver: textoONull(formData.driver),
      tiempo_ciclo: textoONull(formData.tiempo_ciclo),
      productividad: textoONull(formData.productividad),
      metodo: textoONull(formData.metodo),
      estado: formData.estado,
      responsable: textoONull(formData.responsable),
      enlace_documento: textoONull(formData.enlace_documento),
      observaciones: textoONull(formData.observaciones),
    };

    setGuardando(true);
    try {
      const ahora = new Date().toISOString();
      if (modoEdicion && registroSeleccionado) {
        await actualizarVersionIt(registroSeleccionado.id, {
          ...payload,
          usuario_actualiza: nombreUsuarioSesion,
          fecha_actualiza: ahora,
        });
      } else {
        await crearVersionIt({ ...payload, usuario_registra: nombreUsuarioSesion, fecha_registro: ahora });
      }
      await cargarDatos();
      setModalOpen(false);
    } catch (error) {
      console.error('Error al guardar IT:', error);
      setErrorModal(error?.message || 'Ocurrió un error al guardar la IT.');
    } finally {
      setGuardando(false);
    }
  };

  // ---------- Activar / inactivar ----------
  const handleToggleEstado = async (reg) => {
    if (!puedeGestionar) return alert('No tiene permisos para activar o inactivar IT.');
    const nuevoEstado = reg.activa ? 'Inactivo' : 'Activo';
    if (!window.confirm(`¿Está seguro que desea ${reg.activa ? 'inactivar' : 'activar'} la IT "${reg.codigo}"?`)) return;
    try {
      setLoading(true);
      await cambiarEstadoIt(reg.id, {
        estado: nuevoEstado,
        usuario_actualiza: nombreUsuarioSesion,
        fecha_actualiza: new Date().toISOString(),
      });
      await cargarDatos();
    } catch (error) {
      console.error('Error al cambiar estado de la IT:', error);
      alert('No se pudo actualizar el estado de la IT.');
    } finally {
      setLoading(false);
    }
  };

  // ---------- Nueva versión / revisión ----------
  const handleAbrirNuevaVersion = (reg) => {
    if (!puedeGestionar) return alert('No tiene permisos para publicar versiones.');
    const num = versionANumero(reg.version_vigente);
    setErrorVersion('');
    setFormVersion({
      tipo: 'VERSION',
      version: num !== null ? String(Math.floor(num) + 1) : '',
      fecha_version: hoyIso,
      fecha_revision: hoyIso,
      motivo_cambio: '',
      enlace_documento: '',
    });
    setModalVersion(reg);
  };

  const handleGuardarVersion = async (e) => {
    e.preventDefault();
    setErrorVersion('');
    const it = modalVersion;
    try {
      if (formVersion.tipo === 'VERSION') {
        const version = String(formVersion.version || '').trim();
        if (!version) return setErrorVersion('Ingrese el número de la nueva versión.');
        if (!formVersion.fecha_version) return setErrorVersion('Ingrese la fecha de publicación.');
        const actual = versionANumero(it.version_vigente);
        const nueva = versionANumero(version);
        if (actual !== null && nueva !== null && nueva <= actual) {
          return setErrorVersion(`La nueva versión debe ser mayor a la vigente (${it.version_vigente}).`);
        }
        if (!String(formVersion.motivo_cambio || '').trim()) return setErrorVersion('Describa el motivo del cambio.');
        setGuardando(true);
        await publicarNuevaVersion(it, { ...formVersion, version }, nombreUsuarioSesion);
      } else {
        if (!formVersion.fecha_revision) return setErrorVersion('Ingrese la fecha de la revisión.');
        setGuardando(true);
        await registrarRevisionSinCambio(it, formVersion.fecha_revision, textoONull(formVersion.motivo_cambio), nombreUsuarioSesion);
      }
      await cargarDatos();
      setModalVersion(null);
    } catch (error) {
      console.error('Error al registrar versión:', error);
      setErrorVersion(error?.message || 'No se pudo registrar la versión.');
    } finally {
      setGuardando(false);
    }
  };

  // ---------- Historial ----------
  const handleAbrirHistorial = async (reg) => {
    setModalHistorial(reg);
    setHistorial([]);
    setCargandoHistorial(true);
    try {
      setHistorial(await obtenerHistorialIt(reg.id));
    } catch (error) {
      console.error('Error al cargar historial:', error);
    } finally {
      setCargandoHistorial(false);
    }
  };

  // ---------- Importar Excel ----------
  const handleImportarExcel = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!puedeGestionar) return alert('No tiene permisos para importar.');

    try {
      setLoading(true);
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const filasCrudas = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null });
      const idxEnc = filasCrudas.findIndex((r) => (r || []).some((c) => campoDeEncabezado(c) === 'codigo'));
      if (idxEnc < 0) throw new Error('No se encontró la columna "Código" en la primera hoja.');

      const columnas = filasCrudas[idxEnc].map(campoDeEncabezado);
      const areaPorNombre = new Map(areas.map((a) => [normalizar(a.nombre), a.id]));
      const sinArea = new Set();
      const filas = [];
      const vistos = new Set();

      for (const r of filasCrudas.slice(idxEnc + 1)) {
        const fila = {};
        columnas.forEach((campo, i) => { if (campo) fila[campo] = r?.[i] ?? null; });
        const codigo = textoONull(fila.codigo)?.toUpperCase();
        if (!codigo || vistos.has(codigo)) continue;
        vistos.add(codigo);

        let areaId = null;
        if (fila.area !== null && fila.area !== undefined && String(fila.area).trim() !== '') {
          const n = Number(fila.area);
          if (Number.isInteger(n) && mapaAreasPorId[String(n)] !== undefined) areaId = n;
          else {
            areaId = areaPorNombre.get(normalizar(fila.area)) ?? null;
            if (areaId === null) sinArea.add(String(fila.area).trim());
          }
        }

        const datos = {
          codigo,
          titulo: textoONull(fila.titulo) || codigo,
          version_vigente: textoONull(fila.version_vigente),
          fecha_anterior_version: fechaExcelAIso(fila.fecha_anterior_version),
          fecha_ultima_version: fechaExcelAIso(fila.fecha_ultima_version),
          fecha_ultima_revision: fechaExcelAIso(fila.fecha_ultima_revision),
          proceso: textoONull(fila.proceso),
          area_id: areaId,
          driver: textoONull(fila.driver),
          tiempo_ciclo: textoONull(fila.tiempo_ciclo),
          productividad: textoONull(fila.productividad),
          metodo: textoONull(fila.metodo),
          estado: normalizarEstado(fila.estado),
        };
        ['responsable', 'enlace_documento', 'observaciones'].forEach((c) => {
          if (c in fila) datos[c] = textoONull(fila[c]);
        });
        filas.push(datos);
      }

      if (!filas.length) throw new Error('El archivo no tiene filas con código.');
      if (!window.confirm(`Se importarán ${filas.length} IT (las que ya existen por código se actualizarán). ¿Continuar?`)) return;

      const { creadas, actualizadas } = await importarVersionesIt(filas, its, nombreUsuarioSesion);
      await cargarDatos();
      setResumenImport(
        `Importación completada: ${creadas} IT nuevas, ${actualizadas} actualizadas.` +
          (sinArea.size ? `\nÁreas no encontradas (quedaron sin área): ${[...sinArea].join(', ')}` : '')
      );
    } catch (error) {
      console.error('Error al importar Excel:', error);
      alert(error?.message || 'No se pudo importar el archivo.');
    } finally {
      setLoading(false);
    }
  };

  // ---------- Exportar Excel (con colores de aging) ----------
  const handleExportarExcel = () => {
    if (registrosFiltrados.length === 0) return alert('No hay registros para exportar.');
    const encabezados = [
      'Código', 'Título', 'Versión vigente', 'Fecha anterior a la versión', 'Fecha de la versión actual',
      'Fecha última de revisión', 'Aging para actualización', 'Proceso', 'Área', 'Driver',
      'Tiempo de ciclo', 'Productividad', 'Método', 'Estado', 'Responsable', 'Enlace documento',
    ];
    const filas = registrosFiltrados.map((r) => [
      r.codigo || '', r.titulo || '', r.version_vigente || '',
      formatearSoloFecha(r.fecha_anterior_version), formatearSoloFecha(r.fecha_ultima_version),
      formatearSoloFecha(r.fecha_ultima_revision), r.aging ?? '', r.proceso || '', r.area_nombre || '',
      r.driver || '', r.tiempo_ciclo || '', r.productividad || '', r.metodo || '',
      r.activa ? 'Activo' : 'Inactivo', r.responsable || '', r.enlace_documento || '',
    ]);
    const ws = XLSX.utils.aoa_to_sheet([encabezados, ...filas]);
    const borde = { style: 'thin', color: { rgb: 'CBD5E1' } };
    const bordes = { top: borde, bottom: borde, left: borde, right: borde };
    encabezados.forEach((_, c) => {
      const ref = XLSX.utils.encode_cell({ r: 0, c });
      ws[ref].s = {
        fill: { fgColor: { rgb: '234375' } },
        font: { bold: true, color: { rgb: 'FFFFFF' } },
        alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
        border: bordes,
      };
    });
    registrosFiltrados.forEach((r, i) => {
      const ref = XLSX.utils.encode_cell({ r: i + 1, c: 6 });
      const color = colorAging(r.aging);
      if (ws[ref]) {
        ws[ref].z = '0.00';
        ws[ref].s = {
          ...(color ? { fill: { fgColor: { rgb: color } } } : {}),
          font: { bold: true },
          alignment: { horizontal: 'center' },
          border: bordes,
        };
      }
    });
    ws['!cols'] = [10, 60, 9, 13, 13, 13, 12, 18, 20, 14, 16, 16, 16, 10, 22, 40].map((wch) => ({ wch }));
    ws['!autofilter'] = { ref: `A1:P${filas.length + 1}` };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Instructivos de trabajo');
    XLSX.writeFile(wb, `Versiones_IT_${hoyIso}.xlsx`);
  };

  const agingFormulario = calcularAging(formData.fecha_ultima_revision, hoyIso);

  return (
    <div className="tracking-lup-page">
      {loading && <Loading />}

      {/* 1. TÍTULO + KPI */}
      <div className="top-summary-grid">
        <section className="hero-card">
          <span className="module-pill">QHSE / LISTA MAESTRA F-QHSE-0075</span>
          <h1>Versiones de IT (Instructivos de Trabajo)</h1>
          <p>
            Mapeo de instructivos, versión vigente, historial de publicaciones y aging para la próxima revisión anual.
          </p>
        </section>

        <section className="kpi-container-card">
          <div className="kpi-blue-box">
            <span className="kpi-box-title">TOTAL IT</span>
            <strong className="kpi-box-value">{kpis.total}</strong>
          </div>
          <div className="kpi-blue-box">
            <span className="kpi-box-title">ACTIVAS</span>
            <strong className="kpi-box-value">{kpis.activas}</strong>
          </div>
          <div className="kpi-blue-box">
            <span className="kpi-box-title">INACTIVAS</span>
            <strong className="kpi-box-value">{kpis.inactivas}</strong>
          </div>
          <div
            className="kpi-blue-box kpi-alerta"
            role="button"
            style={{ cursor: 'pointer' }}
            title="Ver IT activas con revisión vencida"
            onClick={() => filtrarPorSituacion('VENCIDA')}
          >
            <span className="kpi-box-title">VENCIDAS</span>
            <strong className="kpi-box-value">{kpis.vencidas}</strong>
          </div>
          <div
            className="kpi-blue-box kpi-aviso"
            role="button"
            style={{ cursor: 'pointer' }}
            title={`Ver IT activas que vencen en ${DIAS_POR_VENCER} días o menos`}
            onClick={() => filtrarPorSituacion('POR VENCER')}
          >
            <span className="kpi-box-title">POR VENCER</span>
            <strong className="kpi-box-value">{kpis.porVencer}</strong>
          </div>
        </section>
      </div>

      {/* 2. FILTROS */}
      <section className="filters-card">
        <div className="filters-grid">
          <div className="filter-group filter-buscar">
            <label>Buscar</label>
            <input
              type="text"
              placeholder="Buscar por código, título, proceso, driver, responsable..."
              value={filtrosForm.buscar}
              onChange={(e) => setFiltrosForm({ ...filtrosForm, buscar: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && handleAplicarFiltros()}
            />
          </div>

          <div className="filter-group">
            <label>Área</label>
            <select value={filtrosForm.area} onChange={(e) => setFiltrosForm({ ...filtrosForm, area: e.target.value })}>
              <option value="Todos">Todos</option>
              <option value="SIN_AREA">(Sin área)</option>
              {areas.map((a) => (
                <option key={a.id} value={String(a.id)}>{a.nombre}</option>
              ))}
            </select>
          </div>

          <div className="filter-group">
            <label>Proceso</label>
            <select value={filtrosForm.proceso} onChange={(e) => setFiltrosForm({ ...filtrosForm, proceso: e.target.value })}>
              <option value="Todos">Todos</option>
              {procesosUnicos.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>

          <div className="filter-group">
            <label>Estado</label>
            <select value={filtrosForm.estado} onChange={(e) => setFiltrosForm({ ...filtrosForm, estado: e.target.value })}>
              <option value="Todos">Todos</option>
              <option value="Activo">Activo</option>
              <option value="Inactivo">Inactivo</option>
            </select>
          </div>

          <div className="filter-group">
            <label>Situación revisión</label>
            <select value={filtrosForm.situacion} onChange={(e) => setFiltrosForm({ ...filtrosForm, situacion: e.target.value })}>
              <option value="Todos">Todos</option>
              <option value="VENCIDA">Vencida (aging &lt; 0)</option>
              <option value="POR VENCER">Por vencer (≤ {DIAS_POR_VENCER} días)</option>
              <option value="AL DIA">Al día</option>
              <option value="SIN REVISION">Sin fecha de revisión</option>
            </select>
          </div>
        </div>

        <div className="filters-actions-row">
          <button
            type="button"
            className="btn-action-primary"
            onClick={handleAbrirModalCrear}
            disabled={!puedeGestionar}
            title={puedeGestionar ? 'Registrar nueva IT' : `Solo ${AREAS_GESTION.join(', ')} o SUPERADMIN`}
          >
            <FaPlus /> <span>Registrar</span>
          </button>
          <button type="button" className="btn-action-primary" onClick={handleAplicarFiltros}>
            <FaSearch /> <span>Buscar</span>
          </button>
          <button type="button" className="btn-action-secondary" onClick={handleLimpiarFiltros}>
            <FaUndo /> <span>Limpiar</span>
          </button>
          <button
            type="button"
            className="btn-action-secondary"
            onClick={() => inputImportRef.current?.click()}
            disabled={!puedeGestionar}
            title="Importar la lista maestra desde Excel (actualiza por código)"
          >
            <FaFileImport /> <span>Importar Excel</span>
          </button>
          <input
            ref={inputImportRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            style={{ display: 'none' }}
            onChange={handleImportarExcel}
          />
        </div>
      </section>

      {resumenImport && (
        <div className="import-resumen">
          {resumenImport}{' '}
          <button type="button" className="tc-modal-close" style={{ display: 'inline-flex', marginLeft: 6 }} onClick={() => setResumenImport('')}>
            <FaTimes />
          </button>
        </div>
      )}

      {/* 3. TABLA */}
      <section className="table-section-card">
        <div className="table-topbar">
          <span className="records-counter">
            Mostrando <strong>{registrosPaginados.length}</strong> registros de <strong>{registrosFiltrados.length}</strong>
          </span>

          <span className="aging-legend" title="Aging = (Fecha última revisión + 365) - Hoy">
            Aging: vencida <span className="aging-legend-bar" /> al día
          </span>

          <div className="pagination-controls">
            <button
              type="button"
              className="page-nav-btn"
              disabled={paginaActual <= 1}
              onClick={() => setPaginaActual((p) => Math.max(1, p - 1))}
            >
              <FaChevronLeft className="nav-chevron" /> <span>Anterior</span>
            </button>
            <span className="pagination-text-indicator">Página {paginaActual} de {totalPaginas}</span>
            <button
              type="button"
              className="page-nav-btn"
              disabled={paginaActual >= totalPaginas}
              onClick={() => setPaginaActual((p) => Math.min(totalPaginas, p + 1))}
            >
              <span>Siguiente</span> <FaChevronRight className="nav-chevron" />
            </button>
          </div>

          <button type="button" className="btn-exportar-excel" onClick={handleExportarExcel} title="Exportar a Excel (.xlsx)">
            <span className="excel-icon-box">X</span>
            <span>Exportar</span>
          </button>
        </div>

        <div
          ref={tableContainerRef}
          className={`table-container ${isDragging ? 'dragging' : ''}`}
          onMouseDown={handleMouseDown}
          onMouseLeave={handleMouseUpOrLeave}
          onMouseUp={handleMouseUpOrLeave}
          onMouseMove={handleMouseMove}
        >
          <table>
            <thead>
              <tr>
                <th>Código</th>
                <th>Título</th>
                <th>Versión vigente</th>
                <th>F. anterior versión</th>
                <th>F. versión actual</th>
                <th>F. última revisión</th>
                <th title="(Fecha última revisión + 365) - Hoy">Aging actualización ▲</th>
                <th>Proceso</th>
                <th>Área</th>
                <th>Driver</th>
                <th>Tiempo ciclo</th>
                <th>Productividad</th>
                <th>Método</th>
                <th>Estado</th>
                <th style={{ textAlign: 'center', width: '170px' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {registrosPaginados.length === 0 ? (
                <tr>
                  <td colSpan="15" style={{ textAlign: 'center', padding: '28px', color: '#64748b' }}>
                    No se encontraron IT con los filtros seleccionados.
                  </td>
                </tr>
              ) : (
                registrosPaginados.map((reg) => {
                  const color = colorAging(reg.aging);
                  return (
                    <tr key={reg.id}>
                      <td className="codigo-it">{reg.codigo}</td>
                      <td style={{ textAlign: 'left' }} title={reg.titulo}>
                        <div className="celda-titulo">
                        <strong className="texto-corto">{reg.titulo}</strong>
                        {reg.enlace_documento && (
                          <a
                            href={reg.enlace_documento}
                            target="_blank"
                            rel="noreferrer"
                            title="Abrir documento"
                            style={{ marginLeft: 6, color: '#2563eb' }}
                          >
                            <FaExternalLinkAlt size={10} />
                          </a>
                        )}
                        </div>
                      </td>
                      <td><span className="version-pill">{reg.version_vigente || '-'}</span></td>
                      <td>{formatearSoloFecha(reg.fecha_anterior_version)}</td>
                      <td style={{ fontWeight: 700 }}>{formatearSoloFecha(reg.fecha_ultima_version)}</td>
                      <td style={{ fontWeight: 700 }}>{formatearSoloFecha(reg.fecha_ultima_revision)}</td>
                      <td
                        className="aging-cell"
                        style={color ? { backgroundColor: `#${color}` } : undefined}
                        title={reg.situacion}
                      >
                        {formatearAging(reg.aging)}
                      </td>
                      <td title={reg.proceso || ''}><span className="texto-corto celda-corta">{reg.proceso || '-'}</span></td>
                      <td>{reg.area_nombre ? <span className="empresa-tag">{reg.area_nombre}</span> : '-'}</td>
                      <td title={reg.driver || ''}><span className="texto-corto celda-corta">{reg.driver || '-'}</span></td>
                      <td title={reg.tiempo_ciclo || ''}><span className="texto-corto celda-corta">{String(reg.tiempo_ciclo || '-').replace(/\s*\n+\s*/g, ' · ')}</span></td>
                      <td title={reg.productividad || ''}><span className="texto-corto celda-corta">{String(reg.productividad || '-').replace(/\s*\n+\s*/g, ' · ')}</span></td>
                      <td title={reg.metodo || ''}><span className="texto-corto celda-corta">{reg.metodo || '-'}</span></td>
                      <td>
                        <span className={`capsula-uniforme capsula-operatividad ${reg.activa ? 'activo' : 'inactivo'}`}>
                          {reg.activa ? 'ACTIVO' : 'INACTIVO'}
                        </span>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <div className="acciones-cell">
                          <button
                            type="button"
                            className="btn-tabla-editar"
                            onClick={() => handleAbrirModalEditar(reg)}
                            title={puedeGestionar ? 'Editar IT' : 'Visualizar IT'}
                          >
                            {puedeGestionar ? <FaEdit /> : <FaEye />}
                          </button>
                          <button
                            type="button"
                            className="btn-tabla-version"
                            onClick={() => handleAbrirNuevaVersion(reg)}
                            disabled={!puedeGestionar || !reg.activa}
                            title="Publicar nueva versión o registrar revisión"
                          >
                            <FaCodeBranch />
                          </button>
                          <button
                            type="button"
                            className="btn-tabla-editar"
                            onClick={() => handleAbrirHistorial(reg)}
                            title="Historial de versiones"
                          >
                            <FaHistory />
                          </button>
                          <button
                            type="button"
                            className={`btn-tabla-toggle ${reg.activa ? 'is-active' : 'is-inactive'}`}
                            onClick={() => handleToggleEstado(reg)}
                            disabled={!puedeGestionar}
                            title={reg.activa ? 'Inactivar IT' : 'Activar IT'}
                          >
                            {reg.activa ? <FaPowerOff /> : <FaCheck />}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. MODAL REGISTRAR / EDITAR */}
      {modalOpen && (
        <div className="tc-modal-overlay" onClick={handleCerrarModal}>
          <div className="tc-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="tc-modal-header">
              <div className="tc-modal-title-group">
                <span className="tc-modal-icon"><FaFileAlt /></span>
                <div>
                  <h2>{soloLectura ? 'Visualizar IT' : modoEdicion ? 'Editar IT' : 'Registrar Nueva IT'}</h2>
                  <p>
                    {modoEdicion
                      ? `${registroSeleccionado?.codigo || ''} · ${soloLectura ? 'solo lectura' : 'para publicar una nueva versión use el botón de versión'}`
                      : 'Complete los datos del instructivo de trabajo.'}
                  </p>
                </div>
              </div>
              <button type="button" className="tc-modal-close" onClick={handleCerrarModal} title="Cerrar">
                <FaTimes />
              </button>
            </div>

            <form onSubmit={handleGuardar} className="tc-modal-form">
              <div className="tc-modal-body">
                {errorModal && <div className="tc-modal-error">{errorModal}</div>}

                <fieldset disabled={soloLectura} className="lup-fieldset-lectura">
                  <div className="lup-form-grid-4cols">
                    <div className="tc-form-group">
                      <label>Código <span className="req">*</span></label>
                      <input
                        type="text"
                        placeholder="Ej: 3MP-261"
                        value={formData.codigo}
                        onChange={(e) => setFormData({ ...formData, codigo: e.target.value.toUpperCase() })}
                        required
                      />
                    </div>
                    <div className="tc-form-group">
                      <label>Versión vigente <span className="req">*</span></label>
                      <input
                        type="text"
                        value={formData.version_vigente}
                        onChange={(e) => setFormData({ ...formData, version_vigente: e.target.value })}
                        required
                      />
                    </div>
                    <div className="tc-form-group">
                      <label>Estado <span className="req">*</span></label>
                      <select value={formData.estado} onChange={(e) => setFormData({ ...formData, estado: e.target.value })}>
                        <option value="Activo">Activo</option>
                        <option value="Inactivo">Inactivo</option>
                      </select>
                    </div>
                    <div className="tc-form-group">
                      <label>Aging (automático)</label>
                      <div
                        className="aging-preview"
                        style={{ backgroundColor: agingFormulario !== null ? `#${colorAging(agingFormulario) || 'F1F5F9'}` : '#f1f5f9' }}
                      >
                        {agingFormulario !== null ? `${formatearAging(agingFormulario)} días` : '-'}
                      </div>
                    </div>

                    <div className="tc-form-group span-4">
                      <label>Título <span className="req">*</span></label>
                      <input
                        type="text"
                        value={formData.titulo}
                        onChange={(e) => setFormData({ ...formData, titulo: e.target.value })}
                        required
                      />
                    </div>

                    <div className="tc-form-group">
                      <label>F. anterior versión</label>
                      <input
                        type="date"
                        value={formData.fecha_anterior_version}
                        onChange={(e) => setFormData({ ...formData, fecha_anterior_version: e.target.value })}
                      />
                    </div>
                    <div className="tc-form-group">
                      <label>F. versión actual <span className="req">*</span></label>
                      <input
                        type="date"
                        value={formData.fecha_ultima_version}
                        onChange={(e) => setFormData({ ...formData, fecha_ultima_version: e.target.value })}
                        required
                      />
                    </div>
                    <div className="tc-form-group">
                      <label>F. última revisión <span className="req">*</span></label>
                      <input
                        type="date"
                        value={formData.fecha_ultima_revision}
                        onChange={(e) => setFormData({ ...formData, fecha_ultima_revision: e.target.value })}
                        required
                      />
                    </div>
                    <div className="tc-form-group">
                      <label>Próxima revisión</label>
                      <input
                        type="text"
                        readOnly
                        className="input-readonly"
                        value={
                          formData.fecha_ultima_revision
                            ? formatearSoloFecha(new Date(isoAUtc(formData.fecha_ultima_revision) + DIAS_VIGENCIA_REVISION * 86400000).toISOString())
                            : ''
                        }
                      />
                    </div>

                    <div className="tc-form-group span-2">
                      <label>Proceso</label>
                      <input
                        type="text"
                        list="it-procesos"
                        value={formData.proceso}
                        onChange={(e) => setFormData({ ...formData, proceso: e.target.value })}
                      />
                      <datalist id="it-procesos">
                        {procesosUnicos.map((p) => <option key={p} value={p} />)}
                      </datalist>
                    </div>
                    <div className="tc-form-group span-2">
                      <label>Área</label>
                      <select value={formData.area_id} onChange={(e) => setFormData({ ...formData, area_id: e.target.value })}>
                        <option value="">-- Sin área --</option>
                        {areas.map((a) => (
                          <option key={a.id} value={a.id}>{a.nombre}</option>
                        ))}
                      </select>
                    </div>

                    <div className="tc-form-group">
                      <label>Driver</label>
                      <input type="text" value={formData.driver} onChange={(e) => setFormData({ ...formData, driver: e.target.value })} />
                    </div>
                    <div className="tc-form-group">
                      <label>Tiempo de ciclo</label>
                      <input type="text" value={formData.tiempo_ciclo} onChange={(e) => setFormData({ ...formData, tiempo_ciclo: e.target.value })} />
                    </div>
                    <div className="tc-form-group">
                      <label>Productividad</label>
                      <input type="text" value={formData.productividad} onChange={(e) => setFormData({ ...formData, productividad: e.target.value })} />
                    </div>
                    <div className="tc-form-group">
                      <label>Método</label>
                      <input type="text" value={formData.metodo} onChange={(e) => setFormData({ ...formData, metodo: e.target.value })} />
                    </div>

                    <div className="tc-form-group span-2">
                      <label>Responsable / dueño de la IT</label>
                      <input type="text" value={formData.responsable} onChange={(e) => setFormData({ ...formData, responsable: e.target.value })} />
                    </div>
                    <div className="tc-form-group span-2">
                      <label>Enlace al documento (Drive / PDF)</label>
                      <input
                        type="url"
                        placeholder="https://..."
                        value={formData.enlace_documento}
                        onChange={(e) => setFormData({ ...formData, enlace_documento: e.target.value })}
                      />
                    </div>

                    <div className="tc-form-group span-4">
                      <label>Observaciones</label>
                      <textarea value={formData.observaciones} onChange={(e) => setFormData({ ...formData, observaciones: e.target.value })} />
                    </div>
                  </div>
                </fieldset>

                <div className="tc-audit-info">
                  {modoEdicion ? (
                    <div className="tc-audit-grid">
                      <div className="tc-audit-item"><span>Registrado:</span><strong>{formatearFechaHoraLima(registroSeleccionado?.fecha_registro)}</strong></div>
                      <div className="tc-audit-item"><span>Registrado por:</span><strong>{registroSeleccionado?.usuario_registra || '-'}</strong></div>
                      <div className="tc-audit-item"><span>Última actualización:</span><strong>{formatearFechaHoraLima(registroSeleccionado?.fecha_actualiza)}</strong></div>
                      <div className="tc-audit-item"><span>Actualizado por:</span><strong>{registroSeleccionado?.usuario_actualiza || '-'}</strong></div>
                    </div>
                  ) : (
                    <div className="tc-audit-grid single">
                      <div className="tc-audit-item"><span>Usuario que registra:</span><strong>{nombreUsuarioSesion}</strong></div>
                    </div>
                  )}
                </div>
              </div>

              <div className="tc-modal-footer">
                <button type="button" className="btn-modal-cancel" onClick={handleCerrarModal} disabled={guardando}>
                  {soloLectura ? 'Cerrar' : 'Cancelar'}
                </button>
                {!soloLectura && (
                  <button type="submit" className="btn-modal-save" disabled={guardando}>
                    <FaSave /> <span>{guardando ? 'Guardando...' : modoEdicion ? 'Guardar Cambios' : 'Registrar IT'}</span>
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 5. MODAL NUEVA VERSIÓN / REVISIÓN */}
      {modalVersion && (
        <div className="tc-modal-overlay" onClick={() => !guardando && setModalVersion(null)}>
          <div className="tc-modal-card" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
            <div className="tc-modal-header">
              <div className="tc-modal-title-group">
                <span className="tc-modal-icon"><FaCodeBranch /></span>
                <div>
                  <h2>{modalVersion.codigo} · versión vigente {modalVersion.version_vigente || '-'}</h2>
                  <p>{modalVersion.titulo}</p>
                </div>
              </div>
              <button type="button" className="tc-modal-close" onClick={() => setModalVersion(null)} disabled={guardando}>
                <FaTimes />
              </button>
            </div>

            <form onSubmit={handleGuardarVersion} className="tc-modal-form">
              <div className="tc-modal-body">
                {errorVersion && <div className="tc-modal-error">{errorVersion}</div>}
                <div className="lup-form-grid-4cols">
                  <div className="tc-form-group span-4">
                    <label>¿Qué desea registrar?</label>
                    <select value={formVersion.tipo} onChange={(e) => setFormVersion({ ...formVersion, tipo: e.target.value })}>
                      <option value="VERSION">Nueva versión publicada</option>
                      <option value="REVISION">Revisión sin cambio de versión (solo reinicia el aging)</option>
                    </select>
                  </div>

                  {formVersion.tipo === 'VERSION' ? (
                    <>
                      <div className="tc-form-group">
                        <label>Nueva versión <span className="req">*</span></label>
                        <input type="text" value={formVersion.version} onChange={(e) => setFormVersion({ ...formVersion, version: e.target.value })} />
                      </div>
                      <div className="tc-form-group">
                        <label>F. publicación <span className="req">*</span></label>
                        <input
                          type="date"
                          value={formVersion.fecha_version}
                          onChange={(e) => setFormVersion({ ...formVersion, fecha_version: e.target.value, fecha_revision: e.target.value })}
                        />
                      </div>
                      <div className="tc-form-group">
                        <label>F. revisión</label>
                        <input type="date" value={formVersion.fecha_revision} onChange={(e) => setFormVersion({ ...formVersion, fecha_revision: e.target.value })} />
                      </div>
                      <div className="tc-form-group">
                        <label>F. anterior (auto)</label>
                        <input type="text" readOnly className="input-readonly" value={formatearSoloFecha(modalVersion.fecha_ultima_version)} />
                      </div>
                      <div className="tc-form-group span-4">
                        <label>Enlace al documento de la nueva versión</label>
                        <input
                          type="url"
                          placeholder="https://..."
                          value={formVersion.enlace_documento}
                          onChange={(e) => setFormVersion({ ...formVersion, enlace_documento: e.target.value })}
                        />
                      </div>
                    </>
                  ) : (
                    <div className="tc-form-group span-2">
                      <label>F. revisión <span className="req">*</span></label>
                      <input type="date" value={formVersion.fecha_revision} onChange={(e) => setFormVersion({ ...formVersion, fecha_revision: e.target.value })} />
                    </div>
                  )}

                  <div className="tc-form-group span-4">
                    <label>
                      {formVersion.tipo === 'VERSION' ? 'Motivo del cambio' : 'Comentario'}
                      {formVersion.tipo === 'VERSION' && <span className="req"> *</span>}
                    </label>
                    <textarea
                      placeholder={formVersion.tipo === 'VERSION' ? 'Qué cambió en esta versión...' : 'Opcional'}
                      value={formVersion.motivo_cambio}
                      onChange={(e) => setFormVersion({ ...formVersion, motivo_cambio: e.target.value })}
                    />
                  </div>
                </div>
              </div>
              <div className="tc-modal-footer">
                <button type="button" className="btn-modal-cancel" onClick={() => setModalVersion(null)} disabled={guardando}>Cancelar</button>
                <button type="submit" className="btn-modal-save" disabled={guardando}>
                  <FaSave /> <span>{guardando ? 'Guardando...' : formVersion.tipo === 'VERSION' ? 'Publicar versión' : 'Registrar revisión'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 6. MODAL HISTORIAL */}
      {modalHistorial && (
        <div className="tc-modal-overlay" onClick={() => setModalHistorial(null)}>
          <div className="tc-modal-card" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="tc-modal-header">
              <div className="tc-modal-title-group">
                <span className="tc-modal-icon"><FaHistory /></span>
                <div>
                  <h2>Historial · {modalHistorial.codigo}</h2>
                  <p>{modalHistorial.titulo}</p>
                </div>
              </div>
              <button type="button" className="tc-modal-close" onClick={() => setModalHistorial(null)}>
                <FaTimes />
              </button>
            </div>
            <div className="tc-modal-body">
              <div className="tc-audit-info" style={{ marginTop: 0 }}>
                <div className="tc-audit-grid">
                  <div className="tc-audit-item"><span>Versión vigente:</span><strong>{modalHistorial.version_vigente || '-'}</strong></div>
                  <div className="tc-audit-item"><span>Publicada:</span><strong>{formatearSoloFecha(modalHistorial.fecha_ultima_version)}</strong></div>
                  <div className="tc-audit-item"><span>Última revisión:</span><strong>{formatearSoloFecha(modalHistorial.fecha_ultima_revision)}</strong></div>
                  <div className="tc-audit-item"><span>Aging:</span><strong>{formatearAging(modalHistorial.aging)} días</strong></div>
                </div>
              </div>

              <div className="hist-seccion">
                <h3><FaCodeBranch /> Versiones y revisiones</h3>
                {cargandoHistorial ? (
                  <div className="hist-vacio">Cargando...</div>
                ) : historial.length === 0 ? (
                  <div className="hist-vacio">Sin historial registrado.</div>
                ) : (
                  <ul className="hist-timeline">
                    {historial.map((h, i) => {
                      const esVigente =
                        String(h.version) === String(modalHistorial.version_vigente) &&
                        historial.findIndex((x) => String(x.version) === String(h.version)) === i;
                      return (
                        <li key={h.id} className={`hist-item ${esVigente ? 'vigente' : ''}`}>
                          <div className="hist-card">
                            <div className="hist-card-top">
                              <span className="version-pill">V{h.version}</span>
                              <span className="fecha">Publicada: {formatearSoloFecha(h.fecha_version)}</span>
                              {h.fecha_revision && <span className="fecha">· Revisión: {formatearSoloFecha(h.fecha_revision)}</span>}
                              {esVigente && <span className="vigente-tag">VIGENTE</span>}
                            </div>
                            {h.motivo_cambio && <div className="motivo">{h.motivo_cambio}</div>}
                            {h.enlace_documento && (
                              <a href={h.enlace_documento} target="_blank" rel="noreferrer">
                                <FaExternalLinkAlt size={9} /> Ver documento
                              </a>
                            )}
                            <div className="meta">
                              {h.usuario_registra || '-'} · {formatearFechaHoraLima(h.fecha_registro)}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
            <div className="tc-modal-footer">
              <button type="button" className="btn-modal-cancel" onClick={() => setModalHistorial(null)}>Cerrar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Envoltorio: los estilos de este módulo solo aplican dentro de este div
export default function TrackingVersionesIt(props) {
  return (
    <div className="hco-scope hco-versiones-it">
      <TrackingVersionesItContenido {...props} />
    </div>
  );
}
