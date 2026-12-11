import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  FaArrowLeft, FaFileExcel, FaClipboardList, FaCogs, FaDownload, FaRedo, FaSyncAlt, FaBolt, FaChevronLeft, FaChevronRight,
} from 'react-icons/fa';
import { localDb } from '../../services/localDb';
import {
  obtenerUsuarioRetail, esPredistribuido, logoCliente, refrescarClientes, obtenerEstadoCliente, auditoresDelCliente,
  obtenerLogs, leerQueryRegular, leerQueryPredistribuido, cargarQuery, reporteLocal, obtenerReporte, procesarRegular,
  procesarPredistribuido, calcularKpis, planDe, diferenciaDe, guardarComentario, forzarN1, reiniciarCliente,
  descargarExcel, formatearFechaHora, mensajeError, asegurarAreaUsuario,
} from '../../services/retailService';
import { useNetwork } from '../../hooks/useNetwork';
import Loading from '../../layouts/Loading';
import '../conteo_ciclico/ciclico.css';
import './retail.css';

const RetailEditar = lazy(() => import('./RetailEditar.jsx'));
const RetailEnVivo = lazy(() => import('./RetailEnVivo.jsx'));

const POR_PAGINA = 100;
const v = (x) => (x === null || x === undefined || x === '' ? '-' : x);
const claseDif = (d) => (d === 0 ? 'rt-dif-cero' : d > 0 ? 'rt-dif-pos' : 'rt-dif-neg');

/** Celda de comentario: se guarda sola 0,8 s después de dejar de escribir. */
function CeldaComentario({ fila, campo, editable }) {
  const [valor, setValor] = useState(fila[campo] || '');
  const timer = useRef(null);
  useEffect(() => setValor(fila[campo] || ''), [fila, campo]);
  if (!editable) return <td className="izq">{fila[campo] || ''}</td>;
  return (
    <td>
      <input
        className="rt-input-celda"
        value={valor}
        placeholder="Comentario…"
        onChange={(e) => {
          const nuevo = e.target.value;
          setValor(nuevo);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => guardarComentario(fila.id, campo, nuevo.trim()).catch((err) => alert(mensajeError(err))), 800);
        }}
      />
    </td>
  );
}

