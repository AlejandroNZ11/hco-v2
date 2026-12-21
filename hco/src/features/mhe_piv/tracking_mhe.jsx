import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  FaEdit, 
  FaCheck, 
  FaWrench,
  FaPlus, 
  FaSearch, 
  FaUndo, 
  FaChevronLeft, 
  FaChevronRight,
  FaClipboardCheck,
  FaTrashAlt,
  FaTachometerAlt
} from 'react-icons/fa';
import CoberturaChecklist from './CoberturaChecklist';
import EliminarInspeccionModal from './EliminarInspeccionModal';
import CorregirHorometrosModal from './CorregirHorometrosModal';
import SerieEquipoTooltip from './SerieEquipoTooltip';
import Loading from '../../layouts/Loading';
import './tracking_mhe.css';
import * as XLSX from 'xlsx';

// Importamos los servicios (agregamos habilitarEquipoMhe)
import { 
  obtenerUltimasInspecciones, 
  aprobarInspeccionMhe,
  habilitarEquipoMhe,
  eliminarInspeccionMhe,
  corregirHorometrosMhe,
  leerInspeccionesLocales,
  obtenerDatosMaestrosMhe,
  registrarCambioRemotoMhe
} from '../../services/mheService';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import IndicadorEnVivo from '../../components/IndicadorEnVivo';
import { useLiveQuery } from 'dexie-react-hooks';
import { localDb } from '../../services/localDb';
import { obtenerTodosLosEmpleados } from '../../services/empleadosService';

const ITEMS_POR_PAGINA = 50;

