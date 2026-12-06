import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FaEdit,
  FaEye,
  FaPlus,
  FaSearch,
  FaUndo,
  FaChevronLeft,
  FaChevronRight,
  FaCheckCircle,
  FaMapMarkedAlt,
  FaColumns,
} from 'react-icons/fa';
import * as XLSX from 'xlsx';
import { useLiveQuery } from 'dexie-react-hooks';

import Loading from '../../layouts/Loading';
import IndicadorEnVivo from '../../components/IndicadorEnVivo';
import { localDb } from '../../services/localDb';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import {
  obtenerAnomalias,
  obtenerCatalogosAnomalias,
  obtenerFechaCortaLima,
  registrarCambioRemotoAnomalia,
  estadoVisualAnomalia,
  fechaPlanVigente,
  numeroFechaVigente,
  puedeCerrarAnomalia,
  esRolAnalista,
  esSeguridad,
  esAreaBpe,
  normalizar,
  tipoTarjetaDesdeTexto,
  TIPOS_TARJETA,
  ESTADOS_ANOMALIA,
  ESTADO_PENDIENTE_ENVIO,
} from '../../services/anomaliasService';
import './trackinganomalias.css';

const ITEMS_POR_PAGINA = 40;
const KEY_FILTROS = 'hco_filtros_tracking_anomalias';

const FILTROS_VACIOS = {
  buscar: '',
  tipo: 'Todos',
  estado: 'Todos',
  zona: 'Todas',
  responsable: 'Todos',
  fechaIni: '',
  fechaFin: '',
};