export default function RetailAuditoria() {
  const { codigo } = useParams();
  const navigate = useNavigate();
  const online = useNetwork();
  const usuario = obtenerUsuarioRetail();
  const inputQuery = useRef(null);

  const cliente = useLiveQuery(() => localDb.retail_clientes.where('codigo').equals(codigo).first(), [codigo]);
  const predi = esPredistribuido(cliente);
  const estado = cliente?.estado || {};

  const [reporte, setReporte] = useState(null);
  const [auditores, setAuditores] = useState([]);
  const [logs, setLogs] = useState([]);
  const [ocupado, setOcupado] = useState(null); // texto del Loading
  const [aviso, setAviso] = useState(null);
  const [tab, setTab] = useState('reporte');
  const [filtro, setFiltro] = useState({ prioridad: false, dif: null });
  const [pagina, setPagina] = useState(1);
  const claveDescarga = cliente ? `retail_descargado_${cliente.id}` : '';
  const [descargado, setDescargado] = useState(false);
  const [, setAreaLista] = useState(false);

  useEffect(() => {
    asegurarAreaUsuario().then((nueva) => nueva && setAreaLista(true)).catch(() => {});
  }, []);

  useEffect(() => {
    if (claveDescarga) setDescargado(sessionStorage.getItem(claveDescarga) === '1');
  }, [claveDescarga]);

  // Si se entró por enlace directo y el cliente aún no está en el equipo
  useEffect(() => {
    if (cliente === undefined) return;
    if (cliente === null) refrescarClientes();
  }, [cliente]);

  const recargar = useCallback(async () => {
    if (!cliente) return;
    setReporte(await reporteLocal(cliente.id, predi)); // al instante desde el equipo
    if (!navigator.onLine) return;
    try {
      const [, rep, aud] = await Promise.all([obtenerEstadoCliente(cliente.id), obtenerReporte(cliente.id, predi), auditoresDelCliente(cliente.id)]);
      setReporte(rep);
      setAuditores(aud);
      if (usuario.comentaSiempre) setLogs((await obtenerLogs(cliente.id)) || []);
    } catch (err) {
      setAviso({ tipo: 'warn', texto: `No se pudo actualizar: ${mensajeError(err)}. Mostrando lo guardado en el equipo.` });
    }
  }, [cliente?.id, predi]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    recargar();
  }, [recargar]);

  const kpis = useMemo(() => calcularKpis(reporte || [], predi), [reporte, predi]);

  const filtrado = useMemo(() => {
    let r = reporte || [];
    if (filtro.prioridad) r = r.filter((x) => x.condicion === 'PRIORIDAD AUDITAR');
    if (filtro.dif === 'faltante') r = r.filter((x) => diferenciaDe(x, predi) < 0);
    if (filtro.dif === 'sobrante') r = r.filter((x) => diferenciaDe(x, predi) > 0);
    return r;
  }, [reporte, filtro, predi]);
  const hay = useMemo(() => {
    const r = reporte || [];
    return {
      faltantes: r.some((x) => diferenciaDe(x, predi) < 0),
      sobrantes: r.some((x) => diferenciaDe(x, predi) > 0),
      prioridad: r.some((x) => x.condicion === 'PRIORIDAD AUDITAR'),
    };
  }, [reporte, predi]);

  useEffect(() => setPagina(1), [filtro, reporte]);
  const paginas = Math.max(1, Math.ceil(filtrado.length / POR_PAGINA));
  const visibles = filtrado.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

  if (cliente === undefined || (cliente === null && online)) return <Loading texto="Abriendo cliente..." />;
  if (cliente === null) {
    return (
      <div className="hco-scope hco-ciclico hco-retail">
        <div className="cc-page">
          <div className="cc-aviso error">Este cliente no está guardado en el equipo. Ábrelo una vez con internet.</div>
          <button type="button" className="cc-btn secundario" onClick={() => navigate('/retail')}><FaArrowLeft /> Volver</button>
        </div>
      </div>
    );
  }

  // ---------- Acciones ----------
  const conCarga = async (texto, fn) => {
    setOcupado(texto);
    try {
      await fn();
    } catch (err) {
      alert(mensajeError(err));
    } finally {
      setOcupado(null);
    }
  };

  const elegirQuery = () => {
    if (estado.query_cargado && !window.confirm('Ya existe un QUERY cargado para este cliente. Si continúa, los datos actuales (QUERY y reporte) se reemplazarán por la nueva carga.')) return;
    inputQuery.current?.click();
  };

  const subirQuery = (e) => {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    conCarga('Cargando QUERY...', async () => {
      const items = predi ? await leerQueryPredistribuido(archivo) : await leerQueryRegular(archivo);
      if (!items.length) throw new Error(predi ? 'El archivo no contiene registros válidos (LPN y SN).' : 'El archivo no contiene registros válidos (columnas A a E).');
      const res = await cargarQuery(cliente.id, archivo.name, items);
      sessionStorage.removeItem(claveDescarga);
      setDescargado(false);
      setFiltro({ prioridad: false, dif: null });
      await recargar();
      setAviso({ tipo: 'ok', texto: `QUERY cargado: ${res?.filas ?? items.length} registros${predi ? ' únicos (agrupados por LPN y SN)' : ''}.` });
    });
  };

  const procesar = () =>
    conCarga('Procesando auditoría...', async () => {
      const r = predi ? await procesarPredistribuido(cliente, reporte || []) : await procesarRegular(cliente);
      setReporte(r.reporte);
      sessionStorage.removeItem(claveDescarga);
      setDescargado(false);
      await recargar();
      const alertas = r.intrusos + r.cruces + r.sobrantes;
      setAviso(
        alertas
          ? { tipo: 'warn', texto: `Cruce terminado (${r.conteo} registros de conteo), pero hay ${r.intrusos} códigos intrusos${predi ? `, ${r.cruces} cruces LPN/EAN que no coinciden` : ''} y ${r.sobrantes} sobrantes. Revíselos en "Editar datos".` }
          : { tipo: 'ok', texto: `Reporte cruzado con éxito (${r.conteo} registros de conteo) sin sobrantes ni intrusos.` },
      );
    });

  const descargar = () =>
    conCarga('Generando Excel...', async () => {
      if (!reporte?.length) throw new Error("Primero debe PROCESAR para generar el reporte.");
      await descargarExcel(cliente, reporte, predi);
      sessionStorage.setItem(claveDescarga, '1');
      setDescargado(true);
    });

  const reiniciar = () => {
    if (reporte?.length && !descargado) {
      alert("Por seguridad, descargue el reporte (DESCARGAR) antes de reiniciar el ciclo.");
      return;
    }
    if (!window.confirm('¿Reiniciar el ciclo de auditoría?\n\nSe eliminarán TODOS los datos de QUERY, CONTEO y REPORTE de este cliente. El ciclo empieza desde cero.')) return;
    conCarga('Reiniciando cliente...', async () => {
      await reiniciarCliente(cliente.id);
      sessionStorage.removeItem(claveDescarga);
      setDescargado(false);
      setReporte([]);
      await recargar();
      setAviso({ tipo: 'ok', texto: 'Se limpió toda la data del cliente.' });
    });
  };

  const aplicarN1 = () => {
    if (!window.confirm("Toda la columna 'UM Min' pasará a N1 y se recalcularán Plan y Diferencias (solo en pantalla y en el Excel).")) return;
    setReporte((r) => forzarN1(r || []));
  };

  const irConteo = () => {
    if (!estado.query_cargado) {
      alert('Primero debe existir un QUERY cargado para este cliente.');
      return;
    }
    navigate(`/retail/${encodeURIComponent(cliente.codigo)}/conteo`);
  };

  const puedeComentar = (dif) => dif !== 0 && (usuario.comentaSiempre || (usuario.puedeAuditar && !descargado));
  const campoComentario = predi ? 'comentario_2' : 'comentario';
  const ultimoLog = (accion) => logs.find((l) => l.accion === accion);
  const efect = kpis.efectividad;

  return (
    <div className="hco-scope hco-ciclico hco-retail">
      <div className="cc-page">
        {ocupado && <Loading texto={ocupado} />}
        <input ref={inputQuery} type="file" accept=".xlsx,.xls,.csv" hidden onChange={subirQuery} />

        {/* Cabecera */}
        <div className="cc-card rt-cab-cliente">
          <div className="rt-cabecera">
            <button type="button" className="cc-btn-icono" onClick={() => navigate('/retail')} title="Volver"><FaArrowLeft /></button>
            <img className="rt-logo" src={logoCliente(cliente.logo_url)} alt={cliente.nombre} onError={(e) => { e.currentTarget.src = '/img/logo.png'; }} />
            <div className="rt-cabecera-info">
              <div className="cc-pills">
                <span className="cc-pill">{predi ? 'PREDISTRIBUIDO' : 'REGULAR'}</span>
                {!online && <span className="cc-pill warn">SIN INTERNET</span>}
                {descargado && <span className="cc-pill ok">REPORTE DESCARGADO</span>}
              </div>
              <h1>{cliente.nombre}</h1>
            </div>
            <div className="cc-kpis">
              <div className="cc-kpi" style={{ background: '#eff6ff', color: '#1d4ed8' }}><span>Plan</span><strong>{kpis.plan}</strong><em className="cc-kpi-pct">ítems</em></div>
              <div className="cc-kpi" style={{ background: '#f0fdf4', color: '#15803d' }}><span>Real</span><strong>{kpis.real}</strong><em className="cc-kpi-pct">ítems</em></div>
              <div className="cc-kpi" style={{ background: efect < 60 ? '#fee2e2' : efect < 90 ? '#fef3c7' : '#dcfce7', color: efect < 60 ? '#b91c1c' : efect < 90 ? '#92400e' : '#15803d' }}>
                <span>Efectividad</span><strong>{efect.toFixed(1)}%</strong>
              </div>
            </div>
          </div>
        </div>

        {/* Línea de tiempo */}
        <div className="cc-card">
          <div className="rt-pasos">
            <div className={`rt-paso ${estado.query_cargado ? 'ok' : ''}`}>
              <span>1 · Query</span><b>{estado.query_cargado ? 'Cargado' : 'Pendiente'}</b>
              {ultimoLog('CARGA_QUERY') && <em>{ultimoLog('CARGA_QUERY').usuario} · {formatearFechaHora(ultimoLog('CARGA_QUERY').fecha)}</em>}
            </div>
            <div className={`rt-paso ${estado.conteo_cargado ? 'ok' : ''}`}>
              <span>2 · Conteo</span>
              <b>{estado.conteo_cargado ? 'Registrado' : 'Pendiente'}{Number(estado.conteos_guardados) > 0 ? ` · ${estado.conteos_guardados} auditor(es)` : ''}</b>
              {auditores.length > 0 && (
                <em title={auditores.map((a, i) => `${i + 1}. ${a.nombre} (${a.estado === 'CERRADO' ? 'finalizado' : 'contando'})`).join('\n')}>
                  {auditores.map((a) => `${a.nombre}${a.estado === 'CERRADO' ? ' ✓' : ' …'}`).join(' · ')}
                </em>
              )}
            </div>
            <div className={`rt-paso ${estado.puede_procesar ? 'ok' : ''}`}>
              <span>3 · Proceso</span><b>{estado.puede_procesar ? 'Disponible' : 'Bloqueado'}</b>
              {ultimoLog('PROCESAR') && <em>{ultimoLog('PROCESAR').usuario} · {formatearFechaHora(ultimoLog('PROCESAR').fecha)}</em>}
            </div>
          </div>
          <div className="cc-acciones" style={{ marginTop: 10 }}>
            {usuario.puedeCargarQuery && (
              <button type="button" className="cc-btn secundario" onClick={elegirQuery} disabled={!online}><FaFileExcel /> Cargar QUERY</button>
            )}
            {usuario.puedeAuditar && (
              <>
                <button type="button" className="cc-btn primario" onClick={irConteo}><FaClipboardList /> Registrar conteo</button>
                <button type="button" className="cc-btn verde" onClick={procesar} disabled={!estado.puede_procesar || !online}><FaCogs /> Procesar</button>
                <button type="button" className="cc-btn borde-gris" onClick={descargar} disabled={!reporte?.length || !online}><FaDownload /> Descargar</button>
                <button type="button" className="cc-btn borde-ambar" onClick={aplicarN1} disabled={!reporte?.length}>Forzar N1</button>
                <button type="button" className="cc-btn borde-rojo" onClick={reiniciar} disabled={!online}><FaRedo /> Reiniciar</button>
              </>
            )}
            <button type="button" className="cc-btn-icono" onClick={recargar} disabled={!online} title="Actualizar"><FaSyncAlt /></button>
          </div>
        </div>

        {aviso && (
          <div className={`cc-aviso ${aviso.tipo}`} onClick={() => setAviso(null)} title="Clic para cerrar">
            {aviso.texto}
          </div>
        )}

        {/* Pestañas */}
        <div className="cc-tabs">
          <button type="button" className={`cc-tab ${tab === 'reporte' ? 'activo' : ''}`} onClick={() => setTab('reporte')}>Reporte</button>
          {usuario.puedeAuditar && estado.query_cargado && (
            <button type="button" className={`cc-tab ${tab === 'editar' ? 'activo' : ''}`} onClick={() => setTab('editar')}>Editar datos</button>
          )}
          {usuario.puedeEnVivo && (
            <button type="button" className={`cc-tab ${tab === 'vivo' ? 'activo' : ''}`} onClick={() => setTab('vivo')}><FaBolt /> En vivo</button>
          )}
        </div>

        {tab === 'editar' && (
          <Suspense fallback={<Loading />}>
            <RetailEditar
              cliente={cliente}
              predi={predi}
              onGuardado={() => {
                setTab('reporte');
                procesar(); // igual que antes: guardar cambios vuelve a procesar
              }}
            />
          </Suspense>
        )}

        {tab === 'vivo' && (
          <Suspense fallback={<Loading />}>
            <RetailEnVivo cliente={cliente} predi={predi} />
          </Suspense>
        )}

        {tab === 'reporte' && (
          <div className="cc-card cc-tabla-card">
            <div className="cc-acciones" style={{ marginBottom: 8 }}>
              {predi && hay.prioridad && (
                <button type="button" className={`cc-btn ${filtro.prioridad ? 'ambar' : 'borde-ambar'}`} onClick={() => setFiltro((f) => ({ ...f, prioridad: !f.prioridad }))}>Prioridad auditar</button>
              )}
              {hay.faltantes && (
                <button type="button" className={`cc-btn ${filtro.dif === 'faltante' ? 'rojo' : 'borde-rojo'}`} onClick={() => setFiltro((f) => ({ ...f, dif: f.dif === 'faltante' ? null : 'faltante' }))}>Faltantes</button>
              )}
              {hay.sobrantes && (
                <button type="button" className={`cc-btn ${filtro.dif === 'sobrante' ? 'ambar' : 'borde-ambar'}`} onClick={() => setFiltro((f) => ({ ...f, dif: f.dif === 'sobrante' ? null : 'sobrante' }))}>Sobrantes</button>
              )}
              {(filtro.prioridad || filtro.dif) && (
                <button type="button" className="cc-btn borde-gris" onClick={() => setFiltro({ prioridad: false, dif: null })}>Quitar filtros</button>
              )}
            </div>

            <div className="cc-tabla-wrap">
              <table className="cc-tabla">
                <thead>
                  {predi ? (
                    <tr>
                      <th>LPN</th><th>SKU (SN)</th><th>Descripción</th><th>UM</th><th>Cant.</th><th>EAN13</th><th>V.E13</th><th>Inner</th><th>V.Inner</th>
                      <th>EAN14</th><th>V.E14</th><th>UM Min</th><th>Plan</th><th>Real</th><th>Paleta</th><th>Dif.</th><th>Comentario</th><th>Key</th><th>Condición</th>
                    </tr>
                  ) : (
                    <tr>
                      <th>N°</th><th></th><th>SKU</th><th>Descripción</th><th>UM</th><th>Cant.</th><th>EAN13</th><th>V.E13</th><th>Inner</th><th>V.Inner</th>
                      <th>EAN14</th><th>V.E14</th><th>UM Min</th><th>Plan</th><th>Real</th><th>Ubicación</th><th>Dif.</th><th>Comentario</th><th>Comentario 2</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {reporte === null && <tr><td colSpan={19} className="vacio">Cargando…</td></tr>}
                  {reporte && !reporte.length && <tr><td colSpan={19} className="vacio">Sin reporte procesado.</td></tr>}
                  {reporte?.length > 0 && !filtrado.length && <tr><td colSpan={19} className="vacio">No hay resultados para este filtro.</td></tr>}
                  {visibles.map((r) => {
                    const plan = planDe(r, predi);
                    const real = Number(r.real) || 0;
                    const dif = real - plan;
                    return predi ? (
                      <tr key={r.id}>
                        <td>{v(r.lpn)}</td><td><b>{v(r.sku)}</b></td><td className="izq">{v(r.descripcion)}</td><td>{v(r.um)}</td><td>{r.cantidad || 0}</td>
                        <td>{v(r.ean_13)}</td><td>{r.valor_ean_13 || ''}</td><td>{v(r.inner_code)}</td><td>{r.valor_inner || ''}</td>
                        <td>{v(r.ean_14)}</td><td>{r.valor_ean_14 || ''}</td><td><b>{r.um_min || 'N1'}</b></td>
                        <td>{plan > 0 ? plan : ''}</td><td>{real > 0 ? real : ''}</td>
                        <td className={r.paleta === 'LPN NO COINCIDE' ? 'rt-alerta' : ''}>{r.paleta || ''}</td>
                        <td className={claseDif(dif)}>{dif}</td>
                        <CeldaComentario fila={r} campo={campoComentario} editable={puedeComentar(dif)} />
                        <td>{r.key || ''}</td>
                        <td className={r.condicion === 'PRIORIDAD AUDITAR' ? 'rt-prioridad' : ''}>{r.condicion || ''}</td>
                      </tr>
                    ) : (
                      <tr key={r.id}>
                        <td>{v(r.nro)}</td><td>{v(r.columna_b)}</td><td><b>{v(r.sku)}</b></td><td className="izq">{v(r.descripcion)}</td><td>{v(r.um)}</td><td>{v(r.cantidad)}</td>
                        <td>{v(r.ean_13)}</td><td>{v(r.valor_ean_13)}</td><td>{v(r.inner_code)}</td><td>{v(r.valor_inner)}</td>
                        <td>{v(r.ean_14)}</td><td>{v(r.valor_ean_14)}</td><td><b>{r.um_min}</b></td>
                        <td>{plan > 0 ? plan : ''}</td><td>{real > 0 ? real : ''}</td><td>{v(r.ubicacion)}</td>
                        <td className={claseDif(dif)}>{dif}</td>
                        <CeldaComentario fila={r} campo={campoComentario} editable={puedeComentar(dif)} />
                        <td className="izq">{r.comentario_2 || ''}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {filtrado.length > POR_PAGINA && (
              <div className="cc-paginacion">
                <span className="cc-contador"><b>{filtrado.length}</b> filas</span>
                <div className="cc-pag-controles">
                  <button type="button" className="cc-btn cc-btn-pag" disabled={pagina <= 1} onClick={() => setPagina((p) => p - 1)}><FaChevronLeft /></button>
                  <span className="cc-pag-indicador">{pagina} / {paginas}</span>
                  <button type="button" className="cc-btn cc-btn-pag" disabled={pagina >= paginas} onClick={() => setPagina((p) => p + 1)}><FaChevronRight /></button>
                </div>
              </div>
            )}
          </div>
        )}

        {usuario.comentaSiempre && logs.length > 0 && (
          <div className="cc-card">
            <div className="cc-sub" style={{ fontWeight: 800, marginBottom: 6 }}>Historial del cliente</div>
            <div className="cc-tabla-wrap">
              <table className="cc-tabla">
                <thead><tr><th>Acción</th><th>Usuario</th><th>Fecha y hora</th></tr></thead>
                <tbody>
                  {logs.slice(0, 15).map((l, i) => (
                    <tr key={i}><td>{l.accion}</td><td className="izq">{l.usuario || '-'}</td><td>{formatearFechaHora(l.fecha)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