function getStoredAuthUser() {
  const raw = localStorage.getItem("authUser") || sessionStorage.getItem("authUser");
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function TrackingMHEContenido() {
  const navigate = useNavigate();
  const [currentUser] = useState(() => getStoredAuthUser());

  const [inspecciones, setInspecciones] = useState([]);
  const [loading, setLoading] = useState(true);
  const [verCobertura, setVerCobertura] = useState(false);
  const [inspAEliminar, setInspAEliminar] = useState(null);
  const [inspHorometro, setInspHorometro] = useState(null);
  // Preguntas de batería y horómetro por categoría (para el tooltip de la serie)
  const [itemsPorCategoria, setItemsPorCategoria] = useState({});

  useEffect(() => {
    obtenerDatosMaestrosMhe()
      .then(({ preguntas }) => {
        const mapa = {};
        preguntas.forEach((p) => {
          if (p.seccion !== 'BATERIA' && p.seccion !== 'CONTADOR') return;
          const cat = (mapa[String(p.categoria_id)] ??= { BATERIA: [], CONTADOR: [] });
          cat[p.seccion].push(p);
        });
        setItemsPorCategoria(mapa);
      })
      .catch((err) => console.error('Error al cargar preguntas MHE:', err));
  }, []);

  // 1. Leemos los usuarios desde Dexie
  const usuariosDb = useLiveQuery(() => localDb.usuarios.toArray(), [], []);

  useEffect(() => {
    if (usuariosDb.length === 0) {
      obtenerTodosLosEmpleados()
        .then((datos) => {
          if (datos && datos.length > 0) localDb.usuarios.bulkPut(datos);
        })
        .catch((err) => console.error("Error al sincronizar usuarios:", err));
    }
  }, [usuariosDb.length]);

  // Validamos rol del usuario
  const rolUsuario = String(
    currentUser?.rol || currentUser?.role || currentUser?.roles?.nombre || ''
  ).toLowerCase().trim();

  // Validamos el área del usuario (soporta objeto directo en authUser, Dexie o relación con áreas)
  const areaUsuario = useMemo(() => {
    const directo =
      currentUser?.area_nombre ||
      currentUser?.area?.nombre ||
      currentUser?.areas?.nombre ||
      (typeof currentUser?.area === 'string' ? currentUser.area : '');

    if (directo) return String(directo).toUpperCase().trim();

    // Respaldo buscando al usuario en Dexie
    const userLocal = usuariosDb.find((u) => String(u.id) === String(currentUser?.id));
    const desdeDexie =
      userLocal?.area_nombre ||
      userLocal?.area?.nombre ||
      userLocal?.areas?.nombre ||
      (typeof userLocal?.area === 'string' ? userLocal.area : '');

    if (desdeDexie) return String(desdeDexie).toUpperCase().trim();

    // Respaldo buscando el area_id en las inspecciones cargadas
    if (currentUser?.area_id && inspecciones.length > 0) {
      const inspConMismaArea = inspecciones.find(
        (i) => String(i.area_id) === String(currentUser.area_id)
      );
      const nombreAreaInsp = inspConMismaArea?.areas?.nombre || inspConMismaArea?.area?.nombre;
      if (nombreAreaInsp) return String(nombreAreaInsp).toUpperCase().trim();
    }

    return '';
  }, [currentUser, usuariosDb, inspecciones]);

  const puedeExportar = rolUsuario === 'superadmin' || rolUsuario === 'supervisor';

  // Roles permitidos para cada acción
  const esSuperAdminOSupervisor = rolUsuario === 'superadmin' || rolUsuario === 'supervisor';
  const esAdminSupervisorSuperAdmin = esSuperAdminOSupervisor || rolUsuario === 'admin';
  
  // Permiso exclusivo para habilitar equipos inoperativos: Área QHSE o Rol SUPERADMIN
  const esSuperAdmin = rolUsuario === 'superadmin';
  const puedeHabilitarEquipo = rolUsuario === 'superadmin' || areaUsuario.includes('QHSE');

  // 2. Diccionario rápido que relaciona UUID -> Nombre
  const mapaUsuarios = useMemo(() => {
    const mapa = {};
    usuariosDb.forEach((u) => {
      if (u.id) mapa[u.id] = u.nombre;
    });
    return mapa;
  }, [usuariosDb]);

  // 3. Función que devuelve el nombre del aprobador en vez del UUID
  const obtenerNombreAprobador = (insp) => {
    if (insp.aprobador?.nombre) return insp.aprobador.nombre;
    if (insp.aprobado_por_nombre) return insp.aprobado_por_nombre;
    const id = insp.aprobado_por_id || insp.aprobado_por;
    if (!id || id === '-') return '-';
    return mapaUsuarios[id] || id;
  };

  const obtenerEstadoPersonal = (estado) => {
    const est = String(estado || 'APTO').toUpperCase().trim();
    if (est === 'APTO' || est === 'OPERATIVO') return 'APTO';
    if (est === 'OBSERVADO') return 'OBSERVADO';
    if (est === 'NO APTO' || est === 'NO_APTO') return 'NO APTO';
    if (est === 'INOPERATIVO') return 'NO APTO';
    return est;
  };

// Verifica si una inspección INOPERATIVA ya tuvo su equipo rehabilitado posteriormente
  const verificarEquipoYaHabilitado = (insp) => {
    const estMhe = String(insp.estado_mhe || '').toUpperCase().trim();
    if (estMhe !== 'INOPERATIVO') return false;

    const eq = insp.equipos;
    if (!eq) return false;

    const estadoOpActual = String(eq.estado_operativo || '').toUpperCase().trim();
    if (estadoOpActual === 'INOPERATIVO') return false;

    if (eq.fecha_habilitacion && insp.fecha_hora) {
      return new Date(eq.fecha_habilitacion).getTime() > new Date(insp.fecha_hora).getTime();
    }

    // Si el equipo en la base de datos ya figura como OPERATIVO, ya fue habilitado
    return estadoOpActual === 'OPERATIVO';
  };

  // NUEVO: Identifica cuál es el ID de la última inspección registrada por cada equipo/serie
  const ultimaInspeccionPorSerie = useMemo(() => {
    const mapa = {};
    inspecciones.forEach((insp) => {
      const claveSerie = String(
        insp.equipo_id || insp.equipos?.id || insp.equipos?.serie || ''
      ).trim().toUpperCase();

      if (!claveSerie) return;

      const fechaInsp = insp.fecha_hora ? new Date(insp.fecha_hora).getTime() : 0;
      const actual = mapa[claveSerie];

      if (!actual || fechaInsp > actual.fecha) {
        mapa[claveSerie] = {
          id: insp.id,
          fecha: fechaInsp
        };
      }
    });
    return mapa;
  }, [inspecciones]);

  // Referencia y estados para mover la tabla con la "manito"
  const tableContainerRef = useRef(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragData = useRef({ startX: 0, scrollLeft: 0 });

  const [filtrosForm, setFiltrosForm] = useState({
    categoria: 'Todos',
    estado: 'Todos',
    area: 'Todas',
    fechaIni: '',
    fechaFin: '',
    buscar: ''
  });

  const [filtrosActivos, setFiltrosActivos] = useState({
    categoria: 'Todos',
    estado: 'Todos',
    area: 'Todas',
    fechaIni: '',
    fechaFin: '',
    buscar: ''
  });

  const [paginaActual, setPaginaActual] = useState(1);
  // Filtro rápido al tocar una etiqueta KPI: null | 'mias' | 'por_validar'
  const [filtroKpi, setFiltroKpi] = useState(null);

  const esMiInspeccion = (i) =>
    Boolean(currentUser) && (
      (currentUser.id && i.usuario_id === currentUser.id) ||
      (currentUser.nombre && i.registrado_por_nombre === currentUser.nombre)
    );
  const esPorValidar = (i) => (i.estado_proceso || 'PENDIENTE') !== 'APROBADO';

  const alternarFiltroKpi = (tipo) => {
    setFiltroKpi((actual) => (actual === tipo ? null : tipo));
    setPaginaActual(1);
  };

  useEffect(() => {
    cargarInspecciones();

    const handleSyncCompleted = () => {
      cargarInspecciones();
    };

    window.addEventListener('hco-sync-completed', handleSyncCompleted);
    return () => {
      window.removeEventListener('hco-sync-completed', handleSyncCompleted);
    };
  }, []);

  // ===== TIEMPO REAL: inspecciones nuevas/aprobadas y equipos habilitados =====
  // Cada evento se guarda en Dexie y la lista se rearma localmente (sin pedir nada a la red)
  const estadoRealtime = useSupabaseRealtime(
    ['inspecciones', 'equipos'],
    async (cambio) => {
      const aplicar = await registrarCambioRemotoMhe(cambio);
      if (aplicar) setInspecciones(await leerInspeccionesLocales());
    },
    { onReconectar: () => cargarInspecciones({ silencioso: true }) }
  );

  const cargarInspecciones = async ({ silencioso = false } = {}) => {
    if (!silencioso) setLoading(true);
    try {
      const data = await obtenerUltimasInspecciones();
      setInspecciones(data || []);
    } catch (error) {
      console.error("Error al cargar PIV:", error);
    } finally {
      if (!silencioso) setLoading(false);
    }
  };

  const handleMouseDown = (e) => {
    if (e.target.closest('button')) return;
    const container = tableContainerRef.current;
    if (!container) return;

    setIsDragging(true);
    dragData.current.startX = e.pageX - container.offsetLeft;
    dragData.current.scrollLeft = container.scrollLeft;
  };

  const handleMouseUpOrLeave = () => {
    setIsDragging(false);
  };

  const handleMouseMove = (e) => {
    if (!isDragging) return;
    e.preventDefault();
    const container = tableContainerRef.current;
    if (!container) return;

    const x = e.pageX - container.offsetLeft;
    const walk = (x - dragData.current.startX) * 1.4;
    container.scrollLeft = dragData.current.scrollLeft - walk;
  };

  const listaCategorias = useMemo(() => {
    const nombres = inspecciones
      .map(i => i.equipos?.categorias_equipos?.nombre)
      .filter(Boolean);
    return [...new Set(nombres)].sort();
  }, [inspecciones]);

  const listaAreas = useMemo(() => {
    const nombres = inspecciones
      .map(i => i.areas?.nombre || i.area?.nombre)
      .filter(Boolean);
    return [...new Set(nombres)].sort();
  }, [inspecciones]);

  const misRegistrosCount = useMemo(() => {
    return inspecciones.filter(esMiInspeccion).length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspecciones, currentUser]);

  const porValidarCount = useMemo(() => {
    return inspecciones.filter(esPorValidar).length;
  }, [inspecciones]);

  const inspeccionesFiltradas = useMemo(() => {
    return inspecciones.filter((insp) => {
      const nombreCategoria = insp.equipos?.categorias_equipos?.nombre || 'N/A';
      const nombreArea = insp.areas?.nombre || insp.area?.nombre || '-';
      const estadoProceso = (insp.estado_proceso || 'PENDIENTE').toUpperCase();
      const estadoMhe = (insp.estado_mhe || '').toUpperCase();
      const serieEquipo = insp.equipos?.serie || '';
      const operador = insp.registrado_por_nombre || '';

      if (filtroKpi === 'mias' && !esMiInspeccion(insp)) return false;
      if (filtroKpi === 'por_validar' && !esPorValidar(insp)) return false;

      if (filtrosActivos.categoria !== 'Todos' && nombreCategoria !== filtrosActivos.categoria) {
        return false;
      }

      if (filtrosActivos.estado !== 'Todos') {
        if (!estadoProceso.includes(filtrosActivos.estado) && estadoMhe !== filtrosActivos.estado) {
          return false;
        }
      }

      if (filtrosActivos.area !== 'Todas' && nombreArea !== filtrosActivos.area) {
        return false;
      }

      if (filtrosActivos.fechaIni && insp.fecha_hora) {
        const fechaRegistro = String(insp.fecha_hora).slice(0, 10); // ya está en hora Lima: no pasar a UTC
        if (fechaRegistro < filtrosActivos.fechaIni) return false;
      }

      if (filtrosActivos.fechaFin && insp.fecha_hora) {
        const fechaRegistro = String(insp.fecha_hora).slice(0, 10); // ya está en hora Lima: no pasar a UTC
        if (fechaRegistro > filtrosActivos.fechaFin) return false;
      }

      if (filtrosActivos.buscar.trim() !== '') {
        const q = filtrosActivos.buscar.toLowerCase().trim();
        const textoFila = [
          serieEquipo,
          operador,
          nombreArea,
          nombreCategoria,
          estadoProceso,
          estadoMhe,
          insp.estado_personal || 'OPERATIVO',
          formatearFecha(insp.fecha_hora)
        ].join(' ').toLowerCase();

        if (!textoFila.includes(q)) return false;
      }

      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspecciones, filtrosActivos, filtroKpi, currentUser]);

  const totalPaginas = Math.max(1, Math.ceil(inspeccionesFiltradas.length / ITEMS_POR_PAGINA));
  const indiceInicio = (paginaActual - 1) * ITEMS_POR_PAGINA;
  const inspeccionesPaginadas = inspeccionesFiltradas.slice(indiceInicio, indiceInicio + ITEMS_POR_PAGINA);

  const handleAplicarFiltros = () => {
    setFiltrosActivos({ ...filtrosForm });
    setPaginaActual(1);
  };

  const handleLimpiarFiltros = () => {
    const inicial = {
      categoria: 'Todos',
      estado: 'Todos',
      area: 'Todas',
      fechaIni: '',
      fechaFin: '',
      buscar: ''
    };
    setFiltrosForm(inicial);
    setFiltrosActivos(inicial);
    setFiltroKpi(null);
    setPaginaActual(1);
  };

  const getBadgeClass = (estado) => {
    if (!estado) return '';
    const est = estado.toUpperCase();
    if (est === 'OPERATIVO' || est === 'APROBADO') return 'operativo';
    if (est.includes('ENVÍO') || est.includes('ENVIO')) return 'pendiente-envio';
    if (est === 'OBSERVADO' || est.includes('PENDIENTE')) return 'observado';
    return 'inoperativo';
  };

  function formatearFecha(fecha) {
    if (!fecha) return '-';
    return new Date(fecha)
      .toLocaleString('es-PE', {
        dateStyle: 'short',
        timeStyle: 'short'
      })
      .replace(',', '');
  }

  const handleEditar = (insp) => {
    navigate(`/mhe/mhe_evaluar?id=${insp.id}`, { state: { inspeccion: insp } });
  };

  const handleAprobar = async (insp) => {
    if (insp.estado_proceso === 'APROBADO') {
      return alert("Esta inspección ya se encuentra aprobada.");
    }
    const confirmar = window.confirm(`¿Desea aprobar la inspección del equipo ${insp.equipos?.serie || ''}?`);
    if (!confirmar) return;

    try {
      setLoading(true);
      await aprobarInspeccionMhe(insp.id, currentUser?.id || null);
      await cargarInspecciones();
    } catch (error) {
      alert("Error al aprobar: " + error.message);
    } finally {
      setLoading(false);
    }
  };

  // NUEVA ACCIÓN: Habilitar equipo que salió INOPERATIVO sin modificar la tabla inspecciones
  const handleHabilitarEquipo = async (insp) => {
    const equipoId = insp.equipo_id || insp.equipos?.id;
    const serie = insp.equipos?.serie || 'seleccionado';

    if (!equipoId) {
      return alert("No se encontró el ID del equipo para habilitar.");
    }

    const confirmar = window.confirm(
      `¿Confirma que el equipo ${serie} ya se encuentra OPERATIVO?\n\nEsto no modificará este registro histórico, pero permitirá que los operadores puedan realizar nuevas inspecciones al equipo.`
    );
    if (!confirmar) return;

    try {
      setLoading(true);
      await habilitarEquipoMhe(equipoId, currentUser?.id || null);
      alert(`El equipo ${serie} ha sido habilitado como OPERATIVO para nuevas inspecciones.`);
      await cargarInspecciones();
    } catch (error) {
      alert("Error al habilitar el equipo: " + error.message);
    } finally {
      setLoading(false);
    }
  };

  // Eliminar checklist registrado por error (solo SUPERADMIN; confirmación en EliminarInspeccionModal)
  const handleEliminarConfirmado = async (motivo) => {
    const insp = inspAEliminar;
    await eliminarInspeccionMhe(insp.id, motivo); // si falla, el modal muestra el error
    setInspAEliminar(null);
    setInspecciones((prev) => prev.filter((i) => i.id !== insp.id));
    alert(`La inspección del equipo ${insp.equipos?.serie || ''} fue eliminada.`);
    cargarInspecciones();
  };

  const itemsContadorDe = (insp) =>
    itemsPorCategoria[String(insp.equipos?.categoria_id)]?.CONTADOR || [];

  // Corregir horómetros mal digitados (solo SUPERADMIN; se hace en CorregirHorometrosModal)
  const handleHorometrosConfirmados = async (cambios, motivo) => {
    const insp = inspHorometro;
    const items = itemsContadorDe(insp).map((p) => p.id);
    const { corregidos } = await corregirHorometrosMhe(insp.equipo_id, cambios, motivo, items); // si falla, el modal muestra el error
    setInspHorometro(null);
    setInspecciones(await leerInspeccionesLocales());
    alert(`Horómetros corregidos del equipo ${insp.equipos?.serie || ''}: ${corregidos}.`);
  };

  const handleExportarExcel = () => {
    if (!puedeExportar) {
      return alert("No tienes permisos para exportar. Solo Superadmin y Supervisor pueden realizar esta acción.");
    }

    if (inspeccionesFiltradas.length === 0) {
      return alert("No hay registros para exportar.");
    }

    const datosExcel = inspeccionesFiltradas.map((insp, idx) => ({
      "N°": idx + 1,
      "Fecha y Hora": formatearFecha(insp.fecha_hora),
      "Área": insp.areas?.nombre || insp.area?.nombre || '-',
      "Estado Proceso": insp.estado_proceso || 'PENDIENTE DE REVISIÓN',
      "Categoría Equipo": insp.equipos?.categorias_equipos?.nombre || 'N/A',
      "Versión": insp.equipos?.categorias_equipos?.version || '-',
      "Equipo (Serie)": insp.equipos?.serie || 'N/A',
      "Estado MHE": insp.estado_mhe || '-',
      "Estado Personal": obtenerEstadoPersonal(insp.estado_personal),
      "Registrado Por": insp.registrado_por_nombre || '-',
      "Aprobado Por": obtenerNombreAprobador(insp) || '-',
      "Revisado El": formatearFecha(insp.revisado_el),
      "Actualizado Por": insp.actualizado_por_nombre || '-',
      "Actualizado El": insp.actualizado_el ? formatearFecha(insp.actualizado_el) : '-'
    }));

    const worksheet = XLSX.utils.json_to_sheet(datosExcel);

    worksheet['!cols'] = [
      { wch: 6 },
      { wch: 20 },
      { wch: 18 },
      { wch: 22 },
      { wch: 22 },
      { wch: 18 },
      { wch: 12 },
      { wch: 15 },
      { wch: 16 },
      { wch: 28 },
      { wch: 28 },
      { wch: 20 },
      { wch: 28 },
      { wch: 20 }
    ];

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Tracking MHE");

    const fechaHoy = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(workbook, `Tracking_MHE_${fechaHoy}.xlsx`);
  };

  return (
    <div className="tracking-mhe-page">
      {loading && <Loading />}

      {/* 1. SECCIÓN SUPERIOR: TÍTULO + TARJETAS KPI */}
      <div className="top-summary-grid">
        <section className="hero-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
            <span className="module-pill" style={{ marginBottom: 0 }}>MÓDULO OPERATIVO</span>
            <IndicadorEnVivo estado={estadoRealtime} />
          </div>
          <h1>Tracking MHE</h1>
          <p>Consulte, filtre, exporte y gestione las inspecciones diarias de equipos de manipulación.</p>
        </section>

        <section className="kpi-container-card">
          <button
            type="button"
            className={`kpi-blue-box kpi-filtro ${filtroKpi === 'mias' ? 'is-active' : ''}`}
            aria-pressed={filtroKpi === 'mias'}
            onClick={() => alternarFiltroKpi('mias')}
            title={filtroKpi === 'mias' ? 'Quitar filtro' : 'Ver solo mis inspecciones'}
          >
            <span className="kpi-box-title">MIS INSPECCIONES</span>
            <strong className="kpi-box-value">{misRegistrosCount}</strong>
            {filtroKpi === 'mias' && <span className="kpi-box-chip">Filtrando ✕</span>}
          </button>
          <button
            type="button"
            className={`kpi-blue-box kpi-filtro ${filtroKpi === 'por_validar' ? 'is-active' : ''}`}
            aria-pressed={filtroKpi === 'por_validar'}
            onClick={() => alternarFiltroKpi('por_validar')}
            title={filtroKpi === 'por_validar' ? 'Quitar filtro' : 'Ver solo inspecciones por validar'}
          >
            <span className="kpi-box-title">POR VALIDAR (MHE)</span>
            <strong className="kpi-box-value">{porValidarCount}</strong>
            {filtroKpi === 'por_validar' && <span className="kpi-box-chip">Filtrando ✕</span>}
          </button>
        </section>
      </div>

      {/* 2. SECCIÓN MEDIA: FILTROS Y BOTONES DE ACCIÓN */}
      <section className="filters-card">
        <div className="filters-grid">
          <div className="filter-group filter-buscar">
            <label>Buscar</label>
            <input
              type="text"
              placeholder="Buscar serie, operador, área, categoría, estado..."
              value={filtrosForm.buscar}
              onChange={(e) => setFiltrosForm({ ...filtrosForm, buscar: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && handleAplicarFiltros()}
            />
          </div>

          <div className="filter-group filter-categoria">
            <label>Categoría</label>
            <select
              value={filtrosForm.categoria}
              onChange={(e) => setFiltrosForm({ ...filtrosForm, categoria: e.target.value })}
            >
              <option value="Todos">Todos</option>
              {listaCategorias.map((cat) => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>
          </div>

          <div className="filter-group">
            <label>Estado MHE</label>
            <select
              value={filtrosForm.estado}
              onChange={(e) => setFiltrosForm({ ...filtrosForm, estado: e.target.value })}
            >
              <option value="Todos">Todos</option>
              <option value="PENDIENTE DE ENVÍO">PENDIENTE DE ENVÍO</option>
              <option value="PENDIENTE DE REVISIÓN">PENDIENTE DE REVISIÓN</option>
              <option value="APROBADO">APROBADO</option>
              <option value="OPERATIVO">OPERATIVO</option>
              <option value="OBSERVADO">OBSERVADO</option>
              <option value="INOPERATIVO">INOPERATIVO</option>
            </select>
          </div>

          <div className="filter-group">
            <label>Área</label>
            <select
              value={filtrosForm.area}
              onChange={(e) => setFiltrosForm({ ...filtrosForm, area: e.target.value })}
            >
              <option value="Todas">Todas</option>
              {listaAreas.map((ar) => (
                <option key={ar} value={ar}>{ar}</option>
              ))}
            </select>
          </div>

          <div className="filter-group mobile-hidden-filter">
            <label>Fecha ini</label>
            <input
              type="date"
              value={filtrosForm.fechaIni}
              onChange={(e) => setFiltrosForm({ ...filtrosForm, fechaIni: e.target.value })}
            />
          </div>

          <div className="filter-group mobile-hidden-filter">
            <label>Fecha fin</label>
            <input
              type="date"
              value={filtrosForm.fechaFin}
              onChange={(e) => setFiltrosForm({ ...filtrosForm, fechaFin: e.target.value })}
            />
          </div>
        </div>

        <div className="filters-actions-row">
          <button
            type="button"
            className="btn-action-primary"
            onClick={() => navigate('/mhe/mhe_evaluar')}
          >
            <FaPlus />
            <span>Evaluar</span>
          </button>

          <button
            type="button"
            className="btn-action-primary"
            onClick={handleAplicarFiltros}
          >
            <FaSearch />
            <span>Buscar</span>
          </button>

          <button
            type="button"
            className="btn-action-secondary"
            onClick={handleLimpiarFiltros}
          >
            <FaUndo />
            <span>Limpiar</span>
          </button>

          {esSuperAdminOSupervisor && (
            <button
              type="button"
              className="btn-action-secondary"
              onClick={() => setVerCobertura(true)}
              title="Equipos con y sin checklist por día"
            >
              <FaClipboardCheck />
              <span>Checklist</span>
            </button>
          )}
        </div>
      </section>

      {inspAEliminar && esSuperAdmin && (
        <EliminarInspeccionModal
          inspeccion={inspAEliminar}
          formatearFecha={formatearFecha}
          onCancelar={() => setInspAEliminar(null)}
          onConfirmar={handleEliminarConfirmado}
        />
      )}

      {inspHorometro && esSuperAdmin && (
        <CorregirHorometrosModal
          inspeccion={inspHorometro}
          inspecciones={inspecciones}
          itemsContador={itemsContadorDe(inspHorometro)}
          formatearFecha={formatearFecha}
          onCancelar={() => setInspHorometro(null)}
          onConfirmar={handleHorometrosConfirmados}
        />
      )}

      {verCobertura && esSuperAdminOSupervisor && (
        <CoberturaChecklist inspecciones={inspecciones} onClose={() => setVerCobertura(false)} />
      )}

      {/* 3. SECCIÓN INFERIOR: PAGINACIÓN, EXPORTAR Y TABLA */}
      <section className="table-section-card">
        <div className="table-topbar">
          <span className="records-counter">
            Mostrando <strong>{inspeccionesPaginadas.length}</strong> registros de <strong>{inspeccionesFiltradas.length}</strong>
          </span>

          <div className="pagination-controls">
            <button
              type="button"
              className="page-nav-btn"
              disabled={paginaActual <= 1}
              onClick={() => setPaginaActual((prev) => Math.max(1, prev - 1))}
            >
              <FaChevronLeft className="nav-chevron" />
              <span>Anterior</span>
            </button>

            <span className="page-indicator">
              Página {paginaActual} de {totalPaginas}
            </span>

            <button
              type="button"
              className="page-nav-btn"
              disabled={paginaActual >= totalPaginas}
              onClick={() => setPaginaActual((prev) => Math.min(totalPaginas, prev + 1))}
            >
              <span>Siguiente</span>
              <FaChevronRight className="nav-chevron" />
            </button>
          </div>

          <button
            type="button"
            className="btn-exportar-excel"
            onClick={handleExportarExcel}
            disabled={!puedeExportar}
            title={
              puedeExportar
                ? "Exportar a Excel (.xlsx)"
                : "Solo habilitado para Superadmin y Supervisor"
            }
          >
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
                <th style={{ textAlign: 'center', width: '40px' }}>N°</th>
                <th>Fecha y Hora</th>
                <th>Área</th>
                <th>Estado Proceso</th>
                <th>Categoría Equipo</th>
                <th>Equipo (Serie)</th>
                <th>Versión</th>
                <th>Estado MHE</th>
                <th>Estado Personal</th>
                <th>Registrado Por</th>
                <th>Aprobado Por</th>
                <th>Revisado El</th>
                <th style={{ textAlign: 'center' }}>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {inspeccionesPaginadas.length === 0 ? (
                <tr>
                  <td colSpan="12" style={{ textAlign: 'center', padding: '28px', color: '#64748b' }}>
                    No se encontraron inspecciones con los filtros seleccionados.
                  </td>
                </tr>
              ) : (
                inspeccionesPaginadas.map((insp, index) => {
                  const yaAprobado = insp.estado_proceso === 'APROBADO';
                  const esFilaInoperativa = String(insp.estado_mhe || '').toUpperCase().trim() === 'INOPERATIVO';
                  const equipoYaFueHabilitado = verificarEquipoYaHabilitado(insp);
                  
                  // Verificamos si esta fila es la inspección más reciente de esa serie
                  const claveSerie = String(
                    insp.equipo_id || insp.equipos?.id || insp.equipos?.serie || ''
                  ).trim().toUpperCase();
                  const esUltimaDeSerie =
                    Boolean(claveSerie) && ultimaInspeccionPorSerie[claveSerie]?.id === insp.id;

                  // Solo requiere habilitación (color naranja) si es la última de su serie, salió INOPERATIVO y no ha sido habilitado
                  const requiereHabilitacion =
                    esUltimaDeSerie && esFilaInoperativa && !equipoYaFueHabilitado;

                  const numeroFila = indiceInicio + index + 1;

                  return (
                    <tr key={insp.id}>
                      <td style={{ textAlign: 'center', fontWeight: 'bold', color: '#475569' }}>
                        {numeroFila}
                      </td>

                      <td>{formatearFecha(insp.fecha_hora)}</td>

                      <td>{insp.areas?.nombre || insp.area?.nombre || '-'}</td>

                      <td>
                        <span className={`badge-estado ${getBadgeClass(insp.estado_proceso || 'PENDIENTE')}`}>
                          {insp.estado_proceso || 'PENDIENTE'}
                        </span>
                      </td>

                      <td>{insp.equipos?.categorias_equipos?.nombre || 'N/A'}</td>

                      <td style={{ fontWeight: '800', color: '#0f172a' }}>
                        <SerieEquipoTooltip
                          insp={insp}
                          itemsBateria={itemsPorCategoria[String(insp.equipos?.categoria_id)]?.BATERIA}
                          itemsContador={itemsPorCategoria[String(insp.equipos?.categoria_id)]?.CONTADOR}
                        />
                      </td>

                      {/* <--  VERSIÓN --> */}
                      <td style={{ textAlign: 'center', fontWeight: '600', color: '#475569' }}>
                        {insp.equipos?.categorias_equipos?.version 
                          ? `v. ${insp.equipos.categorias_equipos.version}` 
                          : '-'}
                      </td>

                      <td>
                        <span className={`badge-estado ${getBadgeClass(insp.estado_mhe)}`}>
                          {insp.estado_mhe}
                        </span>
                      </td>

                      <td>
                        {(() => {
                          const estadoTexto = obtenerEstadoPersonal(insp.estado_personal);
                          const esApto = estadoTexto === 'APTO';
                          const esObservado = estadoTexto === 'OBSERVADO';
                          
                          let clasePill = 'no-apto';
                          if (esApto) clasePill = 'apto';
                          else if (esObservado) clasePill = 'observado';

                          return (
                            <span className={`estado-personal-pill ${clasePill}`}>
                              {estadoTexto}
                            </span>
                          );
                        })()}
                      </td>

                      <td>
                        {insp.registrado_por_nombre || '-'}
                        {insp.actualizado_por_nombre && (
                          <div
                            style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}
                            title={`Editado por ${insp.actualizado_por_nombre} el ${formatearFecha(insp.actualizado_el)}`}
                          >
                            Editado por {insp.actualizado_por_nombre} · {formatearFecha(insp.actualizado_el)}
                          </div>
                        )}
                      </td>

                      <td>{obtenerNombreAprobador(insp)}</td>

                      <td>{formatearFecha(insp.revisado_el)}</td>

                      {/* 11. Acciones */}
                      <td style={{ textAlign: 'center' }}>
                        <div className="acciones-cell">
                          {/* Botón Editar */}
                          <button
                            type="button"
                            className={`btn-tabla-editar ${!esSuperAdminOSupervisor ? 'disabled-by-role' : ''}`}
                            onClick={() => {
                              if (!esSuperAdminOSupervisor) {
                                return alert("No tienes permisos para editar. Solo Supervisor y Superadmin.");
                              }
                              handleEditar(insp);
                            }}
                            title={
                              esSuperAdminOSupervisor
                                ? "Editar inspección"
                                : "No autorizado: Solo Supervisor y Superadmin pueden editar"
                            }
                          >
                            <FaEdit />
                          </button>

                          {/* Botón Aprobar */}
                          <button
                            type="button"
                            className={`btn-tabla-aprobar ${yaAprobado ? 'is-approved' : ''} ${!esAdminSupervisorSuperAdmin ? 'disabled-by-role' : ''}`}
                            onClick={() => {
                              if (!esAdminSupervisorSuperAdmin) {
                                return alert("No tienes permisos para aprobar. Solo Admin, Supervisor y Superadmin.");
                              }
                              handleAprobar(insp);
                            }}
                            disabled={yaAprobado}
                            title={
                              yaAprobado
                                ? "Inspección aprobada"
                                : esAdminSupervisorSuperAdmin
                                ? "Aprobar inspección"
                                : "No autorizado: Solo Admin, Supervisor y Superadmin pueden aprobar"
                            }
                          >
                            <FaCheck />
                          </button>

                          {/* Botón Habilitar Equipo (Siempre visible, solo naranja cuando se requiere en la última serie) */}
                          <button
                            type="button"
                            className={`btn-tabla-habilitar ${
                              requiereHabilitacion
                                ? puedeHabilitarEquipo
                                  ? 'requiere-habilitacion'
                                  : 'requiere-habilitacion disabled-by-role'
                                : 'no-requerido'
                            }`}
                            disabled={!requiereHabilitacion}
                            onClick={() => {
                              if (!requiereHabilitacion) return;
                              if (!puedeHabilitarEquipo) {
                                return alert(
                                  "No tienes permisos para pasar el equipo a Operativo. Acción exclusiva para el área QHSE y rol Superadmin."
                                );
                              }
                              handleHabilitarEquipo(insp);
                            }}
                            title={
                              !requiereHabilitacion
                                ? "No requiere habilitación"
                                : puedeHabilitarEquipo
                                ? "Habilitar equipo (Pasar a Operativo)"
                                : "No autorizado: Exclusivo para área QHSE y Superadmin"
                            }
                          >
                            <FaWrench />
                          </button>

                          {/* Botón Corregir horómetros (solo SUPERADMIN, equipos con horómetro) */}
                          {esSuperAdmin && itemsContadorDe(insp).length > 0 && (
                            <button
                              type="button"
                              className="btn-tabla-horometro"
                              onClick={() => setInspHorometro(insp)}
                              disabled={String(insp.id).startsWith('local_')}
                              title="Corregir horómetro (este checklist y los siguientes del equipo)"
                              aria-label={`Corregir horómetro del equipo ${insp.equipos?.serie || ''}`}
                            >
                              <FaTachometerAlt />
                            </button>
                          )}

                          {/* Botón Eliminar (solo SUPERADMIN) */}
                          {esSuperAdmin && (
                            <button
                              type="button"
                              className="btn-tabla-eliminar"
                              onClick={() => setInspAEliminar(insp)}
                              title="Eliminar inspección (registrada por error)"
                              aria-label={`Eliminar inspección del equipo ${insp.equipos?.serie || ''}`}
                            >
                              <FaTrashAlt />
                            </button>
                          )}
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
    </div>
  );
}

// Envoltorio: los estilos de este módulo solo aplican dentro de este div
export default function TrackingMHE(props) {
  return (
    <div className="hco-scope hco-tracking-mhe">
      <TrackingMHEContenido {...props} />
    </div>
  );
}