function getStoredAuthUser() {
  const raw = localStorage.getItem('authUser') || sessionStorage.getItem('authUser');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

const leerFiltrosGuardados = () => {
  try {
    const raw = sessionStorage.getItem(KEY_FILTROS);
    return raw ? { ...FILTROS_VACIOS, ...JSON.parse(raw) } : FILTROS_VACIOS;
  } catch {
    return FILTROS_VACIOS;
  }
};

const claseEstado = (estado) => {
  const s = normalizar(estado);
  if (s.includes('envio')) return 'pendiente-envio';
  if (s === 'anomalia') return 'anomalia';
  if (s === 'en proceso') return 'en-proceso';
  if (s === 'futuro') return 'futuro';
  if (s === 'atrasado') return 'atrasado';
  if (s === 'cerrado') return 'cerrado';
  if (s === 'cancelado') return 'cancelado';
  return 'anomalia';
};

const claseTipo = (tipo) => {
  const t = tipoTarjetaDesdeTexto(tipo);
  if (t === 'SEGURIDAD') return 'seguridad';
  if (t === 'OPERACION') return 'operacion';
  if (t === 'MANTENIMIENTO') return 'mantenimiento';
  if (t === 'NO CONFORME') return 'no-conforme';
  return 'default';
};

const formatearFechaHora = (valor) => {
  if (!valor) return '-';
  const str = String(valor).replace('T', ' ').slice(0, 16);
  const [f, h] = str.split(' ');
  const p = f?.split('-');
  return p && p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}${h ? ' ' + h : ''}` : str;
};

const formatearFechaCorta = (valor) => {
  if (!valor) return '-';
  const p = String(valor).slice(0, 10).split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : valor;
};

function TrackingAnomaliasContenido() {
  const navigate = useNavigate();
  const [currentUser] = useState(() => getStoredAuthUser());
  const [loading, setLoading] = useState(true);
  const [areaUsuario, setAreaUsuario] = useState('');

  const anomaliasLocal = useLiveQuery(() => localDb.tarjetas_anomalias.toArray(), [], []);

  const esAnalista = esRolAnalista(currentUser);
  const esValidadorSeguridad = ['qhse', 'bpe'].includes(normalizar(areaUsuario));

  const [filtrosForm, setFiltrosForm] = useState(leerFiltrosGuardados);
  const [filtrosActivos, setFiltrosActivos] = useState(leerFiltrosGuardados);
  const [paginaActual, setPaginaActual] = useState(1);

  // Drag-to-scroll con el mouse
  const tableContainerRef = useRef(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragData = useRef({ startX: 0, scrollLeft: 0 });

  async function cargarTodo(mostrarLoader = true) {
    if (mostrarLoader && anomaliasLocal.length === 0) setLoading(true);
    try {
      const [, catalogos] = await Promise.all([obtenerAnomalias(), obtenerCatalogosAnomalias()]);
      const yo = (catalogos.empleados || []).find((e) => String(e.id) === String(currentUser?.id));
      const area = (catalogos.areas || []).find((a) => String(a.id) === String(yo?.area_id || currentUser?.area_id));
      setAreaUsuario(area?.nombre || currentUser?.area_nombre || currentUser?.area?.nombre || '');
    } catch (err) {
      console.error('Error cargando anomalías:', err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!currentUser) {
      navigate('/');
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial de datos al montar
    cargarTodo();
    const sync = () => cargarTodo(false);
    window.addEventListener('online', sync);
    window.addEventListener('hco-sync-completed', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('hco-sync-completed', sync);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try { sessionStorage.setItem(KEY_FILTROS, JSON.stringify(filtrosActivos)); } catch { /* sin storage */ }
  }, [filtrosActivos]);

  const estadoRealtime = useSupabaseRealtime('tarjetas_anomalias', registrarCambioRemotoAnomalia, {
    enabled: !!currentUser,
    onReconectar: () => cargarTodo(false),
  });

  // Lista con estado visual calculado una sola vez
  const anomalias = useMemo(() => {
    return anomaliasLocal
      .map((a) => ({ ...a, _estado: estadoVisualAnomalia(a), _tipo: tipoTarjetaDesdeTexto(a.tipo_tarjeta) }))
      .sort((a, b) => {
        if (a._estado === ESTADO_PENDIENTE_ENVIO && b._estado !== ESTADO_PENDIENTE_ENVIO) return -1;
        if (b._estado === ESTADO_PENDIENTE_ENVIO && a._estado !== ESTADO_PENDIENTE_ENVIO) return 1;
        return String(b.fecha_registro || '').localeCompare(String(a.fecha_registro || ''));
      });
  }, [anomaliasLocal]);

  const listaZonas = useMemo(
    () => [...new Set(anomalias.map((a) => a.zona_asignada).filter(Boolean))].sort(),
    [anomalias],
  );
  const listaResponsables = useMemo(
    () => [...new Set(anomalias.map((a) => a.responsable_cierre).filter(Boolean))].sort(),
    [anomalias],
  );

  // KPIs: "Asignadas a mí" solo cuenta al responsable de cierre
  const kpis = useMemo(() => {
    let asignadas = 0;
    let porAnalizar = 0;
    let atrasadas = 0;
    let segPorValidar = 0;
    for (const a of anomalias) {
      const activa = ['EN PROCESO', 'ATRASADO', 'FUTURO'].includes(a._estado);
      const esMia =
        (currentUser?.id && String(a.responsable_cierre_id) === String(currentUser.id)) ||
        (!a.responsable_cierre_id && normalizar(a.responsable_cierre) === normalizar(currentUser?.nombre));
      if (activa && esMia) asignadas++;
      if (a._estado === 'ANOMALIA') porAnalizar++;
      if (a._estado === 'ATRASADO') atrasadas++;
      if (esSeguridad(a) && normalizar(a.estado_seguridad) === 'por validar' && !['CERRADO', 'CANCELADO'].includes(a._estado)) segPorValidar++;
    }
    return { asignadas, porAnalizar, atrasadas, segPorValidar };
  }, [anomalias, currentUser]);

  const filtradas = useMemo(() => {
    const f = filtrosActivos;
    const q = normalizar(f.buscar);
    return anomalias.filter((a) => {
      if (f.tipo !== 'Todos' && a._tipo !== f.tipo) return false;
      if (f.estado !== 'Todos' && normalizar(a._estado) !== normalizar(f.estado)) return false;
      if (f.zona !== 'Todas' && normalizar(a.zona_asignada) !== normalizar(f.zona)) return false;
      if (f.responsable !== 'Todos' && normalizar(a.responsable_cierre) !== normalizar(f.responsable)) return false;
      const fecha = String(a.fecha_registro || '').slice(0, 10);
      if (f.fechaIni && fecha < f.fechaIni) return false;
      if (f.fechaFin && fecha > f.fechaFin) return false;
      if (q) {
        const texto = normalizar([
          a.id_anomalia, a._estado, a._tipo, a.usuario_registro, a.area_registro, a.zona_asignada,
          a.ubicacion, a.reason_code, a.descripcion, a.responsable_cierre, a.usuario_asignado, a.fuente,
        ].join(' '));
        if (!texto.includes(q)) return false;
      }
      return true;
    });
  }, [anomalias, filtrosActivos]);

  const totalPaginas = Math.max(1, Math.ceil(filtradas.length / ITEMS_POR_PAGINA));
  const pagina = Math.min(paginaActual, totalPaginas);
  const indiceInicio = (pagina - 1) * ITEMS_POR_PAGINA;
  const paginadas = filtradas.slice(indiceInicio, indiceInicio + ITEMS_POR_PAGINA);

  const aplicarFiltros = (nuevos = filtrosForm) => {
    setFiltrosActivos({ ...nuevos });
    setPaginaActual(1);
  };

  const cambiarFiltro = (campo, valor, inmediato = true) => {
    const nuevos = { ...filtrosForm, [campo]: valor };
    setFiltrosForm(nuevos);
    if (inmediato) aplicarFiltros(nuevos);
  };

  const limpiarFiltros = () => {
    setFiltrosForm(FILTROS_VACIOS);
    aplicarFiltros(FILTROS_VACIOS);
  };

  const filtrarPorKpi = (estado) => {
    const nuevos = { ...FILTROS_VACIOS, estado };
    setFiltrosForm(nuevos);
    aplicarFiltros(nuevos);
  };

  const verMisAsignadas = () => {
    const nuevos = { ...FILTROS_VACIOS, responsable: currentUser?.nombre || 'Todos' };
    setFiltrosForm(nuevos);
    aplicarFiltros(nuevos);
  };

  const abrir = (item, modo) => {
    const qs = new URLSearchParams({ id: item.id });
    if (modo) qs.set('modo', modo);
    navigate(`/anomalias/registro?${qs.toString()}`);
  };

  // Arrastre horizontal de la tabla
  const handleMouseDown = (e) => {
    if (e.target.closest('button')) return;
    const c = tableContainerRef.current;
    if (!c) return;
    setIsDragging(true);
    dragData.current = { startX: e.pageX - c.offsetLeft, scrollLeft: c.scrollLeft };
  };
  const handleMouseUpOrLeave = () => setIsDragging(false);
  const handleMouseMove = (e) => {
    if (!isDragging) return;
    e.preventDefault();
    const c = tableContainerRef.current;
    if (!c) return;
    c.scrollLeft = dragData.current.scrollLeft - (e.pageX - c.offsetLeft - dragData.current.startX) * 1.4;
  };

  const exportarExcel = () => {
    if (!esAnalista) return alert('No tienes permisos para exportar.');
    if (filtradas.length === 0) return alert('No hay registros para exportar.');

    const filas = filtradas.map((a, i) => ({
      'N°': i + 1,
      'ID Anomalía': a.id_anomalia || 'PENDIENTE',
      Estado: a._estado,
      'Estado Seguridad': esSeguridad(a) && a._estado !== 'CANCELADO' ? a.estado_seguridad || '' : '',
      Tipo: a._tipo,
      'Fecha Registro': formatearFechaHora(a.fecha_registro),
      'Registrado por': a.usuario_registro || '',
      'Área Registro': a.area_registro || '',
      'Jefe Directo': a.jefe_directo || '',
      'Reason Code': a.reason_code || '',
      'Descripción Reason': a.descripcion_reason || '',
      Fuente: a.fuente || '',
      Ubicación: a.ubicacion || '',
      Zona: a.zona_asignada || '',
      Descripción: a.descripcion || '',
      'Usuario Asignado (dueño zona)': a.usuario_asignado || '',
      'Área Responsable': a.area_responsable || '',
      'Responsable Cierre': a.responsable_cierre || '',
      'Nivel Riesgo': a.nivel_riesgo || '',
      'Empresa Responsable': a.empresa_responsable || '',
      'Fecha Planificada': formatearFechaCorta(a.fecha_planificada),
      '2ª Fecha Planificada': formatearFechaCorta(a.segunda_fecha_planificada),
      'Comentario 2ª Fecha': a.comentario_segunda_fecha_planificada || '',
      '3ª Fecha (Elevación)': formatearFechaCorta(a.tercera_fecha_planificada_elevacion),
      'Comentario 3ª Fecha': a.comentario_tercera_fecha_planificada_elevacion || '',
      'Fecha Cierre': formatearFechaHora(a.fecha_cierre),
      'Cerrado por': a.cerrado_por || '',
      'Fecha Cancelación': formatearFechaCorta(a.fecha_cancelacion),
      'Comentario Cancelación': a.comentario_cancelacion || '',
      'Foto Inicial': a._estado === ESTADO_PENDIENTE_ENVIO ? '' : a.foto_inicial || '',
      'Foto Cierre': a.foto_cierre || '',
      'Última Actualización': formatearFechaHora(a.fechahora_actualiza),
      'Actualizado por': a.usuario_actualiza || '',
    }));

    const ws = XLSX.utils.json_to_sheet(filas);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Anomalías');
    XLSX.writeFile(wb, `Tracking_Anomalias_${obtenerFechaCortaLima()}.xlsx`);
  };

  return (
    <div className="tracking-anomalias-page">
      {loading && <Loading />}

      {/* 1. TÍTULO + KPIs */}
      <div className="top-summary-grid">
        <section className="hero-card">
          <div className="hero-pills">
            <span className="module-pill">MÓDULO OPERATIVO</span>
            <IndicadorEnVivo estado={estadoRealtime} />
          </div>
          <h1>Tracking de Anomalías</h1>
          <p>Consulte, filtre, exporte y gestione las tarjetas de anomalías del almacén.</p>
        </section>

        <section className={`kpi-container-card ${esValidadorSeguridad ? 'kpi-4' : ''}`}>
          <button type="button" className="kpi-blue-box" onClick={verMisAsignadas} title="Ver mis asignadas">
            <span className="kpi-box-title">ASIGNADAS A MÍ</span>
            <strong className="kpi-box-value">{kpis.asignadas}</strong>
          </button>
          <button type="button" className="kpi-blue-box" onClick={() => filtrarPorKpi('ANOMALIA')} title="Ver anomalías sin analizar">
            <span className="kpi-box-title">POR ANALIZAR</span>
            <strong className="kpi-box-value">{kpis.porAnalizar}</strong>
          </button>
          <button type="button" className="kpi-blue-box kpi-red" onClick={() => filtrarPorKpi('ATRASADO')} title="Ver atrasadas">
            <span className="kpi-box-title">ATRASADAS</span>
            <strong className="kpi-box-value">{kpis.atrasadas}</strong>
          </button>
          {esValidadorSeguridad && (
            <div className="kpi-blue-box kpi-green">
              <span className="kpi-box-title">SEGURIDAD POR VALIDAR</span>
              <strong className="kpi-box-value">{kpis.segPorValidar}</strong>
            </div>
          )}
        </section>
      </div>

      {/* 2. FILTROS */}
      <section className="filters-card">
        <div className="filters-grid">
          <div className="filter-group filter-buscar">
            <label>Buscar</label>
            <input
              type="text"
              placeholder="ID, ubicación, zona, reason code, descripción..."
              value={filtrosForm.buscar}
              onChange={(e) => cambiarFiltro('buscar', e.target.value, false)}
              onKeyDown={(e) => e.key === 'Enter' && aplicarFiltros()}
            />
          </div>

          <div className="filter-group">
            <label>Tipo</label>
            <select value={filtrosForm.tipo} onChange={(e) => cambiarFiltro('tipo', e.target.value)}>
              <option value="Todos">Todos</option>
              {TIPOS_TARJETA.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>

          <div className="filter-group">
            <label>Estado</label>
            <select value={filtrosForm.estado} onChange={(e) => cambiarFiltro('estado', e.target.value)}>
              <option value="Todos">Todos</option>
              {ESTADOS_ANOMALIA.map((s) => <option key={s} value={s}>{s}</option>)}
              <option value={ESTADO_PENDIENTE_ENVIO}>{ESTADO_PENDIENTE_ENVIO}</option>
            </select>
          </div>

          <div className="filter-group mobile-hidden-filter">
            <label>Zona</label>
            <select value={filtrosForm.zona} onChange={(e) => cambiarFiltro('zona', e.target.value)}>
              <option value="Todas">Todas</option>
              {listaZonas.map((z) => <option key={z} value={z}>{z}</option>)}
            </select>
          </div>

          <div className="filter-group filter-responsable mobile-hidden-filter">
            <label>Responsable cierre</label>
            <select value={filtrosForm.responsable} onChange={(e) => cambiarFiltro('responsable', e.target.value)}>
              <option value="Todos">Todos</option>
              {listaResponsables.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>

          <div className="filter-group mobile-hidden-filter">
            <label>Fecha ini</label>
            <input type="date" value={filtrosForm.fechaIni} onChange={(e) => cambiarFiltro('fechaIni', e.target.value)} />
          </div>

          <div className="filter-group mobile-hidden-filter">
            <label>Fecha fin</label>
            <input type="date" value={filtrosForm.fechaFin} onChange={(e) => cambiarFiltro('fechaFin', e.target.value)} />
          </div>
        </div>

        <div className="filters-actions-row">
          <button type="button" className="btn-action-primary" onClick={() => navigate('/anomalias/registro')}>
            <FaPlus /> <span>Registrar</span>
          </button>
          <button type="button" className="btn-action-primary" onClick={() => aplicarFiltros()}>
            <FaSearch /> <span>Buscar</span>
          </button>
          <button type="button" className="btn-action-secondary" onClick={limpiarFiltros}>
            <FaUndo /> <span>Limpiar</span>
          </button>
          <button type="button" className="btn-action-primary" onClick={() => navigate('/anomalias/pizarra')}>
            <FaColumns /> <span>Pizarra</span>
          </button>
          {esAreaBpe(areaUsuario) && (
            <button type="button" className="btn-action-secondary" onClick={() => navigate('/anomalias/zonas')} title="Responsables de zona (solo BPE)">
              <FaMapMarkedAlt /> <span>Zonas</span>
            </button>
          )}
        </div>
      </section>

      {/* 3. TABLA */}
      <section className="table-section-card">
        <div className="table-topbar">
          <span className="records-counter">
            Mostrando <strong>{paginadas.length}</strong> registros de <strong>{filtradas.length}</strong>
          </span>

          <div className="pagination-controls">
            <button type="button" className="page-nav-btn" disabled={pagina <= 1} onClick={() => setPaginaActual(pagina - 1)}>
              <FaChevronLeft className="nav-chevron" /> <span>Anterior</span>
            </button>
            <span className="page-indicator">Página {pagina} de {totalPaginas}</span>
            <button type="button" className="page-nav-btn" disabled={pagina >= totalPaginas} onClick={() => setPaginaActual(pagina + 1)}>
              <span>Siguiente</span> <FaChevronRight className="nav-chevron" />
            </button>
          </div>

          <button
            type="button"
            className="btn-exportar-excel"
            onClick={exportarExcel}
            disabled={!esAnalista}
            title={esAnalista ? 'Exportar a Excel (.xlsx)' : 'Solo Admin / Supervisor / Superadmin'}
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
                <th style={{ width: 40 }}>N°</th>
                <th>ID ANOMALÍA</th>
                <th>ESTADO</th>
                <th>EST. SEGURIDAD</th>
                <th>TIPO</th>
                <th>FECHA REGISTRO</th>
                <th>REGISTRADO POR</th>
                <th>ZONA</th>
                <th>UBICACIÓN</th>
                <th>RESPONSABLE CIERRE</th>
                <th>DUEÑO DE ZONA</th>
                <th>FECHA PLAN</th>
                <th>ACCIONES</th>
              </tr>
            </thead>
            <tbody>
              {paginadas.length === 0 ? (
                <tr>
                  <td colSpan="13" className="empty-row">
                    No se encontraron anomalías con los filtros seleccionados.
                  </td>
                </tr>
              ) : (
                paginadas.map((a, idx) => {
                  const pendiente = a._estado === ESTADO_PENDIENTE_ENVIO;
                  const puedeCerrar = puedeCerrarAnomalia(a, currentUser);
                  const motivoNoCierre = (x) => {
                    if (x._estado === 'CERRADO') return 'Anomalía ya cerrada';
                    if (x._estado === 'CANCELADO') return 'Anomalía cancelada';
                    if (pendiente) return 'Pendiente de envío: se podrá cerrar cuando se sincronice';
                    if (x._estado !== 'EN PROCESO' && x._estado !== 'ATRASADO') return 'Se puede cerrar cuando esté EN PROCESO o ATRASADO';
                    return `Solo pueden cerrarla: ${[x.responsable_cierre, x.usuario_asignado, x.usuario_registro].filter(Boolean).join(', ') || 'el responsable'}`;
                  };
                  const nFecha = numeroFechaVigente(a);
                  return (
                    <tr key={a.id} className={pendiente ? 'fila-pendiente' : ''}>
                      <td className="cell-num">{indiceInicio + idx + 1}</td>
                      <td className="cell-id">{a.id_anomalia || 'PENDIENTE'}</td>
                      <td><span className={`badge-anomalia ${claseEstado(a._estado)}`}>{a._estado}</span></td>
                      <td>
                        {esSeguridad(a) && a.estado_seguridad && a._estado !== 'CANCELADO' ? (
                          <span className={`badge-seg ${normalizar(a.estado_seguridad) === 'validado' ? 'validado' : 'por-validar'}`}>
                            {a.estado_seguridad}
                          </span>
                        ) : '-'}
                      </td>
                      <td><span className={`type-pill ${claseTipo(a._tipo)}`}>{a._tipo || '-'}</span></td>
                      <td>{formatearFechaHora(a.fecha_registro)}</td>
                      <td>{a.usuario_registro || '-'}</td>
                      <td>{a.zona_asignada || '-'}</td>
                      <td>{a.ubicacion || '-'}</td>
                      <td>{a.responsable_cierre || '-'}</td>
                      <td>{a.usuario_asignado || '-'}</td>
                      <td>
                        {formatearFechaCorta(fechaPlanVigente(a))}
                        {nFecha > 1 && <span className={`fecha-n fecha-n-${nFecha}`}>{nFecha}ª</span>}
                      </td>
                      <td>
                        <div className="acciones-cell">
                          {/* Siempre visible: habilitado solo para quien puede cerrarla; si no, en gris con el motivo */}
                          <button
                            type="button"
                            className="btn-tabla-cerrar"
                            onClick={() => abrir(a, 'cierre')}
                            disabled={!puedeCerrar}
                            title={puedeCerrar ? 'Cerrar anomalía' : motivoNoCierre(a)}
                          >
                            <FaCheckCircle />
                          </button>
                          <button
                            type="button"
                            className="btn-tabla-editar"
                            onClick={() => abrir(a)}
                            title={esAnalista ? 'Analizar / editar anomalía' : 'Ver detalle'}
                          >
                            {esAnalista || (esValidadorSeguridad && esSeguridad(a)) ? <FaEdit /> : <FaEye />}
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
    </div>
  );
}

// Envoltorio: los estilos de este módulo solo aplican dentro de este div
export default function TrackingAnomalias(props) {
  return (
    <div className="hco-scope hco-tracking-anomalias">
      <TrackingAnomaliasContenido {...props} />
    </div>
  );
}
