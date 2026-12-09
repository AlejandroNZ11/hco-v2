import { useEffect, useMemo, useState } from 'react';
import { FaExclamationTriangle, FaTimes, FaMapMarkerAlt, FaSyncAlt } from 'react-icons/fa';
import { obtenerAnomalias, estadoVisualAnomalia, tipoTarjetaDesdeTexto } from '../../services/anomaliasService';
import { localDb } from '../../services/localDb';
import { claveProf, colorCalor, normalizarUbicacion, separarCodigo } from './almacenModelo';

// Actividad "Anomalías" del Almacén 3D: mapa de calor de las tarjetas de anomalías por ubicación.
// Lee las tarjetas (con copia local offline), las filtra y cuenta cuántas tiene cada ubicación.
// Las que no tienen ubicación o no existen en el almacén se cuentan aparte.

const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const TODOS = '';

const opciones = (lista, campo) =>
  [...new Set(lista.map((a) => (typeof campo === 'function' ? campo(a) : a[campo])).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b)));

const fechaTxt = (v) => (v ? String(v).slice(0, 10) : '');

export default function PanelAnomalias({ cfg, validas, onCalor, onEnfocar, onCerrar }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');
  const [f, setF] = useState(() => ({
    anio: String(new Date().getFullYear()), mes: TODOS, estado: TODOS, tipo: TODOS, riesgo: TODOS,
    areaReg: TODOS, persona: TODOS, areaResp: TODOS, fuente: TODOS, soloAbiertas: false,
  }));
  const [abierta, setAbierta] = useState(null); // ubicación con su detalle desplegado

  const preparar = (lista) =>
    (lista || []).map((a) => ({
      ...a,
      _anio: fechaTxt(a.fecha_registro).slice(0, 4),
      _mes: +fechaTxt(a.fecha_registro).slice(5, 7) || null,
      _estado: estadoVisualAnomalia(a),
      _tipo: tipoTarjetaDesdeTexto(a.tipo_tarjeta),
      _ubic: normalizarUbicacion(a.ubicacion),
    }));
  const cargar = () => {
    obtenerAnomalias()
      .then((lista) => setDatos(preparar(lista)))
      .then(() => setError(''))
      .catch((e) => setError(e.message || 'No se pudieron leer las anomalías.'));
  };
  useEffect(() => {
    // al instante con la copia guardada en el equipo; luego se actualiza con el servidor
    localDb.tarjetas_anomalias.toArray()
      .then((lista) => lista.length && setDatos((d) => d ?? preparar(lista)))
      .catch(() => {});
    cargar();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const lista = useMemo(() => datos || [], [datos]);

  // opciones de cada filtro (de todos los datos, para no quedarse sin opciones al filtrar)
  const op = useMemo(() => ({
    anios: opciones(lista, '_anio').sort().reverse(),
    estados: opciones(lista, '_estado'),
    tipos: opciones(lista, '_tipo'),
    riesgos: opciones(lista, 'nivel_riesgo'),
    areasReg: opciones(lista, 'area_registro'),
    personas: opciones(lista, 'usuario_registro'),
    areasResp: opciones(lista, 'area_responsable'),
    fuentes: opciones(lista, 'fuente'),
  }), [lista]);

  const pasa = (a, sinMes = false) =>
    (!f.anio || a._anio === f.anio)
    && (sinMes || !f.mes || a._mes === +f.mes)
    && (!f.estado || a._estado === f.estado)
    && (!f.soloAbiertas || !['CERRADO', 'CANCELADO'].includes(a._estado))
    && (!f.tipo || a._tipo === f.tipo)
    && (!f.riesgo || a.nivel_riesgo === f.riesgo)
    && (!f.areaReg || a.area_registro === f.areaReg)
    && (!f.persona || a.usuario_registro === f.persona)
    && (!f.areaResp || a.area_responsable === f.areaResp)
    && (!f.fuente || a.fuente === f.fuente);

  const filtradas = useMemo(() => lista.filter((a) => pasa(a)), [lista, f]); // eslint-disable-line react-hooks/exhaustive-deps
  // por mes del año elegido (sin el filtro de mes) para la barrita
  const porMes = useMemo(() => {
    const c = Array(12).fill(0);
    lista.forEach((a) => { if (a._mes && pasa(a, true)) c[a._mes - 1]++; });
    return c;
  }, [lista, f]); // eslint-disable-line react-hooks/exhaustive-deps

  const resumen = useMemo(() => {
    const porUbic = {};
    const porProf = {};
    let sinUbic = 0;
    let fuera = 0;
    filtradas.forEach((a) => {
      if (!a._ubic) { sinUbic++; return; }
      if (!validas.has(a._ubic)) { fuera++; return; }
      (porUbic[a._ubic] ||= []).push(a);
      const s = separarCodigo(a._ubic, cfg);
      if (s.prof != null) {
        const k = claveProf(s.rack, s.prof);
        porProf[k] = (porProf[k] || 0) + 1;
      }
    });
    const ranking = Object.entries(porUbic).sort((x, y) => y[1].length - x[1].length || x[0].localeCompare(y[0]));
    const max = ranking[0]?.[1].length || 0;
    const maxProf = Math.max(0, ...Object.values(porProf));
    const contar = (campo) => {
      const c = {};
      filtradas.forEach((a) => { const k = a[campo] || 'Sin dato'; c[k] = (c[k] || 0) + 1; });
      return Object.entries(c).sort((x, y) => y[1] - x[1]);
    };
    return { porUbic, porProf, ranking, max, maxProf, sinUbic, fuera, enMapa: filtradas.length - sinUbic - fuera, porTipo: contar('_tipo'), porArea: contar('area_responsable') };
  }, [filtradas, validas, cfg]);

  useEffect(() => {
    onCalor({
      ubic: Object.fromEntries(Object.entries(resumen.porUbic).map(([k, v]) => [k, v.length])),
      prof: resumen.porProf,
      max: resumen.max,
      maxProf: resumen.maxProf,
    });
  }, [resumen, onCalor]);
  useEffect(() => () => onCalor(null), [onCalor]);

  const maxMes = Math.max(1, ...porMes);
  const hayFiltros = f.mes || f.estado || f.tipo || f.riesgo || f.areaReg || f.persona || f.areaResp || f.fuente || f.soloAbiertas;
  const sel = (k, t, lst, fmt = (x) => x) => (
    <label>{t}
      <select value={f[k]} onChange={(e) => set(k, e.target.value)}>
        <option value={TODOS}>Todos</option>
        {lst.map((x) => <option key={x} value={x}>{fmt(x)}</option>)}
      </select>
    </label>
  );

  return (
    <aside className="alm-panel alm-anomalias">
      <div className="alm-panel-cab">
        <h3><FaExclamationTriangle /> Anomalías · {filtradas.length}</h3>
        <span>
          <button type="button" onClick={cargar} title="Actualizar"><FaSyncAlt /></button>
          <button type="button" onClick={onCerrar} title="Cerrar actividad"><FaTimes /></button>
        </span>
      </div>

      {datos === null && !error && <p className="alm-ayuda">Cargando tarjetas…</p>}
      {error && <p className="alm-sin-acceso">{error}</p>}

      <div className="alm-anom-filtros">
        <label>Año
          <select value={f.anio} onChange={(e) => set('anio', e.target.value)}>
            <option value={TODOS}>Todos</option>
            {op.anios.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
        <label>Mes
          <select value={f.mes} onChange={(e) => set('mes', e.target.value)}>
            <option value={TODOS}>Todos</option>
            {MESES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
        </label>
        {sel('estado', 'Estado', op.estados)}
        {sel('tipo', 'Tipo de tarjeta', op.tipos)}
        {sel('riesgo', 'Nivel de riesgo', op.riesgos)}
        {sel('fuente', 'Fuente', op.fuentes)}
        {sel('areaReg', 'Área que registra', op.areasReg)}
        {sel('persona', 'Persona que registra', op.personas)}
        {sel('areaResp', 'Área responsable', op.areasResp)}
        <label className="alm-check-linea">
          <input type="checkbox" checked={f.soloAbiertas} onChange={(e) => set('soloAbiertas', e.target.checked)} /> Solo abiertas
        </label>
        {hayFiltros && (
          <button type="button" className="alm-btn alm-btn-sec" onClick={() => setF((x) => ({ ...x, mes: TODOS, estado: TODOS, tipo: TODOS, riesgo: TODOS, areaReg: TODOS, persona: TODOS, areaResp: TODOS, fuente: TODOS, soloAbiertas: false }))}>
            Limpiar filtros
          </button>
        )}
      </div>

      {/* tarjetas por mes del año elegido; clic = filtrar ese mes */}
      <div className="alm-anom-meses" title="Tarjetas por mes (clic para filtrar)">
        {porMes.map((n, i) => (
          <button key={MESES[i]} type="button" className={+f.mes === i + 1 ? 'activo' : ''} onClick={() => set('mes', +f.mes === i + 1 ? TODOS : String(i + 1))}>
            <i style={{ height: `${(n / maxMes) * 100}%` }} />
            <small>{MESES[i][0]}</small>
            {n > 0 && <b>{n}</b>}
          </button>
        ))}
      </div>

      <div className="alm-anom-kpis">
        <span><b>{resumen.enMapa}</b> en el mapa</span>
        <span><b>{resumen.ranking.length}</b> ubicaciones</span>
        <span title="Tarjetas sin ubicación (oficinas, áreas comunes…)"><b>{resumen.sinUbic}</b> sin ubicación</span>
        {resumen.fuera > 0 && <span title="La ubicación no existe en la configuración del almacén"><b>{resumen.fuera}</b> fuera del mapa</span>}
      </div>

      {resumen.max > 0 && (
        <div className="alm-anom-leyenda">
          <span>1</span>
          <i style={{ background: `linear-gradient(90deg, ${colorCalor(1, 3)}, ${colorCalor(2, 3)}, ${colorCalor(3, 3)})` }} />
          <span>{resumen.max}</span>
        </div>
      )}

      {resumen.porTipo.length > 0 && (
        <div className="alm-anom-chips">
          {resumen.porTipo.map(([t, n]) => (
            <button key={t} type="button" className={f.tipo === t ? 'activo' : ''} onClick={() => set('tipo', f.tipo === t ? TODOS : t)}>{t} · {n}</button>
          ))}
        </div>
      )}

      <h4 className="alm-contadores-sub">Ubicaciones con más tarjetas</h4>
      {!resumen.ranking.length && datos !== null && <p className="alm-ayuda">No hay tarjetas con ubicación del almacén para estos filtros.</p>}
      <ul className="alm-anom-lista">
        {resumen.ranking.slice(0, 40).map(([cod, items]) => (
          <li key={cod}>
            <button type="button" className="alm-anom-fila" onClick={() => { onEnfocar(cod); setAbierta(abierta === cod ? null : cod); }} title="Ver en el mapa">
              <i style={{ background: colorCalor(items.length, resumen.max) }} />
              <span><FaMapMarkerAlt /> {cod}</span>
              <b>{items.length}</b>
            </button>
            {abierta === cod && (
              <ul className="alm-anom-detalle">
                {items.slice().sort((x, y) => String(y.fecha_registro).localeCompare(String(x.fecha_registro))).map((a) => (
                  <li key={a.id}>
                    <b>{a.id_anomalia || 'Sin código'}</b> · {fechaTxt(a.fecha_registro)} · {a._tipo || '—'} · <em>{a._estado}</em>
                    {a.descripcion && <small className="alm-anom-desc" title={a.descripcion}>{a.descripcion}</small>}
                    <small>{a.usuario_registro || ''}{a.area_responsable ? ` → ${a.area_responsable}` : ''}</small>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>

      {resumen.porArea.length > 0 && (
        <>
          <h4 className="alm-contadores-sub">Por área responsable</h4>
          <ul className="alm-anom-barras">
            {resumen.porArea.slice(0, 8).map(([a, n]) => (
              <li key={a} onClick={() => a !== 'Sin dato' && set('areaResp', f.areaResp === a ? TODOS : a)}>
                <span>{a}</span>
                <i style={{ width: `${(n / resumen.porArea[0][1]) * 100}%` }} />
                <b>{n}</b>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  );
}
