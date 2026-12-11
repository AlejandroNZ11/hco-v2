import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FaSearch } from 'react-icons/fa';
import { obtenerConteoItems, texto, formatearFechaHora, mensajeError, etiquetasConteo } from '../../services/retailService';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import IndicadorEnVivo from '../../components/IndicadorEnVivo';

const ACTIVO_SEG = 120; // sin registrar por más de 2 min → desconectado

/** Supervisión del conteo en tiempo real: un bloque por auditor con sus últimas líneas. */
export default function RetailEnVivo({ cliente, predi }) {
  const et = etiquetasConteo(predi);
  const [filas, setFilas] = useState(null);
  const [error, setError] = useState(null);
  const [buscar, setBuscar] = useState('');
  const [ahora, setAhora] = useState(() => Date.now());
  const timer = useRef(null);

  const recargar = useCallback(async () => {
    try {
      setFilas(await obtenerConteoItems(cliente.id));
      setError(null);
    } catch (e) {
      setError(mensajeError(e));
    }
  }, [cliente.id]);

  // Varios cambios seguidos (escaneo rápido) → una sola recarga
  const programar = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(recargar, 700);
  };

  const estadoRt = useSupabaseRealtime(
    'retail_conteo_items',
    (c) => {
      const fila = c.nuevo || c.anterior;
      if (!fila?.client_id || fila.client_id === cliente.id) programar();
    },
    { onReconectar: recargar },
  );

  useEffect(() => {
    recargar();
    // Respaldo si el tiempo real se cae, y refresco del "hace cuánto"
    const id = setInterval(() => {
      setAhora(Date.now());
      if (document.visibilityState === 'visible' && estadoRt !== 'en_vivo') recargar();
    }, 15000);
    return () => {
      clearInterval(id);
      clearTimeout(timer.current);
    };
  }, [recargar, estadoRt]);

  const grupos = useMemo(() => {
    const q = buscar.trim().toUpperCase();
    const mapa = new Map();
    (filas || []).forEach((f) => {
      const k = f.auditor_id || f.auditor_nombre || '-';
      if (!mapa.has(k)) mapa.set(k, { nombre: f.auditor_nombre || 'Auditor', filas: [], ultimo: 0 });
      const g = mapa.get(k);
      g.filas.push(f);
      const t = new Date(f.fecha_actualiza || f.fecha_registra).getTime();
      if (Number.isFinite(t) && t > g.ultimo) g.ultimo = t;
    });
    return [...mapa.values()]
      .map((g) => ({
        ...g,
        coincide: !q || g.nombre.toUpperCase().includes(q),
        visibles: g.filas.filter((f) => !q || g.nombre.toUpperCase().includes(q) || [f.tienda, f.bulto, f.ean].some((x) => texto(x).toUpperCase().includes(q))),
      }))
      .filter((g) => g.visibles.length)
      .sort((a, b) => b.ultimo - a.ultimo);
  }, [filas, buscar]);

  const total = (filas || []).length;
  const unicos = new Set((filas || []).map((f) => texto(predi ? f.tienda : f.bulto).toUpperCase()).filter(Boolean)).size;

  return (
    <>
      <div className="cc-card">
        <div className="cc-acciones" style={{ alignItems: 'center' }}>
          <IndicadorEnVivo estado={estadoRt} />
          <div className="cc-kpis" style={{ padding: 0 }}>
            <div className="cc-kpi" style={{ background: '#eff6ff', color: '#1d4ed8' }}><span>Auditores</span><strong>{grupos.length}</strong></div>
            <div className="cc-kpi" style={{ background: '#f0fdf4', color: '#15803d' }}><span>Líneas</span><strong>{total}</strong></div>
            <div className="cc-kpi" style={{ background: '#fef3c7', color: '#92400e' }}><span>{et.unicos}</span><strong>{unicos}</strong></div>
          </div>
        </div>
        <div className="cc-buscador" style={{ marginTop: 8 }}>
          <FaSearch color="#64748b" />
          <input value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder={`Filtrar por auditor, ${et.tienda}, ${et.bulto} o EAN…`} />
        </div>
      </div>

      {error && <div className="cc-aviso error">{error}</div>}
      {filas === null && <div className="cc-aviso info">Cargando conteo en vivo…</div>}
      {filas && !grupos.length && <div className="cc-aviso info">Aún no hay registros de conteo.</div>}

      {grupos.map((g) => {
        const activo = ahora - g.ultimo < ACTIVO_SEG * 1000;
        const ultimas = g.visibles.slice(-50).reverse();
        return (
          <div key={g.nombre} className="rt-vivo-bloque">
            <div className="rt-vivo-cab">
              <span className={`rt-punto ${activo ? 'on' : ''}`} title={activo ? 'Registrando ahora' : 'Sin actividad reciente'} />
              <b>{g.nombre}</b>
              <span className="cc-pill">{g.filas.length} líneas</span>
              <span className="cc-sub">Último registro: {g.ultimo ? formatearFechaHora(g.ultimo) : '-'}</span>
            </div>
            <div className="cc-tabla-wrap">
              <table className="cc-tabla">
                <thead><tr><th>{et[et.primero]}</th><th>{et[et.segundo]}</th><th>EAN</th><th>Cant.</th><th>Hora</th></tr></thead>
                <tbody>
                  {ultimas.map((f) => (
                    <tr key={f.id}>
                      <td>{f[et.primero] || ''}</td><td>{f[et.segundo] || ''}</td><td><b>{f.ean}</b></td><td>{f.cantidad ?? 1}</td>
                      <td className="cc-gris">{formatearFechaHora(f.fecha_actualiza || f.fecha_registra)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </>
  );
}
