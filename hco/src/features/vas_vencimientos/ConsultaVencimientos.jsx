import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaArrowLeft, FaChevronLeft, FaChevronRight, FaCloudUploadAlt, FaEraser, FaFileExcel, FaSyncAlt } from 'react-icons/fa';
import CampoEscaner from '../../components/escaner/CampoEscaner';
import { useNetwork } from '../../hooks/useNetwork';
import {
  baseAlDia,
  baseLocal,
  compactar,
  diasHasta,
  estadoServidor,
  formatearFecha,
  formatearFechaHora,
  hoyIso,
  usuarioActual,
} from '../../services/vencimientosService';
import ModalCargaVencimientos from './ModalCargaVencimientos';
import '../conteo_ciclico/ciclico.css';
import './vencimientos.css';

const POR_PAGINA = 100;
const REVISAR_CADA_MS = 2 * 60 * 1000; // al volver a la pestaña, pregunta la versión como mucho cada 2 min
const n = (x) => Number(x || 0).toLocaleString('es-PE');

const FILTROS = [
  { k: 'todos', label: 'Todos' },
  { k: 'vencido', label: 'Vencidos' },
  { k: 'd30', label: '≤ 30 días' },
  { k: 'd90', label: '31 – 90 días' },
  { k: 'vigente', label: '> 90 días' },
];

const grupo = (dias) => (dias < 0 ? 'vencido' : dias <= 30 ? 'd30' : dias <= 90 ? 'd90' : 'vigente');
const ETIQUETA = { vencido: 'Vencido', d30: 'Por vencer', d90: 'Próximo', vigente: 'Vigente' };

/** Varios códigos separados por coma, punto y coma o espacio → términos compactos. */
const terminos = (texto) =>
  String(texto || '')
    .toUpperCase()
    .split(/[\s,;]+/)
    .map((t) => ({ raw: t, c: compactar(t) }))
    .filter((t) => t.raw);

const coincide = (valor, valorN, lista) => lista.some((t) => (t.c ? valorN.includes(t.c) : valor.includes(t.raw)));

