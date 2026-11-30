import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { localDb } from '../../services/localDb';
import { obtenerFechaCortaLima } from '../../services/sugerenciasService';
import './cobertura_checklist.css';

/** Día (YYYY-MM-DD) de la inspección: fecha_hora se guarda en hora local de Lima. */
const diaDe = (fechaHora) => (fechaHora ? String(fechaHora).replace(' ', 'T').slice(0, 10) : '');
const horaDe = (fechaHora) => (fechaHora ? String(fechaHora).replace('T', ' ').slice(11, 16) : '');

const esEquipoInactivo = (eq) =>
  eq?.activo === false || String(eq?.estado || '').toLowerCase().includes('inactiv');

const FILTROS = [
  { id: 'todos', label: 'Todos' },
  { id: 'pendiente', label: 'Sin checklist' },
  { id: 'realizado', label: 'Realizados' },
];

/**
 * Cobertura diaria de checklists MHE / PIV: qué equipos se inspeccionaron en un día y cuáles no.
 * Solo la abren Supervisor y Superadmin (lo controla tracking_mhe).
 *
 * @param {Array} inspecciones - lista de leerInspeccionesLocales() (ya cargada en Tracking)
 * @param {Function} onClose
 */
export default function CoberturaChecklist({ inspecciones, onClose }) {
  const hoy = obtenerFechaCortaLima();
  const [fecha, setFecha] = useState(hoy);
  const [filtro, setFiltro] = useState('todos');
  const [busqueda, setBusqueda] = useState('');
  const [categoria, setCategoria] = useState('');

  const equipos = useLiveQuery(() => localDb.equipos.toArray(), [], []);
  const categorias = useLiveQuery(() => localDb.categorias_equipos.toArray(), [], []);

  const filas = useMemo(() => {
    const catMap = Object.fromEntries(categorias.map((c) => [String(c.id), c.nombre]));

    // Inspecciones del día por equipo (la más reciente primero: la lista ya viene ordenada desc)
    const delDia = new Map();
    for (const insp of inspecciones) {
      if (diaDe(insp.fecha_hora) !== fecha) continue;
      const k = String(insp.equipo_id);
      if (!delDia.has(k)) delDia.set(k, []);
      delDia.get(k).push(insp);
    }

    return equipos
      .filter((eq) => !esEquipoInactivo(eq))
      .map((eq) => {
        const insps = delDia.get(String(eq.id)) || [];
        const ultima = insps[0] || null;
        const inoperativo = String(eq.estado_operativo || '').toUpperCase().trim() === 'INOPERATIVO';
        return {
          id: eq.id,
          serie: eq.serie || '-',
          categoria: catMap[String(eq.categoria_id)] || 'Sin categoría',
          realizado: insps.length > 0,
          cantidad: insps.length,
          hora: ultima ? horaDe(ultima.fecha_hora) : '',
          por: ultima?.registrado_por_nombre || '',
          estadoMhe: ultima?.estado_mhe || '',
          inoperativo,
        };
      })
      .sort((a, b) =>
        Number(a.realizado) - Number(b.realizado) ||
        a.categoria.localeCompare(b.categoria, 'es') ||
        String(a.serie).localeCompare(String(b.serie), 'es', { numeric: true })
      );
  }, [equipos, categorias, inspecciones, fecha]);

  const listaCategorias = useMemo(
    () => [...new Set(filas.map((f) => f.categoria))].sort((a, b) => a.localeCompare(b, 'es')),
    [filas]
  );

  const filasCategoria = categoria ? filas.filter((f) => f.categoria === categoria) : filas;
  const total = filasCategoria.length;
  const realizados = filasCategoria.filter((f) => f.realizado).length;
  const pendientes = total - realizados;
  const porcentaje = total ? Math.round((realizados / total) * 100) : 0;

  const q = busqueda.trim().toLowerCase();
  const visibles = filasCategoria.filter((f) => {
    if (filtro === 'pendiente' && f.realizado) return false;
    if (filtro === 'realizado' && !f.realizado) return false;
    if (q && !`${f.serie} ${f.categoria} ${f.por}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const moverDia = (dias) => {
    const [y, m, d] = fecha.split('-').map(Number);
    const nueva = new Date(Date.UTC(y, m - 1, d + dias)).toISOString().slice(0, 10);
    if (nueva <= hoy) setFecha(nueva);
  };

  // Bloquea el scroll de la página de fondo y permite cerrar con Escape
  useEffect(() => {
    const previo = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const alTeclear = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', alTeclear);
    return () => {
      document.body.style.overflow = previo;
      window.removeEventListener('keydown', alTeclear);
    };
  }, [onClose]);

  // Portal al <body>: así ningún contenedor del módulo (overflow / transform) recorta el modal
  return createPortal(
    <div className="cob-backdrop" onClick={onClose}>
      <div className="cob-modal" role="dialog" aria-modal="true" aria-labelledby="cob-titulo" onClick={(e) => e.stopPropagation()}>
        <header className="cob-header">
          <div>
            <h3 id="cob-titulo">Cobertura de checklist por día</h3>
            <p>Equipos con y sin checklist MHE / PIV en el día seleccionado.</p>
          </div>
          <button type="button" className="cob-cerrar" onClick={onClose} aria-label="Cerrar">×</button>
        </header>

        <div className="cob-controles">
          <div className="cob-fecha">
            <button type="button" onClick={() => moverDia(-1)} aria-label="Día anterior">‹</button>
            <input type="date" value={fecha} max={hoy} onChange={(e) => e.target.value && setFecha(e.target.value)} />
            <button type="button" onClick={() => moverDia(1)} disabled={fecha >= hoy} aria-label="Día siguiente">›</button>
            {fecha !== hoy && (
              <button type="button" className="cob-hoy" onClick={() => setFecha(hoy)}>Hoy</button>
            )}
          </div>
          <select value={categoria} onChange={(e) => setCategoria(e.target.value)} aria-label="Categoría">
            <option value="">Todas las categorías</option>
            {listaCategorias.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <input
            type="search"
            className="cob-buscar"
            placeholder="Buscar serie u operador…"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
          />
        </div>

        <div className="cob-resumen">
          <div className="cob-kpi">
            <span className="cob-kpi-num">{total}</span>
            <span className="cob-kpi-lbl">Equipos</span>
          </div>
          <div className="cob-kpi ok">
            <span className="cob-kpi-num">{realizados}</span>
            <span className="cob-kpi-lbl">Con checklist</span>
          </div>
          <div className="cob-kpi pend">
            <span className="cob-kpi-num">{pendientes}</span>
            <span className="cob-kpi-lbl">Sin checklist</span>
          </div>
          <div className="cob-kpi">
            <span className="cob-kpi-num">{porcentaje}%</span>
            <span className="cob-kpi-lbl">Cumplimiento</span>
            <span className="cob-barra"><span style={{ width: `${porcentaje}%` }} /></span>
          </div>
        </div>

        <div className="cob-tabs" role="tablist">
          {FILTROS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={filtro === f.id}
              className={filtro === f.id ? 'activo' : ''}
              onClick={() => setFiltro(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="cob-lista">
          {visibles.length === 0 ? (
            <div className="cob-vacio">No hay equipos para mostrar con estos filtros.</div>
          ) : (
            visibles.map((f) => (
              <div key={f.id} className={`cob-fila ${f.realizado ? 'ok' : 'pend'}`}>
                <span className="cob-punto" aria-hidden="true" />
                <div className="cob-cuerpo">
                  <div className="cob-linea">
                    <strong className="cob-serie">{f.serie}</strong>
                    {f.realizado ? (
                      <span className="cob-estado ok">✔ {f.hora}{f.cantidad > 1 ? ` (${f.cantidad})` : ''}</span>
                    ) : (
                      <span className="cob-estado pend">✖ Sin checklist</span>
                    )}
                  </div>
                  <div className="cob-linea cob-linea-sub">
                    <span className="cob-categoria">{f.categoria}</span>
                    {f.realizado && f.estadoMhe && (
                      <span className={`cob-mhe ${String(f.estadoMhe).toUpperCase()}`}>{f.estadoMhe}</span>
                    )}
                  </div>
                  {f.realizado && f.por && <div className="cob-por">👤 {f.por}</div>}
                  {!f.realizado && f.inoperativo && <div className="cob-por">Equipo INOPERATIVO (bloqueado)</div>}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
