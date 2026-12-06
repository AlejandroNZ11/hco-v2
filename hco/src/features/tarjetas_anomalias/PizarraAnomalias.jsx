import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import Loading from '../../layouts/Loading';
import IndicadorEnVivo from '../../components/IndicadorEnVivo';
import { localDb } from '../../services/localDb';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import {
  obtenerAnomalias,
  obtenerCatalogosAnomalias,
  obtenerFechaCortaLima,
  obtenerFechaHoraLima,
  registrarCambioRemotoAnomalia,
  calcularEstadoAnomalia,
  tipoTarjetaDesdeTexto,
  TIPOS_TARJETA,
  normalizar,
} from '../../services/anomaliasService';
import './PizarraAnomalias.css';

/**
 * PIZARRA DE ANOMALÍAS (3M Lean Management System)
 * Matriz TIPO × ÁREA × ESTADO, igual que la Pizarra de Sugerencias. Lee las anomalías de Dexie
 * (useLiveQuery) y se mantiene al día en tiempo real.
 *   Estado: el mismo que usa el tracking (calcularEstadoAnomalia).
 *   Área: área responsable (asignada en el análisis); si aún no tiene, el área de quien registró.
 */

// Columnas de estado (orden de la pizarra física). `estado` = valor de calcularEstadoAnomalia.
const PIZARRA_ESTADOS = [
  { key: 'anomalia', estado: 'ANOMALIA', label: 'ANOMALÍA' },
  { key: 'enProceso', estado: 'EN PROCESO', label: 'EN PROCESO' },
  { key: 'concluido', estado: 'CERRADO', label: 'CERRADO' },
  { key: 'atrasado', estado: 'ATRASADO', label: 'ATRASADO' },
  { key: 'cancelado', estado: 'CANCELADO', label: 'CANCELADO' },
  { key: 'futuro', estado: 'FUTURO', label: 'FUTURO' },
];
const KEY_POR_ESTADO = Object.fromEntries(PIZARRA_ESTADOS.map((e) => [e.estado, e.key]));

const ETIQUETA_TIPO = {
  SEGURIDAD: 'SEGURIDAD',
  OPERACION: 'OPERACIÓN',
  MANTENIMIENTO: 'MANTENIMIENTO',
  'NO CONFORME': 'NO CONFORMIDAD',
};
const ORDEN_TIPOS = ['SEGURIDAD', 'OPERACION', 'MANTENIMIENTO', 'NO CONFORME'].filter((t) => TIPOS_TARJETA.includes(t));
const claseTipo = (tipo) => `tipo-${String(tipo).replace(/\s+/g, '-')}`;

const PIZARRA_AREAS_BASE = [
  'ALMACEN',
  'DISTRIBUCIÓN',
  'VAS',
  'OUTBOUND',
  'INBOUND',
  'LABELING',
  'WMS',
  'INVENTARIO',
  'CALIDAD',
  'LABORATORIO',
  'QHSE',
  'BPE',
  'OFICINA LOGISTICA',
  'RRHH',
];

const MESES_CONFIG = [
  { value: '01', label: 'Enero' },
  { value: '02', label: 'Febrero' },
  { value: '03', label: 'Marzo' },
  { value: '04', label: 'Abril' },
  { value: '05', label: 'Mayo' },
  { value: '06', label: 'Junio' },
  { value: '07', label: 'Julio' },
  { value: '08', label: 'Agosto' },
  { value: '09', label: 'Setiembre' },
  { value: '10', label: 'Octubre' },
  { value: '11', label: 'Noviembre' },
  { value: '12', label: 'Diciembre' },
];

const extraerAnioMes = (fechaTexto) => {
  const t = String(fechaTexto || '').trim();
  const mIso = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (mIso) return { year: mIso[1], month: mIso[2] };
  const mLatam = t.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (mLatam) return { year: mLatam[3], month: mLatam[2] };
  return { year: '', month: '' };
};

