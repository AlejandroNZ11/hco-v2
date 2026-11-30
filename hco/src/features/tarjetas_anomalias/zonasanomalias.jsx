import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaArrowLeft, FaEdit, FaSave, FaTimes, FaSearch } from 'react-icons/fa';

import Loading from '../../layouts/Loading';
import {
  obtenerCatalogosAnomalias,
  obtenerZonasAlmacen,
  guardarResponsablesZonas,
  esAreaBpe,
  normalizar,
} from '../../services/anomaliasService';
import './trackinganomalias.css';
import './zonasanomalias.css';

function getStoredAuthUser() {
  const raw = localStorage.getItem('authUser') || sessionStorage.getItem('authUser');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function ZonasAnomaliasContenido() {
  const navigate = useNavigate();
  const [currentUser] = useState(() => getStoredAuthUser());
  const [loading, setLoading] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState(null); // { tipo: 'ok'|'error'|'info', texto }

  const [zonas, setZonas] = useState([]);
  const [catalogos, setCatalogos] = useState({ empleados: [], areas: [], cargos: [] });
  const [areaUsuario, setAreaUsuario] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [borrador, setBorrador] = useState({}); // id_zonas -> id empleado elegido
  const [buscar, setBuscar] = useState('');

  const puedeEditar = esAreaBpe(areaUsuario);

  async function cargar() {
    setLoading(true);
    try {
      const [listaZonas, cat] = await Promise.all([obtenerZonasAlmacen(), obtenerCatalogosAnomalias()]);
      setZonas(listaZonas);
      setCatalogos(cat);
      const yo = (cat.empleados || []).find((e) => String(e.id) === String(currentUser?.id));
      const area = (cat.areas || []).find((a) => String(a.id) === String(yo?.area_id || currentUser?.area_id));
      setAreaUsuario(area?.nombre || currentUser?.area_nombre || currentUser?.area?.nombre || '');
    } catch (err) {
      console.error('Error cargando zonas:', err);
      setAviso({ tipo: 'error', texto: 'No se pudieron cargar las zonas. Revise su conexión.' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!currentUser) {
      navigate('/');
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const empleadoPorId = useMemo(
    () => new Map((catalogos.empleados || []).map((e) => [String(e.id), e])),
    [catalogos.empleados],
  );
  const nombreArea = (id) => (catalogos.areas || []).find((a) => String(a.id) === String(id))?.nombre || '';
  const nombreCargo = (id) => (catalogos.cargos || []).find((c) => String(c.id) === String(id))?.nombre || '';

  const empleadosActivos = useMemo(
    () => (catalogos.empleados || [])
      .filter((e) => e.nombre && !normalizar(e.estado).includes('inactivo'))
      .sort((a, b) => a.nombre.localeCompare(b.nombre)),
    [catalogos.empleados],
  );

  const empleadoDeZona = (z) =>
    empleadoPorId.get(String(z.id_personal_asignado)) ||
    (catalogos.empleados || []).find((e) => z.personal_asignado && normalizar(e.nombre) === normalizar(z.personal_asignado)) ||
    null;

  const filtradas = useMemo(() => {
    const q = normalizar(buscar);
    if (!q) return zonas;
    return zonas.filter((z) =>
      [z.zona_asignada, z.zona_fisica, z.personal_asignado].some((v) => normalizar(v).includes(q)),
    );
  }, [zonas, buscar]);

  const habilitarEdicion = () => {
    const inicial = {};
    zonas.forEach((z) => { inicial[z.id_zonas] = String(empleadoDeZona(z)?.id || z.id_personal_asignado || ''); });
    setBorrador(inicial);
    setEditMode(true);
    setAviso(null);
  };

  const cancelar = () => {
    setBorrador({});
    setEditMode(false);
  };

  const cambios = useMemo(() => {
    if (!editMode) return [];
    return zonas
      .filter((z) => {
        const nuevo = borrador[z.id_zonas];
        return nuevo && nuevo !== String(empleadoDeZona(z)?.id || z.id_personal_asignado || '');
      })
      .map((z) => {
        const emp = empleadoPorId.get(borrador[z.id_zonas]);
        return { id_zonas: z.id_zonas, id_personal_asignado: emp.id, personal_asignado: emp.nombre };
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editMode, borrador, zonas, empleadoPorId]);

  const guardar = async () => {
    if (!cambios.length) {
      setAviso({ tipo: 'info', texto: 'No hay cambios para guardar.' });
      return;
    }
    if (!navigator.onLine) {
      setAviso({ tipo: 'error', texto: 'Necesita conexión a internet para guardar los cambios de zonas.' });
      return;
    }
    setGuardando(true);
    try {
      await guardarResponsablesZonas(cambios);
      const porId = new Map(cambios.map((c) => [String(c.id_zonas), c]));
      setZonas((prev) => prev.map((z) => (porId.has(String(z.id_zonas)) ? { ...z, ...porId.get(String(z.id_zonas)) } : z)));
      setEditMode(false);
      setBorrador({});
      setAviso({
        tipo: 'ok',
        texto: `${cambios.length} zona(s) actualizada(s). Las nuevas anomalías de esas zonas se asignarán al nuevo responsable.`,
      });
    } catch (err) {
      console.error('Error guardando zonas:', err);
      setAviso({ tipo: 'error', texto: err.message || 'No se pudieron guardar los cambios.' });
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="tracking-anomalias-page zonas-page">
      {(loading || guardando) && <Loading />}

      <div className="top-summary-grid">
        <section className="hero-card">
          <div className="hero-pills">
            <span className="module-pill">MÓDULO OPERATIVO</span>
            {!loading && (
              <span className={`zonas-permiso ${puedeEditar ? 'ok' : ''}`}>
                {puedeEditar ? 'Edición habilitada (BPE)' : 'Solo lectura'}
              </span>
            )}
          </div>
          <h1>Zonas del almacén</h1>
          <p>Responsable de cada zona. Las anomalías nuevas se asignan automáticamente a este responsable.</p>
        </section>

        <section className="kpi-container-card zonas-kpis">
          <div className="kpi-blue-box">
            <span className="kpi-box-title">ZONAS</span>
            <strong className="kpi-box-value">{zonas.length}</strong>
          </div>
          <div className="kpi-blue-box kpi-red">
            <span className="kpi-box-title">SIN RESPONSABLE</span>
            <strong className="kpi-box-value">{zonas.filter((z) => !z.personal_asignado).length}</strong>
          </div>
        </section>
      </div>

      <section className="filters-card">
        <div className="zonas-filtros">
          <div className="filter-group zonas-buscar">
            <label>Buscar</label>
            <input
              type="text"
              placeholder="Zona, zona física o responsable..."
              value={buscar}
              onChange={(e) => setBuscar(e.target.value)}
            />
          </div>

          <div className="filters-actions-row">
            <button type="button" className="btn-action-secondary" onClick={() => navigate('/anomalias/tracking')}>
              <FaArrowLeft /> <span>Volver</span>
            </button>
            {puedeEditar && !editMode && (
              <button type="button" className="btn-action-primary" onClick={habilitarEdicion} disabled={loading}>
                <FaEdit /> <span>Habilitar edición</span>
              </button>
            )}
            {puedeEditar && editMode && (
              <>
                <button type="button" className="btn-zonas-guardar" onClick={guardar} disabled={guardando}>
                  <FaSave /> <span>Aceptar cambios{cambios.length ? ` (${cambios.length})` : ''}</span>
                </button>
                <button type="button" className="btn-zonas-cancelar" onClick={cancelar} disabled={guardando}>
                  <FaTimes /> <span>Cancelar</span>
                </button>
              </>
            )}
          </div>
        </div>

        {aviso && (
          <div className={`zonas-aviso ${aviso.tipo}`}>
            <span>{aviso.texto}</span>
            <button type="button" onClick={() => setAviso(null)} aria-label="Cerrar aviso"><FaTimes /></button>
          </div>
        )}
      </section>

      <section className="table-section-card">
        <div className="table-topbar">
          <span className="records-counter">
            <FaSearch style={{ marginRight: 6, opacity: 0.6 }} />
            <strong>{filtradas.length}</strong> zona(s) encontrada(s)
          </span>
        </div>

        <div className="table-container zonas-tabla">
          <table>
            <thead>
              <tr>
                <th style={{ width: 40 }}>N°</th>
                <th>ZONA ASIGNADA</th>
                <th>ZONA FÍSICA</th>
                <th>RESPONSABLE</th>
                <th>ÁREA</th>
                <th>CARGO</th>
                <th>DNI</th>
              </tr>
            </thead>
            <tbody>
              {!loading && filtradas.length === 0 && (
                <tr><td colSpan={7} className="empty-row">Sin resultados</td></tr>
              )}
              {filtradas.map((z, i) => {
                const idElegido = editMode ? borrador[z.id_zonas] : '';
                const emp = editMode ? empleadoPorId.get(idElegido) || null : empleadoDeZona(z);
                const cambiada = editMode && cambios.some((c) => c.id_zonas === z.id_zonas);
                return (
                  <tr key={z.id_zonas} className={cambiada ? 'zona-cambiada' : ''}>
                    <td className="cell-num zonas-td-num">{i + 1}</td>
                    <td className="cell-id zonas-td-zona" data-label="Zona">{z.zona_asignada}</td>
                    <td className="zonas-td-fisica" data-label="Zona física">{z.zona_fisica || '-'}</td>
                    <td className="zonas-col-responsable" data-label="Responsable">
                      {editMode ? (
                        <select
                          className="zonas-select"
                          value={idElegido || ''}
                          onChange={(e) => setBorrador((p) => ({ ...p, [z.id_zonas]: e.target.value }))}
                        >
                          <option value="">Seleccione una persona</option>
                          {idElegido && !empleadosActivos.some((x) => String(x.id) === idElegido) && emp && (
                            <option value={idElegido}>{emp.nombre} (inactivo)</option>
                          )}
                          {empleadosActivos.map((x) => (
                            <option key={x.id} value={String(x.id)}>{x.nombre}</option>
                          ))}
                        </select>
                      ) : (
                        z.personal_asignado || <span className="zonas-sin">Sin responsable</span>
                      )}
                    </td>
                    <td data-label="Área">{nombreArea(emp?.area_id) || '-'}</td>
                    <td data-label="Cargo">{nombreCargo(emp?.cargo_id) || '-'}</td>
                    <td data-label="DNI">{emp?.dni || '-'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default function ZonasAnomalias(props) {
  return (
    <div className="hco-scope hco-tracking-anomalias">
      <ZonasAnomaliasContenido {...props} />
    </div>
  );
}