export default function ConsultaVencimientos() {
  const navigate = useNavigate();
  const online = useNetwork();
  const usuario = usuarioActual();
  const [filas, setFilas] = useState(null);
  const [estado, setEstado] = useState(null);
  const [local, setLocal] = useState(null);
  const [sincronizando, setSincronizando] = useState(false);
  const [aviso, setAviso] = useState(null);
  const [sku, setSku] = useState('');
  const [lote, setLote] = useState('');
  const [filtro, setFiltro] = useState('todos');
  const [pagina, setPagina] = useState(1);
  const [modal, setModal] = useState(false);
  const ultimaRevision = useRef(0);
  const qSku = useDeferredValue(sku);
  const qLote = useDeferredValue(lote);

  const sincronizar = useCallback(async ({ silencioso = false } = {}) => {
    if (!navigator.onLine) return;
    ultimaRevision.current = Date.now();
    setSincronizando(true);
    try {
      const { filas: f, estado: e, descargado } = await baseAlDia();
      setFilas(f);
      setEstado(e);
      setLocal(await baseLocal());
      if (descargado && !silencioso) setAviso({ tipo: 'ok', texto: `Base actualizada: ${n(f.length)} registros.` });
    } catch (err) {
      setAviso({ tipo: 'warn', texto: `No se pudo actualizar: ${err.message}` });
      setFilas((x) => x || []);
    } finally {
      setSincronizando(false);
    }
  }, []);

  // 1) copia local al instante · 2) pregunta la versión al servidor (pocos bytes)
  useEffect(() => {
    let vivo = true;
    baseLocal().then((l) => {
      if (!vivo) return;
      if (l) {
        setFilas((x) => x || l.filas);
        setLocal(l);
      } else if (!navigator.onLine) setFilas((x) => x || []);
      sincronizar({ silencioso: true });
    });
    return () => {
      vivo = false;
    };
  }, [sincronizar]);

  // al volver a la pestaña o recuperar internet, revisa si hay una carga nueva
  useEffect(() => {
    const revisar = () => {
      if (document.visibilityState === 'visible' && navigator.onLine && Date.now() - ultimaRevision.current > REVISAR_CADA_MS) {
        sincronizar();
      }
    };
    document.addEventListener('visibilitychange', revisar);
    window.addEventListener('online', revisar);
    return () => {
      document.removeEventListener('visibilitychange', revisar);
      window.removeEventListener('online', revisar);
    };
  }, [sincronizar]);

  // días restantes, grupo y conflictos (mismo SKU + lote con varias fechas): una sola vez por carga
  const hoy = hoyIso();
  const base = useMemo(() => {
    if (!filas) return null;
    const porLote = new Map();
    for (const f of filas) {
      const k = `${f.sku}\u0001${f.lote}`;
      porLote.set(k, (porLote.get(k) || 0) + 1);
    }
    const lista = filas.map((f) => {
      const dias = diasHasta(f.fecha, hoy);
      return { ...f, dias, grupo: grupo(dias), conflicto: porLote.get(`${f.sku}\u0001${f.lote}`) > 1 };
    });
    lista.sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));
    return lista;
  }, [filas, hoy]);

  const buscados = useMemo(() => {
    if (!base) return [];
    const ts = terminos(qSku);
    const tl = terminos(qLote);
    if (!ts.length && !tl.length) return base;
    return base.filter((f) => (!ts.length || coincide(f.sku, f.skuN, ts)) && (!tl.length || coincide(f.lote, f.loteN, tl)));
  }, [base, qSku, qLote]);

  const conteo = useMemo(() => {
    const c = { todos: buscados.length, vencido: 0, d30: 0, d90: 0, vigente: 0 };
    for (const f of buscados) c[f.grupo]++;
    return c;
  }, [buscados]);

  const lista = useMemo(() => (filtro === 'todos' ? buscados : buscados.filter((f) => f.grupo === filtro)), [buscados, filtro]);
  const paginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
  const paginaActual = Math.min(pagina, paginas);
  const hayBusqueda = !!(sku.trim() || lote.trim());
  const unico = hayBusqueda && lista.length === 1 ? lista[0] : null;

  const limpiar = () => {
    setSku('');
    setLote('');
    setFiltro('todos');
    setPagina(1);
  };

  const exportar = async () => {
    const XLSX = await import('xlsx');
    const hoja = XLSX.utils.json_to_sheet(
      lista.map((f) => ({
        'Legacy Stock Number': f.sku,
        Batch: f.lote,
        'Shelf Life Expiration': formatearFecha(f.fecha),
        'Días para vencer': f.dias,
        Estado: ETIQUETA[f.grupo],
        Observación: f.conflicto ? 'SKU + lote con varias fechas' : '',
      })),
    );
    hoja['!cols'] = [{ wch: 22 }, { wch: 18 }, { wch: 20 }, { wch: 16 }, { wch: 12 }, { wch: 28 }];
    const libro = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(libro, hoja, 'Vencimientos');
    XLSX.writeFile(libro, `Vencimientos_Peru_${hoy}.xlsx`);
  };

  const alCargar = async (res) => {
    const l = await baseLocal();
    setLocal(l);
    setFilas(l?.filas || []);
    try {
      setEstado(await estadoServidor());
    } catch {
      /* se actualiza en la próxima revisión */
    }
    setAviso({
      tipo: 'ok',
      texto: res.sin_cambios
        ? 'El archivo era igual a la última carga: la base ya estaba al día.'
        : `Base actualizada: ${n(res.filas)} registros (+${n(res.insertados)} nuevos, −${n(res.eliminados)} eliminados).`,
    });
    setPagina(1);
  };

  const cargandoInicial = filas === null;

  return (
    <div className="hco-scope hco-ciclico hco-vas-venc">
      <div className="cc-page">
        <div className="cc-card cc-hero">
          <div className="vv-cabecera">
            <button type="button" className="cc-btn-icono" onClick={() => navigate('/menu')} title="Volver al menú"><FaArrowLeft /></button>
            <div className="vv-cabecera-info">
              <div className="cc-pills">
                <span className="cc-pill">VAS</span>
                <span className="cc-pill">PERÚ</span>
                {!online && <span className="cc-pill warn">SIN INTERNET · DATOS GUARDADOS</span>}
                {sincronizando && <span className="cc-pill">REVISANDO…</span>}
              </div>
              <h1>Consulta de fecha de vencimiento</h1>
              <p>
                {estado
                  ? <>{n(estado.filas)} registros · cargado por <b>{estado.usuario}</b> el {formatearFechaHora(estado.fecha)}</>
                  : cargandoInicial ? 'Cargando…' : 'Todavía no se cargó ningún archivo.'}
              </p>
            </div>
            <div className="vv-cabecera-acciones">
              <button type="button" className="cc-btn borde-gris" onClick={() => sincronizar()} disabled={!online || sincronizando} title="Buscar una carga nueva">
                <FaSyncAlt className={sincronizando ? 'vv-girando' : ''} />
              </button>
              {usuario.puedeCargar && (
                <button type="button" className="cc-btn primario" onClick={() => setModal(true)} disabled={!online}>
                  <FaCloudUploadAlt /> Cargar Excel
                </button>
              )}
            </div>
          </div>
        </div>

        {aviso && <div className={`cc-aviso ${aviso.tipo}`} onClick={() => setAviso(null)}>{aviso.texto}</div>}

        <div className="cc-card vv-busqueda">
          <div className="vv-campos">
            <div className="vv-campo">
              <span>SKU (Legacy Stock Number)</span>
              <CampoEscaner value={sku} onChange={(v) => { setSku(v); setPagina(1); }} placeholder="Escanea o escribe el SKU" autoFocus />
            </div>
            <div className="vv-campo">
              <span>Lote (Batch)</span>
              <CampoEscaner value={lote} onChange={(v) => { setLote(v); setPagina(1); }} placeholder="Escanea o escribe el lote" />
            </div>
          </div>
          <div className="vv-acciones">
            <button type="button" className="cc-btn borde-gris" onClick={limpiar} disabled={!hayBusqueda && filtro === 'todos'}><FaEraser /> Limpiar</button>
            <button type="button" className="cc-btn borde-gris" onClick={exportar} disabled={!lista.length}><FaFileExcel /> Excel</button>
          </div>
        </div>

        {unico && (
          <div className={`vv-destacado ${unico.grupo}`}>
            <div>
              <span>SKU</span>
              <strong>{unico.sku}</strong>
            </div>
            <div>
              <span>Lote</span>
              <strong>{unico.lote}</strong>
            </div>
            <div className="fecha">
              <span>Vence</span>
              <strong>{formatearFecha(unico.fecha)}</strong>
              <em>{unico.dias < 0 ? `Vencido hace ${n(-unico.dias)} día(s)` : unico.dias === 0 ? 'Vence HOY' : `Faltan ${n(unico.dias)} día(s)`}</em>
            </div>
          </div>
        )}
        {hayBusqueda && base && lista.length > 1 && lista.some((f) => f.conflicto) && (
          <div className="cc-aviso warn">⚠ Este SKU + lote tiene más de una fecha de vencimiento en el archivo: revísalo con el físico.</div>
        )}

        <div className="cc-card vv-filtros">
          {FILTROS.map((f) => (
            <button
              key={f.k}
              type="button"
              className={`vv-chip ${f.k} ${filtro === f.k ? 'activo' : ''}`}
              onClick={() => { setFiltro(f.k); setPagina(1); }}
            >
              {f.label} <b>{n(conteo[f.k])}</b>
            </button>
          ))}
        </div>

        <div className="cc-card cc-tabla-card">
          <div className="cc-tabla-wrap">
            <table className="cc-tabla vv-tabla">
              <thead>
                <tr><th>SKU</th><th>Lote</th><th>Vencimiento</th><th>Días</th><th>Estado</th></tr>
              </thead>
              <tbody>
                {cargandoInicial && <tr><td colSpan={5} className="vacio">Cargando…</td></tr>}
                {!cargandoInicial && !lista.length && (
                  <tr>
                    <td colSpan={5} className="vacio">
                      {!base?.length
                        ? usuario.puedeCargar ? 'La base está vacía. Usa “Cargar Excel” para subir el archivo del día.' : 'Aún no se cargó el archivo de vencimientos.'
                        : hayBusqueda ? 'No se encontró ese SKU / lote en la base de Perú.' : 'Sin registros en este filtro.'}
                    </td>
                  </tr>
                )}
                {lista.slice((paginaActual - 1) * POR_PAGINA, paginaActual * POR_PAGINA).map((f) => (
                  <tr key={`${f.sku}\u0001${f.lote}\u0001${f.fecha}`} className={f.grupo}>
                    <td className="vv-cod">{f.sku}</td>
                    <td className="vv-cod">{f.lote}{f.conflicto && <span className="vv-conflicto" title="Este SKU + lote tiene varias fechas">⚠</span>}</td>
                    <td><b>{formatearFecha(f.fecha)}</b></td>
                    <td>{n(f.dias)}</td>
                    <td><span className={`vv-estado ${f.grupo}`}>{ETIQUETA[f.grupo]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {lista.length > POR_PAGINA && (
            <div className="cc-paginacion">
              <span className="cc-contador"><b>{n(lista.length)}</b> registros</span>
              <div className="cc-pag-controles">
                <button type="button" className="cc-btn cc-btn-pag" disabled={paginaActual <= 1} onClick={() => setPagina(paginaActual - 1)}><FaChevronLeft /></button>
                <span className="cc-pag-indicador">{paginaActual} / {paginas}</span>
                <button type="button" className="cc-btn cc-btn-pag" disabled={paginaActual >= paginas} onClick={() => setPagina(paginaActual + 1)}><FaChevronRight /></button>
              </div>
            </div>
          )}
        </div>
      </div>

      {modal && usuario.puedeCargar && (
        <ModalCargaVencimientos
          estado={estado}
          local={local}
          online={online}
          onCerrar={() => setModal(false)}
          onCargado={alCargar}
        />
      )}
    </div>
  );
}
