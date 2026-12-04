import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaArrowLeft, FaSyncAlt, FaFileExport, FaFileExcel, FaFileDownload, FaCloudUploadAlt, FaTimes, FaTrashAlt, FaChevronLeft, FaChevronRight } from 'react-icons/fa';
import { obtenerUsuarioCiclico } from '../../services/ciclicoService';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import { escuchar, EVENTOS } from '../../services/eventBus';
import IndicadorEnVivo from '../../components/IndicadorEnVivo';
import {
  ESTADO_CONCILIACION,
  BODEGAS_AS400,
  diaLocal,
  diaCorto,
  lineasConciliacionWms,
  lineaConciliacion,
  ordenarLineas,
  enRango,
  stockAs400,
  conciliarAs400,
  analizarExcelAs400,
  validarFilasAs400,
  subirAs400,
  eliminarCargaAs400,
  descargarPlantillaAs400,
  exportarConciliacionWms,
  exportarConciliacionAs400,
  observacionAs400,
  mensajeErrorSql,
  formatearFechaHora,
} from '../../services/conciliacionService';
import { useNetwork } from '../../hooks/useNetwork';
import './ciclico.css';

const POR_PAGINA = 100;
const RESALTE_MS = 4000; // cuánto queda resaltada una fila que cambió en vivo
const horaCorta = (d) => (d ? d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
const MAX_PREVIA = 500;
const NOMBRE_CONTEO = { 1: '1er conteo', 2: '2do conteo', 3: '3er conteo' };
const fmt = (v) => (v === null || v === undefined || v === '' || Number.isNaN(v) ? '' : Number(v).toLocaleString('es-PE', { maximumFractionDigits: 3 }));
const fmtDif = (v) => (v === null ? '' : v > 0 ? `+${fmt(v)}` : fmt(v));
const colorDif = (v) => (v === null ? '#94a3b8' : v > 0 ? '#b45309' : v < 0 ? '#b91c1c' : '#15803d');

const ESTADO_FILA = {
  LISTA: { texto: 'Lista', clase: 'fila-lista', color: '#15803d', fondo: '#dcfce7' },
  INVALIDA: { texto: 'Inválida', clase: 'fila-invalida', color: '#92400e', fondo: '#fef3c7' },
  DUPLICADA: { texto: 'Duplicada', clase: 'fila-duplicada', color: '#374151', fondo: '#e5e7eb' },
};

function Estado({ estado }) {
  const e = ESTADO_CONCILIACION[estado];
  return <span className="cc-estado" style={{ color: e.color, background: e.fondo }}>{e.simbolo} {e.texto}</span>;
}

function Paginacion({ pag, total, setPagina, mostrando, de, nombre }) {
  return (
    <div className="cc-paginacion">
      <span className="cc-contador">Mostrando <b>{mostrando}</b> de <b>{de}</b> {nombre}</span>
      <span className="cc-pag-controles">
        <button type="button" className="cc-btn borde-gris cc-btn-pag" disabled={pag <= 1} onClick={() => setPagina(pag - 1)}><FaChevronLeft /></button>
        <span className="cc-pag-indicador">Página {pag} de {total}</span>
        <button type="button" className="cc-btn borde-gris cc-btn-pag" disabled={pag >= total} onClick={() => setPagina(pag + 1)}><FaChevronRight /></button>
      </span>
    </div>
  );
}

/** Recuadros de estado (Todas / Conforme / Faltante / Sobrante / Sin contar) con totales. */
function KpisEstado({ filas, filtro, setFiltro, etiquetaSin = 'Sin contar' }) {
  const c = { all: filas.length, ok: 0, fal: 0, sob: 0, sin: 0 };
  filas.forEach((f) => c[f.estado]++);
  const def = [
    ['all', 'Todas', '#0f4c81', '#e0ecf8'],
    ...['ok', 'fal', 'sob', 'sin'].map((k) => [k, k === 'sin' ? etiquetaSin : ESTADO_CONCILIACION[k].texto, ESTADO_CONCILIACION[k].color, ESTADO_CONCILIACION[k].fondo]),
  ];
  return (
    <section className="cc-card cc-kpis" style={{ marginBottom: 12 }}>
      {def.map(([k, t, color, fondo]) => (
        <div key={k} className={`cc-kpi ${filtro === k ? 'activo' : ''}`} style={{ color, background: fondo }} onClick={() => setFiltro(k)} role="button" tabIndex={0}>
          <span>{t}</span>
          <strong>{c[k]}</strong>
          <em className="cc-kpi-pct">{c.all ? Math.round((c[k] * 100) / c.all) : 0}%</em>
        </div>
      ))}
    </section>
  );
}

function Contenido() {
  const navigate = useNavigate();
  const online = useNetwork();
  const [usuario] = useState(obtenerUsuarioCiclico);
  const hoy = diaLocal(new Date());
  const [vista, setVista] = useState('WMS');
  const [rango, setRango] = useState({ ini: hoy, fin: hoy });
  const [texto, setTexto] = useState('');
  const [filtro, setFiltro] = useState('all');
  const [pagina, setPagina] = useState(1);
  const [lineas, setLineas] = useState(null);
  const [stock, setStock] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [ocupado, setOcupado] = useState('');
  const [aviso, setAviso] = useState(null);
  const [previa, setPrevia] = useState(null); // { archivo, filas, cargadas }
  const [filtroPrevia, setFiltroPrevia] = useState('TODAS');
  const [actualizado, setActualizado] = useState(null);
  const [recientes, setRecientes] = useState(() => new Map()); // clave de fila → momento del cambio
  const inputRef = useRef(null);
  const consulta = useRef(0);
  const fichasRef = useRef(new Map()); // load_code → ficha del rango (para filtrar eventos en vivo)
  const colaRef = useRef([]);
  const timerCola = useRef(null);
  const timerRecarga = useRef(null);
  const lineasRef = useRef(null);
  useEffect(() => {
    lineasRef.current = lineas;
  }, [lineas]);

  const cargar = useCallback(async ({ silencioso = false } = {}) => {
    if (!navigator.onLine || !rango.ini || !rango.fin) return;
    const id = ++consulta.current;
    if (!silencioso) setCargando(true);
    try {
      const [l, s] = await Promise.all([
        lineasConciliacionWms(rango.ini, rango.fin),
        stockAs400(rango.ini, rango.fin).catch((err) => {
          setAviso({ tipo: 'warn', texto: mensajeErrorSql(err) });
          return [];
        }),
      ]);
      if (id !== consulta.current) return; // llegó una consulta más nueva
      fichasRef.current = l.fichas;
      lineasRef.current = l.lineas; // los eventos en cola se aplican sobre la descarga nueva
      setLineas(l.lineas);
      setStock(s);
      setActualizado(new Date());
    } catch (err) {
      if (id === consulta.current) setAviso({ tipo: 'error', texto: err.message || 'No se pudo leer la conciliación.' });
    } finally {
      if (id === consulta.current) setCargando(false);
    }
  }, [rango.ini, rango.fin]);

  useEffect(() => {
    const t = setTimeout(cargar, 0);
    return () => clearTimeout(t);
  }, [cargar]);

  // ---------- En vivo ----------
  // Los conteos (ciclico_lineas) se aplican en memoria en lotes cada ~0,4 s: no se vuelve a
  // descargar nada. Fichas nuevas/eliminadas del rango y cargas AS400 sí recargan (con espera,
  // para juntar los cientos de eventos de una carga en una sola consulta).
  const recargarLuego = useCallback(() => {
    clearTimeout(timerRecarga.current);
    timerRecarga.current = setTimeout(() => cargar({ silencioso: true }), 1200);
  }, [cargar]);

  const aplicarCola = useCallback(() => {
    timerCola.current = null;
    const cola = colaRef.current;
    colaRef.current = [];
    if (!cola.length) return;
    const ahora = Date.now();
    const marcadas = [];
    const prev = lineasRef.current;
    if (!prev) return;
    const porUuid = new Map(prev.map((l) => [l.uuid, l]));
    let nuevas = false;
    cola.forEach((c) => {
      if (c.tipo === 'DELETE') {
        porUuid.delete(c.anterior?.uuid);
        return;
      }
      const ficha = fichasRef.current.get(c.nuevo.load_code);
      if (!ficha) return;
      const fila = lineaConciliacion(c.nuevo, ficha);
      const antes = porUuid.get(fila.uuid);
      if (!antes) nuevas = true;
      if (!antes || antes.conteo !== fila.conteo || antes.sistema !== fila.sistema) marcadas.push(fila);
      porUuid.set(fila.uuid, fila);
    });
    const lista = [...porUuid.values()];
    const final = nuevas ? ordenarLineas(lista) : lista;
    lineasRef.current = final;
    setLineas(final);
    setActualizado(new Date());
    if (marcadas.length) {
      setRecientes((m) => {
        const r = new Map(m);
        marcadas.forEach((f) => {
          r.set(f.uuid, ahora);
          r.set(`${f.dia}|${String(f.sku_code).toUpperCase()}`, ahora);
        });
        return r;
      });
    }
  }, []);

  const alCambiar = useCallback((cambio) => {
    if (cambio.tabla === 'ciclico_lineas') {
      const code = cambio.nuevo?.load_code || cambio.anterior?.load_code;
      // DELETE sin load_code (replica parcial): se aplica igual, solo quita si estaba
      if (code && !fichasRef.current.has(code)) return;
      colaRef.current.push(cambio);
      timerCola.current ??= setTimeout(aplicarCola, 400);
    } else if (cambio.tabla === 'ciclico_fichas') {
      // Solo importan fichas que entran o salen del rango (los cambios de estado vienen por las líneas)
      if (cambio.tipo === 'INSERT' && enRango(cambio.nuevo?.registry_date, rango.ini, rango.fin)) recargarLuego();
      if (cambio.tipo === 'DELETE' && fichasRef.current.has(cambio.anterior?.load_code)) recargarLuego();
    } else if (cambio.tabla === 'ciclico_as400') {
      const f = cambio.nuevo?.fecha_descarga;
      if (!f || (f >= rango.ini && f <= rango.fin)) recargarLuego();
    }
  }, [aplicarCola, recargarLuego, rango.ini, rango.fin]);

  const estadoRt = useSupabaseRealtime(['ciclico_fichas', 'ciclico_lineas', 'ciclico_as400'], alCambiar, {
    enabled: usuario.esAdmin,
    onReconectar: () => cargar({ silencioso: true }),
  });

  // Este equipo terminó de subir conteos hechos sin internet → recargar
  useEffect(() => escuchar(EVENTOS.SYNC_COMPLETADO, () => recargarLuego()), [recargarLuego]);

  useEffect(() => () => {
    clearTimeout(timerCola.current);
    clearTimeout(timerRecarga.current);
  }, []);

  // Quita el resaltado de las filas que cambiaron hace más de RESALTE_MS
  useEffect(() => {
    if (!recientes.size) return undefined;
    const t = setTimeout(() => {
      const limite = Date.now() - RESALTE_MS;
      setRecientes((m) => new Map([...m].filter(([, ts]) => ts > limite)));
    }, 1000);
    return () => clearTimeout(t);
  }, [recientes]);

  const cambiarRango = (campo, valor) => {
    setRango((r) => ({ ...r, [campo]: valor }));
    setPagina(1);
  };
  const cambiarVista = (v) => {
    setVista(v);
    setFiltro('all');
    setPagina(1);
  };

  const conciliacion = useMemo(() => (lineas && stock ? conciliarAs400(lineas, stock) : []), [lineas, stock]);

  // Cargas AS400 del rango (por fecha de descarga)
  const cargas = useMemo(() => {
    const m = new Map();
    (stock || []).forEach((s) => {
      const c = m.get(s.fecha_descarga) || { fecha: s.fecha_descarga, filas: 0, skus: new Set(), por: s.cargado_por_nombre, en: s.cargado_en };
      c.filas++;
      c.skus.add(s.sku_code);
      m.set(s.fecha_descarga, c);
    });
    return [...m.values()];
  }, [stock]);
  const diasSinAs400 = useMemo(() => {
    const conCarga = new Set(cargas.map((c) => c.fecha));
    return [...new Set((lineas || []).map((l) => l.dia))].filter((d) => !conCarga.has(d)).sort();
  }, [lineas, cargas]);

  const base = useMemo(() => (vista === 'WMS' ? lineas || [] : conciliacion), [vista, lineas, conciliacion]);
  const buscadas = useMemo(() => {
    const q = texto.trim().toLowerCase();
    if (!q) return base;
    return base.filter((f) => `${f.order_group || ''} ${f.ubic_code || ''} ${f.sku_code} ${f.sku_desc || ''} ${f.sku_lote || ''}`.toLowerCase().includes(q));
  }, [base, texto]);
  const filtradas = useMemo(() => (filtro === 'all' ? buscadas : buscadas.filter((f) => f.estado === filtro)), [buscadas, filtro]);
  const totalPaginas = Math.max(1, Math.ceil(filtradas.length / POR_PAGINA));
  const pag = Math.min(pagina, totalPaginas);
  const visibles = filtradas.slice((pag - 1) * POR_PAGINA, pag * POR_PAGINA);
  const varios = rango.ini !== rango.fin;

  const totales = useMemo(() => {
    const t = { sistema: 0, conteo: 0, dif: 0, difValor: 0, hayValor: false };
    filtradas.forEach((f) => {
      t.sistema += Number(vista === 'WMS' ? f.sistema || 0 : f.stock || 0);
      t.conteo += Number(f.conteo || 0);
      t.dif += Number(f.dif || 0);
      if (f.difValor !== null && f.difValor !== undefined) {
        t.difValor += f.difValor;
        t.hayValor = true;
      }
    });
    return t;
  }, [filtradas, vista]);

  // ---------- Carga del Excel AS400 ----------
  const conteoPrevia = useMemo(() => {
    const c = { TODAS: 0, LISTA: 0, INVALIDA: 0, DUPLICADA: 0, seleccionadas: 0, fechas: new Set() };
    (previa?.filas || []).forEach((f) => {
      c.TODAS++;
      c[f.status]++;
      if (f.seleccionada) c.seleccionadas++;
      if (f.status === 'LISTA') c.fechas.add(f.fecha);
    });
    return c;
  }, [previa]);
  // Fechas con stock ya cargado que el archivo va a reemplazar (solo las que siguen en el archivo)
  const reemplazos = useMemo(() => (previa?.cargadas || []).filter((c) => conteoPrevia.fechas.has(c.fecha)), [previa, conteoPrevia]);
  const filasPrevia = useMemo(
    () => (previa ? (filtroPrevia === 'TODAS' ? previa.filas : previa.filas.filter((f) => f.status === filtroPrevia)) : []),
    [previa, filtroPrevia],
  );

  const leerExcel = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setOcupado('Leyendo el archivo AS400…');
    setAviso(null);
    try {
      const { filas, cargadas } = await analizarExcelAs400(file);
      setPrevia({ archivo: file.name, filas, cargadas });
      const c = (s) => filas.filter((f) => f.status === s).length;
      setFiltroPrevia(c('INVALIDA') ? 'INVALIDA' : 'TODAS');
      setAviso({
        tipo: c('INVALIDA') || c('DUPLICADA') || cargadas.length ? 'warn' : 'ok',
        texto: `${file.name}: ${c('LISTA')} lista(s) · ${c('INVALIDA')} inválida(s) · ${c('DUPLICADA')} duplicada(s).` +
          (c('INVALIDA') ? ' Revise las inválidas: no se suben.' : '') +
          (cargadas.length ? ` Ya hay stock cargado del ${cargadas.map((x) => diaCorto(x.fecha)).join(', ')}: se reemplazará.` : ''),
      });
    } catch (err) {
      setAviso({ tipo: 'error', texto: mensajeErrorSql(err) });
    } finally {
      setOcupado('');
    }
  };

  const quitar = (cond, etiqueta) => {
    const quedan = previa.filas.filter((f) => !cond(f));
    const n = previa.filas.length - quedan.length;
    if (!n) return;
    setPrevia({ ...previa, filas: validarFilasAs400(quedan.map((f) => ({ ...f, seleccionada: false }))) });
    setAviso({ tipo: 'info', texto: `Se quitaron ${n} fila(s) ${etiqueta}.` });
  };
  const seleccionar = (uid, valor) => setPrevia((p) => ({ ...p, filas: p.filas.map((f) => (f.uid === uid ? { ...f, seleccionada: valor } : f)) }));
  const seleccionarVisibles = (valor) => {
    const ids = new Set(filasPrevia.slice(0, MAX_PREVIA).map((f) => f.uid));
    setPrevia((p) => ({ ...p, filas: p.filas.map((f) => (ids.has(f.uid) ? { ...f, seleccionada: valor } : f)) }));
  };

  const subir = async () => {
    const aSubir = previa.filas.filter((f) => f.status === 'LISTA');
    if (!aSubir.length) return;
    const fechas = [...conteoPrevia.fechas].sort().map(diaCorto).join(', ');
    let msg = `Se subirán ${aSubir.length} fila(s) de stock AS400 (fecha de descarga: ${fechas}).`;
    if (reemplazos.length) {
      msg += `\n\n⚠ REEMPLAZA lo cargado antes: ${reemplazos.map((x) => `${diaCorto(x.fecha)} (${x.filas} fila(s))`).join(', ')}.` +
        '\nSe borra todo lo de esa(s) fecha(s) y queda solo este archivo.';
    }
    if (conteoPrevia.INVALIDA || conteoPrevia.DUPLICADA) {
      msg += `\n\nNO se suben: ${conteoPrevia.INVALIDA} inválida(s), ${conteoPrevia.DUPLICADA} duplicada(s).`;
    }
    if (!window.confirm(msg)) return;
    setOcupado('Subiendo stock AS400…');
    try {
      const r = await subirAs400(aSubir);
      setPrevia(null);
      setAviso({
        tipo: 'ok',
        texto: `Stock AS400 cargado: ${r.insertadas} fila(s).` + (r.reemplazadas ? ` Se reemplazaron ${r.reemplazadas} fila(s) que había de esa(s) fecha(s).` : '') +
          (r.omitidas ? ` ${r.omitidas} omitida(s) por repetidas.` : '') + (r.invalidas ? ` ${r.invalidas} rechazada(s).` : ''),
      });
      // Muestra la conciliación de las fechas recién subidas
      const fs = [...conteoPrevia.fechas].sort();
      if (fs.length && (fs[0] < rango.ini || fs[fs.length - 1] > rango.fin)) setRango({ ini: fs[0], fin: fs[fs.length - 1] });
      else await cargar();
      cambiarVista('AS400');
    } catch (err) {
      setAviso({ tipo: 'error', texto: 'No se pudo subir: ' + mensajeErrorSql(err) });
    } finally {
      setOcupado('');
    }
  };

  const borrarCarga = async (c) => {
    if (!window.confirm(`¿Eliminar TODA la carga AS400 del ${diaCorto(c.fecha)} (${c.filas} fila(s))?\nEsta acción no se puede deshacer; tendrá que volver a subir el archivo.`)) return;
    setOcupado('Eliminando carga AS400…');
    try {
      const r = await eliminarCargaAs400(c.fecha);
      setAviso({ tipo: 'ok', texto: `Carga AS400 del ${diaCorto(c.fecha)} eliminada (${r?.eliminadas ?? c.filas} fila(s)).` });
      await cargar();
    } catch (err) {
      setAviso({ tipo: 'error', texto: mensajeErrorSql(err) });
    } finally {
      setOcupado('');
    }
  };

  const exportar = () => (vista === 'WMS' ? exportarConciliacionWms(filtradas, rango.ini, rango.fin) : exportarConciliacionAs400(filtradas, rango.ini, rango.fin));

  if (!usuario.esAdmin) {
    return (
      <div className="cc-page">
        <div className="cc-aviso error">Solo un administrador o supervisor puede ver la conciliación (muestra las cantidades del sistema).</div>
        <button type="button" className="cc-btn secundario" onClick={() => navigate('/ciclico')}><FaArrowLeft /> Volver</button>
      </div>
    );
  }

  const bloqueado = !!ocupado || !online;

  return (
    <div className="cc-page">
      <section className="cc-card cc-hero">
        <div className="cc-pills">
          <span className="cc-pill">CONTEO CÍCLICO</span>
          {online ? <IndicadorEnVivo estado={estadoRt} /> : <span className="cc-pill warn">Sin internet: la conciliación necesita conexión</span>}
          {actualizado && <span className="cc-pill" title="Hora de la última actualización (carga o cambio en vivo)">Actualizado {horaCorta(actualizado)}</span>}
          {(ocupado || cargando) && <span className="cc-pill warn">{ocupado || 'Consultando…'}</span>}
        </div>
        <h1>Conciliación de stock</h1>
        <p>
          <b>WMS</b>: cada línea de las fichas del rango con el conteo que vale (3ro, si no 2do, si no 1ro) contra el sistema WMS.{' '}
          <b>AS400</b>: stock por SKU (suma de bodegas) de cada fecha de descarga contra lo contado en HCO en las fichas registradas ese día.
        </p>
      </section>

      <section className="cc-card">
        <div className="cc-tabs">
          {[['WMS', 'Conciliación WMS'], ['AS400', 'Conciliación AS400']].map(([k, t]) => (
            <button key={k} type="button" className={`cc-tab ${vista === k ? 'activo' : ''}`} onClick={() => cambiarVista(k)}>{t}</button>
          ))}
        </div>
        <div className="cc-filtros">
          <div className="cc-campo">
            <label>Buscar</label>
            <input type="text" placeholder={vista === 'WMS' ? 'Ficha, ubicación, código, descripción, lote…' : 'Código o descripción…'} value={texto} onChange={(e) => { setTexto(e.target.value); setPagina(1); }} />
          </div>
          <div className="cc-campo">
            <label>{vista === 'WMS' ? 'Desde (registro de ficha)' : 'Desde (fecha de descarga)'}</label>
            <input type="date" value={rango.ini} max={rango.fin || undefined} onChange={(e) => cambiarRango('ini', e.target.value)} />
          </div>
          <div className="cc-campo">
            <label>Hasta</label>
            <input type="date" value={rango.fin} min={rango.ini || undefined} onChange={(e) => cambiarRango('fin', e.target.value)} />
          </div>
        </div>
        <div className="cc-acciones">
          <button type="button" className="cc-btn secundario" onClick={() => navigate('/ciclico')}><FaArrowLeft /> Volver</button>
          <button type="button" className="cc-btn borde-gris" onClick={() => cargar()} disabled={bloqueado || cargando}><FaSyncAlt /> Actualizar</button>
          <button type="button" className="cc-btn primario" onClick={exportar} disabled={!filtradas.length}><FaFileExport /> Exportar ({filtradas.length})</button>
          {vista === 'AS400' && (
            <>
              <button type="button" className="cc-btn verde" onClick={() => inputRef.current?.click()} disabled={bloqueado}><FaFileExcel /> Subir stock AS400</button>
              <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={leerExcel} />
              <button type="button" className="cc-btn borde-gris" onClick={descargarPlantillaAs400}><FaFileDownload /> Plantilla AS400</button>
            </>
          )}
        </div>
      </section>

      {aviso && <div className={`cc-aviso ${aviso.tipo}`}>{aviso.texto}</div>}

      {vista === 'AS400' && previa ? (
        <>
          <section className="cc-card cc-kpis" style={{ marginBottom: 12 }}>
            {[['TODAS', 'Total filas', '#0f4c81', '#e0ecf8'], ...Object.entries(ESTADO_FILA).map(([k, e]) => [k, e.texto + 's', e.color, e.fondo])].map(([k, t, color, fondo]) => (
              <div key={k} className={`cc-kpi ${filtroPrevia === k ? 'activo' : ''}`} style={{ color, background: fondo }} onClick={() => setFiltroPrevia(k)} role="button" tabIndex={0}>
                <span>{t}</span>
                <strong>{conteoPrevia[k]}</strong>
              </div>
            ))}
          </section>
          <section className="cc-card cc-tabla-card">
            <div className="cc-aviso info" style={{ marginTop: 0 }}>
              Archivo <b>{previa.archivo}</b>. Bodegas permitidas: <b>{BODEGAS_AS400.join(', ')}</b>. Solo se suben las filas <b>Listas</b>.
            </div>
            {reemplazos.length > 0 && (
              <div className="cc-aviso warn" style={{ marginTop: 0 }}>
                ⚠ Ya hay stock AS400 cargado del <b>{reemplazos.map((x) => `${diaCorto(x.fecha)} (${x.filas} fila(s))`).join(', ')}</b>.
                Al subir, se <b>reemplaza</b> todo lo de esa(s) fecha(s) por este archivo.
              </div>
            )}
            <div className="cc-acciones" style={{ marginBottom: 10 }}>
              <button type="button" className="cc-btn secundario" onClick={() => setPrevia(null)} disabled={!!ocupado}><FaTimes /> Cancelar</button>
              <button type="button" className="cc-btn borde-ambar" disabled={!!ocupado || !conteoPrevia.INVALIDA} onClick={() => quitar((f) => f.status === 'INVALIDA', 'inválidas')}>Quitar inválidas</button>
              <button type="button" className="cc-btn borde-gris" disabled={!!ocupado || !conteoPrevia.DUPLICADA} onClick={() => quitar((f) => f.status === 'DUPLICADA', 'duplicadas (queda la primera)')}>Quitar duplicadas</button>
              <button type="button" className="cc-btn borde-gris" disabled={!!ocupado || !conteoPrevia.seleccionadas} onClick={() => quitar((f) => f.seleccionada, 'seleccionadas')}>
                <FaTrashAlt /> Eliminar seleccionadas ({conteoPrevia.seleccionadas})
              </button>
              <button type="button" className="cc-btn verde" disabled={bloqueado || !conteoPrevia.LISTA} onClick={subir}><FaCloudUploadAlt /> Subir ({conteoPrevia.LISTA})</button>
            </div>
            {filasPrevia.length > MAX_PREVIA && <div className="cc-aviso info">Se muestran las primeras {MAX_PREVIA} de {filasPrevia.length} filas (todas se procesan al subir).</div>}
            <div className="cc-tabla-wrap">
              <table className="cc-tabla">
                <thead>
                  <tr>
                    <th><input type="checkbox" aria-label="Seleccionar visibles" onChange={(e) => seleccionarVisibles(e.target.checked)} disabled={!filasPrevia.length} /></th>
                    <th>Fila</th><th>Estado</th><th>Motivo</th><th>Código</th><th>Descripción</th><th>UM</th><th>Factor</th><th>Stock</th>
                    <th>Bodega</th><th>Desc. bodega</th><th>Valor x uno</th><th>Valor total</th><th>F. descarga</th>
                  </tr>
                </thead>
                <tbody>
                  {!filasPrevia.length && <tr><td colSpan={14} className="vacio">No hay filas con este estado.</td></tr>}
                  {filasPrevia.slice(0, MAX_PREVIA).map((f) => {
                    const e = ESTADO_FILA[f.status];
                    const bodegaMal = f.bodega && !BODEGAS_AS400.includes(f.bodega);
                    return (
                      <tr key={f.uid} className={e.clase}>
                        <td><input type="checkbox" checked={f.seleccionada} onChange={(ev) => seleccionar(f.uid, ev.target.checked)} /></td>
                        <td>{f.filaExcel}</td>
                        <td><span className="cc-estado" style={{ color: e.color, background: e.fondo }}>{e.texto}</span></td>
                        <td className="izq" style={{ minWidth: 170, fontSize: 11 }}>{f.motivos.join(' · ')}</td>
                        <td><b>{f.codigo}</b></td>
                        <td className="izq">{f.descripcion}</td>
                        <td>{f.um}</td>
                        <td>{fmt(f.factor)}</td>
                        <td><b>{Number.isNaN(f.stock) ? '¿?' : fmt(f.stock)}</b></td>
                        <td style={bodegaMal ? { color: '#b91c1c', fontWeight: 800 } : undefined}>{f.bodega}</td>
                        <td>{f.bodegaDesc}</td>
                        <td>{fmt(f.valorUnit)}</td>
                        <td>{fmt(f.valorTotal)}</td>
                        <td>{f.fecha ? diaCorto(f.fecha) : <span className="cc-falta">{f.fechaTexto || 'Falta'}</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <>
          {vista === 'AS400' && (
            <section className="cc-card" style={{ marginBottom: 12 }}>
              <div className="cc-cargas-as400">
                <b>Cargas AS400 en el rango:</b>
                {!cargas.length && <span className="cc-gris">{stock === null ? 'Consultando…' : 'Ninguna. Suba el stock AS400 para conciliar.'}</span>}
                {cargas.map((c) => (
                  <span key={c.fecha} className="cc-chip-carga" title={`Subida por ${c.por || '—'} · ${formatearFechaHora(c.en)}`}>
                    {diaCorto(c.fecha)} · {c.skus.size} SKU · {c.filas} fila(s)
                    <button type="button" onClick={() => borrarCarga(c)} disabled={bloqueado} title="Eliminar esta carga" aria-label={`Eliminar carga del ${diaCorto(c.fecha)}`}><FaTrashAlt /></button>
                  </span>
                ))}
              </div>
              {diasSinAs400.length > 0 && (
                <div className="cc-aviso warn" style={{ margin: '8px 0 0' }}>
                  Hay fichas registradas sin stock AS400 cargado para: <b>{diasSinAs400.map(diaCorto).join(', ')}</b>. Esos días no entran en la conciliación AS400.
                </div>
              )}
            </section>
          )}

          <KpisEstado filas={buscadas} filtro={filtro} setFiltro={(k) => { setFiltro(k); setPagina(1); }} etiquetaSin={vista === 'WMS' ? 'Sin contar' : 'No contado'} />

          <section className="cc-card cc-tabla-card">
            <Paginacion pag={pag} total={totalPaginas} setPagina={setPagina} mostrando={visibles.length} de={filtradas.length} nombre={vista === 'WMS' ? 'línea(s)' : 'SKU'} />
            <div className="cc-tabla-wrap">
              {vista === 'WMS' ? (
                <table className="cc-tabla">
                  <thead>
                    <tr>
                      {varios && <th>Fecha</th>}
                      <th>Ficha</th><th>Ubicación</th><th>Código</th><th>Descripción</th><th>Lote</th><th>F. Venc.</th><th>UM</th><th>Factor</th>
                      <th>Sistema WMS</th><th>Conteo HCO</th><th>Conteo</th><th>Dif.</th><th>Est.</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lineas === null && <tr><td colSpan={14} className="vacio">{online ? 'Consultando…' : 'Sin internet.'}</td></tr>}
                    {lineas !== null && !visibles.length && <tr><td colSpan={14} className="vacio">No hay líneas en este rango o con estos filtros.</td></tr>}
                    {visibles.map((l) => (
                      <tr key={l.uuid} className={`${l.line_status === 'N' ? 'fila-n' : ''} ${recientes.has(l.uuid) ? 'cc-flash' : ''}`}>
                        {varios && <td>{diaCorto(l.dia)}</td>}
                        <td className="izq">{l.order_group}</td>
                        <td>{l.ubic_code}</td>
                        <td><b>{l.sku_code}</b></td>
                        <td className="izq">{l.sku_desc}</td>
                        <td>{l.sku_lote}</td>
                        <td>{l.sku_fech_vencimiento}</td>
                        <td>{l.sku_um}</td>
                        <td>{fmt(l.sku_fac)}</td>
                        <td><b>{l.sistema === null ? <span className="cc-gris" title="Línea agregada en el conteo sin cantidad de sistema">—</span> : fmt(l.sistema)}</b></td>
                        <td><b>{fmt(l.conteo)}</b></td>
                        <td>{l.conteoN ? <span className={`cc-etiqueta-n c${l.conteoN}`}>{NOMBRE_CONTEO[l.conteoN]}</span> : ''}</td>
                        <td style={{ fontWeight: 800, color: colorDif(l.dif) }}>{fmtDif(l.dif)}</td>
                        <td><Estado estado={l.estado} /></td>
                      </tr>
                    ))}
                  </tbody>
                  {visibles.length > 0 && (
                    <tfoot>
                      <tr>
                        <td colSpan={varios ? 9 : 8} className="izq"><b>Total ({filtradas.length} línea(s) filtradas)</b></td>
                        <td><b>{fmt(totales.sistema)}</b></td>
                        <td><b>{fmt(totales.conteo)}</b></td>
                        <td />
                        <td style={{ fontWeight: 800, color: colorDif(totales.dif) }}>{fmtDif(totales.dif)}</td>
                        <td />
                      </tr>
                    </tfoot>
                  )}
                </table>
              ) : (
                <table className="cc-tabla">
                  <thead>
                    <tr>
                      {varios && <th>F. descarga</th>}
                      <th>Código</th><th>Descripción</th><th>UM</th><th>Factor</th><th>Sistema AS400</th><th>Conteo HCO</th><th>Dif.</th><th>Est.</th>
                      <th title="Diferencia × valorizado por uno">Dif. valorizada</th><th>Observación</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stock === null && <tr><td colSpan={11} className="vacio">{online ? 'Consultando…' : 'Sin internet.'}</td></tr>}
                    {stock !== null && !visibles.length && <tr><td colSpan={11} className="vacio">{cargas.length ? 'No hay SKU con estos filtros.' : 'No hay stock AS400 cargado en este rango.'}</td></tr>}
                    {visibles.map((f) => (
                      <tr key={f.clave} className={recientes.has(f.clave) ? 'cc-flash' : ''}>
                        {varios && <td>{diaCorto(f.dia)}</td>}
                        <td><b>{f.sku_code}</b></td>
                        <td className="izq">{f.sku_desc}</td>
                        <td>{f.sku_um}</td>
                        <td>{fmt(f.sku_fac)}</td>
                        <td title={f.bodegas.join('\n')}><b>{f.enAs400 ? fmt(f.stock) : <span className="cc-gris">0</span>}</b>{f.bodegas.length > 1 && <span className="cc-sub"> ({f.bodegas.length} bod.)</span>}</td>
                        <td><b>{fmt(f.conteo)}</b></td>
                        <td style={{ fontWeight: 800, color: colorDif(f.dif) }}>{fmtDif(f.dif)}</td>
                        <td><Estado estado={f.estado} /></td>
                        <td style={{ color: colorDif(f.difValor) }}>{f.difValor === null ? '' : fmtDif(f.difValor)}</td>
                        <td className="izq" style={{ fontSize: 11, minWidth: 140 }}>{observacionAs400(f)}</td>
                      </tr>
                    ))}
                  </tbody>
                  {visibles.length > 0 && (
                    <tfoot>
                      <tr>
                        <td colSpan={varios ? 5 : 4} className="izq"><b>Total ({filtradas.length} SKU filtrados)</b></td>
                        <td><b>{fmt(totales.sistema)}</b></td>
                        <td><b>{fmt(totales.conteo)}</b></td>
                        <td style={{ fontWeight: 800, color: colorDif(totales.dif) }}>{fmtDif(totales.dif)}</td>
                        <td />
                        <td style={{ fontWeight: 800, color: colorDif(totales.hayValor ? totales.difValor : null) }}>{totales.hayValor ? fmtDif(Math.round(totales.difValor * 100) / 100) : ''}</td>
                        <td />
                      </tr>
                    </tfoot>
                  )}
                </table>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

export default function CiclicoConciliacion() {
  return (
    <div className="hco-scope hco-ciclico">
      <Contenido />
    </div>
  );
}
