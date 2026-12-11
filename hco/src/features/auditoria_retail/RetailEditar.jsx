import { useEffect, useMemo, useState } from 'react';
import { FaSave, FaPlus, FaTrashAlt, FaSearch, FaChevronLeft, FaChevronRight } from 'react-icons/fa';
import {
  obtenerQueryItems, obtenerConteoItems, obtenerReporte, guardarEdicion, limpiarCodigo, texto, numero, mensajeError, etiquetasConteo,
} from '../../services/retailService';
import Loading from '../../layouts/Loading';

const POR_PAGINA = 100;
const esValido = (c) => c && c !== 'AGREGAR EN BD' && c !== '-';

function Paginador({ total, pagina, setPagina }) {
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  if (total <= POR_PAGINA) return null;
  return (
    <div className="cc-paginacion">
      <span className="cc-contador"><b>{total}</b> filas</span>
      <div className="cc-pag-controles">
        <button type="button" className="cc-btn cc-btn-pag" disabled={pagina <= 1} onClick={() => setPagina(pagina - 1)}><FaChevronLeft /></button>
        <span className="cc-pag-indicador">{pagina} / {paginas}</span>
        <button type="button" className="cc-btn cc-btn-pag" disabled={pagina >= paginas} onClick={() => setPagina(pagina + 1)}><FaChevronRight /></button>
      </div>
    </div>
  );
}

/**
 * Editar datos: QUERY y CONTEO (de todos los auditores) con las alertas del último cruce:
 * rojo = EAN que no existe · azul = LPN que no existe · verde = EAN que no pertenece a ese LPN ·
 * morado = sobrante. Al guardar se vuelve a procesar.
 */