export default function PizarraAnomalias() {
  const navigate = useNavigate();
  const anomalias = useLiveQuery(() => localDb.tarjetas_anomalias.toArray(), [], []);

  const [catalogos, setCatalogos] = useState({ empleados: [], areas: [] });
  const [selectedYear, setSelectedYear] = useState('');
  const [selectedMonth, setSelectedMonth] = useState('');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [ultimaActualizacion, setUltimaActualizacion] = useState(() => obtenerFechaHoraLima());

  // Arrastrar la pizarra con la mano
  const boardWrapRef = useRef(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragData = useRef({ startX: 0, scrollLeft: 0 });

  const cargarDatos = useCallback(async () => {
    setErrorMsg('');
    try {
      const [, cats] = await Promise.all([obtenerAnomalias(), obtenerCatalogosAnomalias()]);
      setCatalogos(cats);
      setUltimaActualizacion(obtenerFechaHoraLima());
    } catch (err) {
      console.error('Error cargando pizarra de anomalías:', err);
      setErrorMsg(err?.message || 'No se pudo actualizar la pizarra.');
    } finally {
      setLoading(false);
    }
  }, []);

  // Tiempo real: la pizarra se actualiza sola cuando otros registran o mueven anomalías
  const estadoRealtime = useSupabaseRealtime('tarjetas_anomalias', registrarCambioRemotoAnomalia, {
    onReconectar: () => cargarDatos(),
  });

  useEffect(() => {
    const t = setTimeout(cargarDatos, 0);
    const sync = () => cargarDatos();
    window.addEventListener('online', sync);
    window.addEventListener('hco-sync-completed', sync);
    return () => {
      clearTimeout(t);
      window.removeEventListener('online', sync);
      window.removeEventListener('hco-sync-completed', sync);
    };
  }, [cargarDatos]);

  // Área de quien registró, para las anomalías antiguas sin área guardada
  const areaPorEmpleado = useMemo(() => {
    const areaNombre = new Map((catalogos.areas || []).map((a) => [String(a.id), a.nombre]));
    const m = new Map();
    (catalogos.empleados || []).forEach((e) => {
      const nombre = areaNombre.get(String(e.area_id));
      if (nombre) m.set(String(e.id), nombre);
    });
    return m;
  }, [catalogos]);

  const { yearsDisponibles, monthsDisponibles } = useMemo(() => {
    const yearsSet = new Set();
    const monthsSet = new Set();
    anomalias.forEach((item) => {
      const { year, month } = extraerAnioMes(item.fecha_registro);
      if (year) yearsSet.add(year);
      if (month && (!selectedYear || selectedYear === year)) monthsSet.add(month);
    });
    const filtrados = MESES_CONFIG.filter((m) => monthsSet.has(m.value));
    return {
      yearsDisponibles: [...yearsSet].sort((a, b) => Number(b) - Number(a)),
      monthsDisponibles: filtrados.length ? filtrados : MESES_CONFIG,
    };
  }, [anomalias, selectedYear]);

  const { tipos, areas, matrix, totalsByType, totalsByTypeStatus, totalGeneral } = useMemo(() => {
    const hoy = obtenerFechaCortaLima();
    const areasSet = new Set(PIZARRA_AREAS_BASE);
    const tiposSet = new Set(ORDEN_TIPOS);
    const mat = {};
    const porTipo = {};
    const porTipoEstado = {};
    let total = 0;

    anomalias.forEach((item) => {
      const { year, month } = extraerAnioMes(item.fecha_registro);
      if (selectedYear && year !== selectedYear) return;
      if (selectedMonth && month !== selectedMonth) return;

      const tipo = tipoTarjetaDesdeTexto(item.tipo_tarjeta) || 'SIN TIPO';
      const area = String(
        item.area_responsable || item.area_registro || areaPorEmpleado.get(String(item.usuario_registro_id)) || 'SIN AREA',
      ).trim().toUpperCase();
      const key = KEY_POR_ESTADO[calcularEstadoAnomalia(item, hoy)] || 'anomalia';

      tiposSet.add(tipo);
      areasSet.add(area);
      mat[tipo] ??= {};
      mat[tipo][area] ??= {};
      mat[tipo][area][key] = (mat[tipo][area][key] || 0) + 1;
      porTipo[tipo] = (porTipo[tipo] || 0) + 1;
      porTipoEstado[tipo] ??= {};
      porTipoEstado[tipo][key] = (porTipoEstado[tipo][key] || 0) + 1;
      total += 1;
    });

    const ordenBase = new Map(PIZARRA_AREAS_BASE.map((a, i) => [normalizar(a), i]));
    const pos = (a) => ordenBase.get(normalizar(a)) ?? 9999;
    const ordenTipo = (t) => (ORDEN_TIPOS.includes(t) ? ORDEN_TIPOS.indexOf(t) : 99);

    return {
      tipos: [...tiposSet].sort((a, b) => ordenTipo(a) - ordenTipo(b) || a.localeCompare(b)),
      areas: [...areasSet].sort((a, b) => pos(a) - pos(b) || a.localeCompare(b)),
      matrix: mat,
      totalsByType: porTipo,
      totalsByTypeStatus: porTipoEstado,
      totalGeneral: total,
    };
  }, [anomalias, areaPorEmpleado, selectedYear, selectedMonth]);

  const handleMouseDown = (e) => {
    const container = boardWrapRef.current;
    if (!container) return;
    setIsDragging(true);
    dragData.current.startX = e.pageX - container.offsetLeft;
    dragData.current.scrollLeft = container.scrollLeft;
  };
  const handleMouseUpOrLeave = () => setIsDragging(false);
  const handleMouseMove = (e) => {
    if (!isDragging) return;
    e.preventDefault();
    const container = boardWrapRef.current;
    if (!container) return;
    const x = e.pageX - container.offsetLeft;
    container.scrollLeft = dragData.current.scrollLeft - (x - dragData.current.startX) * 1.4;
  };

  return (
    <div className="pizarra-anomalias-wrapper">
      {loading && anomalias.length === 0 && <Loading />}

      <main className="pizarra-page">
        <section className="pizarra-banner">
          <div className="banner-small">3M Lean Management System</div>
          <h1>PIZARRA DE ANOMALÍAS</h1>
        </section>

        {/* BARRA ÚNICA: INFO + KPIS + FILTROS EN UNA SOLA FILA */}
        <section className="pizarra-control-row">
          <div className="toolbar-info">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
              <span className="page-chip">Dashboard operativo</span>
              <IndicadorEnVivo estado={estadoRealtime} />
            </div>
            <p id="pizarraStatus">{errorMsg || `Pizarra operativa: ${totalGeneral} anomalías.`}</p>
          </div>

          <div className="inline-kpis">
            <div className="inline-kpi-box">
              <small>Total anomalías</small>
              <strong>{totalGeneral}</strong>
            </div>
            <div className="inline-kpi-box">
              <small>Última actualización</small>
              <strong>{ultimaActualizacion}</strong>
            </div>
          </div>

          <div className="toolbar-actions">
            <label htmlFor="filterYear">
              Año
              <select id="filterYear" value={selectedYear} onChange={(e) => { setSelectedYear(e.target.value); setSelectedMonth(''); }}>
                <option value="">Todos</option>
                {yearsDisponibles.map((yr) => <option key={yr} value={yr}>{yr}</option>)}
              </select>
            </label>

            <label htmlFor="filterMonth">
              Mes
              <select id="filterMonth" value={selectedMonth} onChange={(e) => setSelectedMonth(e.target.value)}>
                <option value="">Todos</option>
                {monthsDisponibles.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </label>

            <button type="button" className="secondary-btn" onClick={() => navigate('/anomalias/tracking')}>
              Volver
            </button>
            <button type="button" className="primary-btn" onClick={() => { setLoading(true); cargarDatos(); }}>
              Actualizar
            </button>
          </div>
        </section>

        <section className="board-card">
          <div
            ref={boardWrapRef}
            className={`board-wrap ${isDragging ? 'dragging' : ''}`}
            onMouseDown={handleMouseDown}
            onMouseLeave={handleMouseUpOrLeave}
            onMouseUp={handleMouseUpOrLeave}
            onMouseMove={handleMouseMove}
          >
            <table className="board-table">
              <colgroup>
                <col className="col-year" />
                <col className="col-area" />
                {PIZARRA_ESTADOS.map((st) => (
                  <React.Fragment key={st.key}>
                    <col className="col-card" />
                    <col className="col-count" />
                  </React.Fragment>
                ))}
              </colgroup>

              <thead>
                <tr>
                  <th className="th-year">TIPO</th>
                  <th className="th-area">AREA</th>
                  {PIZARRA_ESTADOS.map((st) => (
                    <th key={st.key} className={`status-head status-${st.key}`} colSpan={2}>{st.label}</th>
                  ))}
                </tr>
              </thead>

              <tbody>
                {tipos.map((tipo) =>
                  areas.map((area, areaIdx) => (
                    <tr key={`${tipo}-${area}`} className={areaIdx === 0 ? 'grupo-inicio' : ''}>
                      {areaIdx === 0 && (
                        <td className={`type-cell ${claseTipo(tipo)}`} rowSpan={areas.length}>
                          <span>{ETIQUETA_TIPO[tipo] || tipo}</span>
                          <strong>{totalsByType[tipo] || 0}</strong>
                        </td>
                      )}

                      <td className="area-cell">{area}</td>

                      {PIZARRA_ESTADOS.map((st) => (
                        <React.Fragment key={`${tipo}-${area}-${st.key}`}>
                          {areaIdx === 0 && (
                            <td className="card-cell" rowSpan={areas.length}>
                              <div className={`mini-card mini-card-${st.key}`}>
                                <div className="mini-clip" />
                                <div className="mini-brand"><b>3M</b></div>
                                <div className={`mini-title ${claseTipo(tipo)}`}>
                                  {ETIQUETA_TIPO[tipo] || tipo}
                                  <br />
                                  ANOMALÍA
                                </div>
                                <div className="mini-state">{st.label}</div>
                                <div className="mini-total">{totalsByTypeStatus[tipo]?.[st.key] || 0}</div>
                                <div className="mini-caption">CANTIDAD</div>
                                <div className="mini-lines">
                                  <span />
                                  <span />
                                </div>
                                <div className="mini-footer" />
                              </div>
                            </td>
                          )}
                          <td className={`count-cell count-${st.key}`}>{matrix[tipo]?.[area]?.[st.key] || 0}</td>
                        </React.Fragment>
                      ))}
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