export default function RetailEditar({ cliente, predi, onGuardado }) {
  const et = etiquetasConteo(predi);
  const [query, setQuery] = useState(null);
  const [conteo, setConteo] = useState(null);
  const [reporte, setReporte] = useState([]);
  const [cambiosQ, setCambiosQ] = useState({}); // id → campos
  const [cambiosC, setCambiosC] = useState({}); // id | 'n…' → campos
  const [eliminados, setEliminados] = useState([]);
  const [buscar, setBuscar] = useState('');
  const [pagQ, setPagQ] = useState(1);
  const [pagC, setPagC] = useState(1);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    Promise.all([obtenerQueryItems(cliente.id), obtenerConteoItems(cliente.id), obtenerReporte(cliente.id, predi)])
      .then(([q, c, r]) => {
        setQuery(q);
        setConteo(c);
        setReporte(r);
      })
      .catch((e) => setError(mensajeError(e)));
  }, [cliente.id, predi]);

  // Conjuntos de validación desde el último reporte
  const val = useMemo(() => {
    const eans = new Set();
    const lpns = new Set();
    const pares = new Set();
    const sobraPar = new Set();
    const sobraEan = new Set();
    reporte.forEach((r) => {
      const sobra = (Number(r.real) || 0) > (Number(r.plan) || 0);
      const lpn = predi ? limpiarCodigo(r.columna_b) : '';
      if (lpn) lpns.add(lpn);
      [r.ean_13, r.inner_code, r.ean_14, r.sku].forEach((c) => {
        const x = limpiarCodigo(c);
        if (!esValido(x)) return;
        eans.add(x);
        if (predi && lpn) {
          pares.add(`${lpn}|${x}`);
          if (sobra) sobraPar.add(`${lpn}|${x}`);
        }
        if (!predi && sobra) sobraEan.add(x);
      });
    });
    return { eans, lpns, pares, sobraPar, sobraEan };
  }, [reporte, predi]);

  const alertas = (f) => {
    const e = limpiarCodigo(f.ean);
    const l = limpiarCodigo(f.tienda);
    const a = {};
    if (val.eans.size && e && !val.eans.has(e)) a.ean = ['rt-c-ean', 'EAN NO EXISTE en el Query'];
    if (predi) {
      if (val.lpns.size && l && !val.lpns.has(l)) a.tienda = ['rt-c-lpn', 'LPN NO EXISTE en el Query'];
      if (val.pares.size && e && !a.ean && !a.tienda && (!l || !val.pares.has(`${l}|${e}`))) {
        const t = !l ? 'Falta el LPN para este EAN' : 'Este EAN no pertenece a este LPN';
        a.tienda = ['rt-c-cruce', t];
        a.ean = ['rt-c-cruce', t];
      }
      if (val.sobraPar.size && l && e && val.sobraPar.has(`${l}|${e}`)) a.cantidad = ['rt-c-sobra', 'SOBRANTE: supera el plan'];
    } else if (val.sobraEan.size && e && val.sobraEan.has(e)) a.cantidad = ['rt-c-sobra', 'SOBRANTE: supera el plan'];
    return a;
  };

  const q = (buscar || '').trim().toUpperCase();
  const queryFiltrado = useMemo(
    () => (query || []).filter((r) => !q || [r.sku, r.descripcion, r.columna_e].some((x) => texto(x).toUpperCase().includes(q))),
    [query, q],
  );
  const conteoFiltrado = useMemo(() => {
    const vivos = (conteo || []).filter((r) => !eliminados.includes(r.id));
    const nuevos = Object.entries(cambiosC).filter(([k]) => k.startsWith('n')).map(([k, f]) => ({ _nuevo: k, ...f }));
    return [...nuevos, ...vivos].filter((r) => !q || [r.ean, r.tienda, r.bulto, r.auditor_nombre].some((x) => texto(x).toUpperCase().includes(q)));
  }, [conteo, eliminados, cambiosC, q]);

  if (error) return <div className="cc-aviso error">{error}</div>;
  if (!query || !conteo) return <Loading texto="Cargando datos para editar..." />;

  const valorQ = (r, k) => (cambiosQ[r.id]?.[k] !== undefined ? cambiosQ[r.id][k] : r[k] ?? '');
  const claveC = (r) => r._nuevo || r.id;
  const valorC = (r, k) => (cambiosC[claveC(r)]?.[k] !== undefined ? cambiosC[claveC(r)][k] : r[k] ?? '');

  const editarQ = (r, k, valor) => setCambiosQ((c) => ({ ...c, [r.id]: { ...c[r.id], [k]: valor } }));
  const editarC = (r, k, valor) => setCambiosC((c) => ({ ...c, [claveC(r)]: { ...c[claveC(r)], [k]: valor } }));

  const agregarFila = () => {
    setCambiosC((c) => ({ [`n${Date.now()}`]: { tienda: '', bulto: '', ean: '', cantidad: '' }, ...c }));
    setPagC(1);
  };

  const quitar = (r) => {
    if (r._nuevo) {
      setCambiosC((c) => {
        const x = { ...c };
        delete x[r._nuevo];
        return x;
      });
      return;
    }
    if (!window.confirm(`¿Eliminar la línea con EAN ${r.ean || '(vacío)'} de ${r.auditor_nombre || 'auditor'}?`)) return;
    setEliminados((e) => [...e, r.id]);
  };

  const pendientes = Object.keys(cambiosQ).length + Object.keys(cambiosC).length + eliminados.length;

  const guardar = async () => {
    if (!pendientes) {
      alert('No hay cambios para guardar.');
      return;
    }
    const porId = new Map((conteo || []).map((r) => [r.id, r]));
    const cambiosConteo = Object.entries(cambiosC)
      .map(([k, f]) => {
        const base = k.startsWith('n') ? {} : porId.get(Number(k)) || {};
        const fila = { ...base, ...f };
        const c = numero(fila.cantidad);
        return { id: k.startsWith('n') ? null : Number(k), tienda: texto(fila.tienda) || null, bulto: texto(fila.bulto) || null, ean: texto(fila.ean), cantidad: c !== null && c > 0 ? c : null };
      })
      .filter((f) => f.ean);
    const cambiosQuery = Object.entries(cambiosQ).map(([id, f]) => ({
      id: Number(id),
      ...Object.fromEntries(Object.entries(f).map(([k, x]) => [k, k === 'cantidad' ? numero(x) : texto(x)])),
    }));
    setGuardando(true);
    try {
      await guardarEdicion(cliente.id, { cambiosQuery, cambiosConteo, eliminados });
      onGuardado?.();
    } catch (err) {
      alert(mensajeError(err));
    } finally {
      setGuardando(false);
    }
  };

  const celdaQ = (r, k, props = {}) => (
    <td>
      <input className={`rt-input-tabla ${cambiosQ[r.id]?.[k] !== undefined ? 'mod' : ''}`} value={valorQ(r, k)} onChange={(e) => editarQ(r, k, e.target.value)} {...props} />
    </td>
  );
  const celdaC = (r, k, al, props = {}) => (
    <td className={al?.[0] || ''} title={al?.[1] || ''}>
      <input className={`rt-input-tabla ${cambiosC[claveC(r)]?.[k] !== undefined ? 'mod' : ''}`} value={valorC(r, k)} onChange={(e) => editarC(r, k, e.target.value.toUpperCase())} {...props} />
    </td>
  );

  return (
    <>
      {guardando && <Loading texto="Guardando cambios..." />}
      <div className="cc-card">
        <div className="cc-buscador">
          <FaSearch color="#64748b" />
          <input value={buscar} onChange={(e) => { setBuscar(e.target.value); setPagQ(1); setPagC(1); }} placeholder="Buscar SKU, EAN, LPN, tienda, pallet o auditor…" />
          <button type="button" className="cc-btn verde" onClick={guardar} disabled={!pendientes}><FaSave /> Guardar y procesar ({pendientes})</button>
        </div>
        <div className="cc-leyenda" style={{ marginTop: 8 }}>
          <span className="rt-c-ean" style={{ padding: '1px 8px', borderRadius: 999 }}>EAN no existe</span>{' '}
          {predi && <><span className="rt-c-lpn" style={{ padding: '1px 8px', borderRadius: 999 }}>LPN no existe</span>{' '}
          <span className="rt-c-cruce" style={{ padding: '1px 8px', borderRadius: 999 }}>Cruce LPN/EAN</span>{' '}</>}
          <span className="rt-c-sobra" style={{ padding: '1px 8px', borderRadius: 999 }}>Sobrante</span>
        </div>
      </div>

      <div className="cc-card cc-tabla-card">
        <div className="cc-sub" style={{ fontWeight: 800, marginBottom: 6 }}>QUERY ({queryFiltrado.length})</div>
        <div className="cc-tabla-wrap">
          <table className="cc-tabla">
            <thead>
              <tr>{predi ? <th>LPN</th> : <th>Fila</th>}<th>SKU</th><th>Descripción</th><th>UM</th><th>Cantidad</th></tr>
            </thead>
            <tbody>
              {!queryFiltrado.length && <tr><td colSpan={5} className="vacio">No hay datos.</td></tr>}
              {queryFiltrado.slice((pagQ - 1) * POR_PAGINA, pagQ * POR_PAGINA).map((r) => (
                <tr key={r.id}>
                  {predi ? celdaQ(r, 'columna_e') : <td>{r.fila_excel}</td>}
                  {celdaQ(r, 'sku')}
                  {celdaQ(r, 'descripcion', { style: { minWidth: 220 } })}
                  {celdaQ(r, 'um')}
                  {celdaQ(r, 'cantidad', { inputMode: 'decimal' })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Paginador total={queryFiltrado.length} pagina={pagQ} setPagina={setPagQ} />
      </div>

      <div className="cc-card cc-tabla-card">
        <div className="cc-acciones" style={{ marginBottom: 6 }}>
          <span className="cc-sub" style={{ fontWeight: 800 }}>CONTEO ({conteoFiltrado.length})</span>
          <button type="button" className="cc-btn secundario" onClick={agregarFila}><FaPlus /> Agregar fila</button>
        </div>
        <div className="cc-tabla-wrap">
          <table className="cc-tabla">
            <thead>
              <tr><th>Auditor</th><th>{et[et.primero]}</th><th>{et[et.segundo]}</th><th>EAN</th><th>Cantidad</th><th>Actualizado</th><th></th></tr>
            </thead>
            <tbody>
              {!conteoFiltrado.length && <tr><td colSpan={7} className="vacio">No hay datos.</td></tr>}
              {conteoFiltrado.slice((pagC - 1) * POR_PAGINA, pagC * POR_PAGINA).map((r) => {
                const a = alertas({ ean: valorC(r, 'ean'), tienda: valorC(r, 'tienda') });
                return (
                  <tr key={claveC(r)}>
                    <td className="izq">{r._nuevo ? 'Nueva (tú)' : r.auditor_nombre || '-'}</td>
                    {celdaC(r, et.primero, a[et.primero])}
                    {celdaC(r, et.segundo, a[et.segundo])}
                    {celdaC(r, 'ean', a.ean, { style: { minWidth: 150 } })}
                    {celdaC(r, 'cantidad', a.cantidad, { inputMode: 'decimal' })}
                    <td className="cc-gris" style={{ fontSize: 11 }}>{r.usuario_actualiza ? `${r.usuario_actualiza}` : ''}</td>
                    <td><button type="button" className="cc-btn-icono rojo" onClick={() => quitar(r)} title="Eliminar"><FaTrashAlt /></button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Paginador total={conteoFiltrado.length} pagina={pagC} setPagina={setPagC} />
      </div>
    </>
  );
}
