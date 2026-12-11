import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { FaFileUpload, FaFileExcel, FaSearch, FaTimes, FaExclamationTriangle, FaTrashAlt, FaUndoAlt } from 'react-icons/fa';
import * as XLSX from 'xlsx';
import { normalizarUbicacion } from './almacenModelo';
import { fechaUniforme } from './stockCsv';

// Previsualización de la carga del CSV de stock: cada línea con su estado y motivo.
// Las tarjetas de arriba filtran la tabla (como "Agregar fichas de conteo" del cíclico).

const POR_PAGINA = 200;
const num = (n) => Number(n || 0).toLocaleString('es-PE', { maximumFractionDigits: 2 });
// ubicaciones que deberían estar en el mapa (rack, peligrosos/médicos, rackbay)
const esDeRack = (l) => /^(\d{2}|[PM]\d)-\d{3}-\d$|^R\d{2}-\d{2}-\d$/.test(l);

const TARJETAS = [
  ['todas', 'Total líneas', 'total'],
  ['listas', 'Listas', 'ok'],
  ['sinMaestro', 'Sin maestro', 'warn'],
  ['fuera', 'Fuera del mapa', 'warn'],
  ['errores', 'Fechas / cant. inválidas', 'error'],
  ['consolidadas', 'Consolidadas', 'info'],
  ['noRack', 'Piso / bodega / otros', 'gris'],
];

export default function PreviaStock({ previa, validas, maestro, subiendo, error, onCancelar, onSubir }) {
  const [filtro, setFiltro] = useState('todas');
  const [q, setQ] = useState('');
  const [pagina, setPagina] = useState(0);
  const [confirmo, setConfirmo] = useState(false);
  const [quitadas, setQuitadas] = useState(() => new Set()); // índices de líneas que NO se subirán
  const [sel, setSel] = useState(() => new Set()); // índices seleccionados con el check

  const todas = useMemo(() => previa.filas.map((x, i) => {
    const deRack = esDeRack(x.loc);
    const fuera = deRack && !validas.has(normalizarUbicacion(x.loc));
    const sinMaestro = maestro ? !maestro.has(x.sku) && !maestro.has(x.sku.replace(/^0+/, '')) : false;
    const motivos = [...x._problemas];
    if (sinMaestro) motivos.push('SKU no está en el maestro cíclico (sin UM)');
    if (fuera) motivos.push('La ubicación no existe en el mapa del almacén');
    if (x._filas.length > 1) motivos.push(`Se juntaron ${x._filas.length} filas del CSV`);
    const estado = x._problemas.length ? 'error' : sinMaestro || fuera ? 'warn' : 'ok';
    return { ...x, _i: i, deRack, fuera, sinMaestro, motivos, estado };
  }), [previa.filas, validas, maestro]);
  // solo las que quedan para subir
  const filas = useMemo(() => todas.filter((x) => !quitadas.has(x._i)), [todas, quitadas]);

  const cuenta = useMemo(() => {
    const c = { todas: filas.length, listas: 0, sinMaestro: 0, fuera: 0, errores: 0, consolidadas: 0, noRack: 0 };
    const skusSin = new Map();
    const ubicFuera = new Map();
    filas.forEach((x) => {
      if (x.estado === 'ok') c.listas++;
      if (x.sinMaestro) { c.sinMaestro++; skusSin.set(x.sku, { desc: x.desc, n: (skusSin.get(x.sku)?.n || 0) + 1 }); }
      if (x.fuera) { c.fuera++; ubicFuera.set(x.loc, (ubicFuera.get(x.loc) || 0) + 1); }
      if (x._problemas.length) c.errores++;
      if (x._filas.length > 1) c.consolidadas++;
      if (!x.deRack) c.noRack++;
    });
    return { ...c, skusSin, ubicFuera };
  }, [filas]);

  const visibles = useMemo(() => {
    const t = q.trim().toUpperCase();
    const tLoc = t.replace(/[^A-Z0-9]/g, '');
    return filas.filter((x) => {
      if (filtro === 'listas' && x.estado !== 'ok') return false;
      if (filtro === 'sinMaestro' && !x.sinMaestro) return false;
      if (filtro === 'fuera' && !x.fuera) return false;
      if (filtro === 'errores' && !x._problemas.length) return false;
      if (filtro === 'consolidadas' && x._filas.length < 2) return false;
      if (filtro === 'noRack' && x.deRack) return false;
      if (!t) return true;
      return x.sku.includes(t) || x.desc.toUpperCase().includes(t) || x.batch.toUpperCase().includes(t)
        || (tLoc && (x.loc.replace(/[^A-Z0-9]/g, '').startsWith(tLoc) || x.loc_csv.startsWith(tLoc)));
    });
  }, [filas, filtro, q]);

  // ---------- Selección y quitar líneas ----------
  const selVisibles = visibles.reduce((n, x) => n + (sel.has(x._i) ? 1 : 0), 0);
  const todasMarcadas = visibles.length > 0 && selVisibles === visibles.length;
  const marcarTodas = () => setSel((s) => {
    const n = new Set(s);
    visibles.forEach((x) => (todasMarcadas ? n.delete(x._i) : n.add(x._i)));
    return n;
  });
  const marcar = (i) => setSel((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  const quitar = (indices) => {
    if (!indices.length) return;
    setQuitadas((qq) => new Set([...qq, ...indices]));
    setSel((s) => { const n = new Set(s); indices.forEach((i) => n.delete(i)); return n; });
    setConfirmo(false);
    setPagina(0);
  };
  const quitarSi = (cond) => quitar(filas.filter(cond).map((x) => x._i));
  const restaurar = () => { setQuitadas(new Set()); setConfirmo(false); };
  const nSel = filas.reduce((n, x) => n + (sel.has(x._i) ? 1 : 0), 0);

  const paginas = Math.max(1, Math.ceil(visibles.length / POR_PAGINA));
  const pag = Math.min(pagina, paginas - 1);
  const elegir = (k) => { setFiltro(k); setPagina(0); };

  const exportar = () => {
    const hoja = XLSX.utils.json_to_sheet(visibles.map((x) => ({
      'Filas CSV': x._filas.join(', '),
      Estado: x.estado === 'ok' ? 'Lista' : x.estado === 'warn' ? 'Observada' : 'Error',
      Motivo: x.motivos.join(' · '),
      'Location CSV': x.loc_csv,
      Location: x.loc,
      SKU: x.sku,
      Description: x.desc,
      Batch: x.batch,
      'Qty On Hand': x.qty,
      'Expiry Date': fechaUniforme(x.exp),
      'Last Move Date': fechaUniforme(x.mov),
      'Received Date': fechaUniforme(x.rec),
    })));
    const libro = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(libro, hoja, 'Previsualizacion');
    if (cuenta.skusSin.size) {
      XLSX.utils.book_append_sheet(libro, XLSX.utils.json_to_sheet([...cuenta.skusSin].map(([sku, v]) => ({ SKU: sku, Description: v.desc, Lineas: v.n }))), 'SKU sin maestro');
    }
    if (cuenta.ubicFuera.size) {
      XLSX.utils.book_append_sheet(libro, XLSX.utils.json_to_sheet([...cuenta.ubicFuera].map(([loc, n]) => ({ Location: loc, Lineas: n }))), 'Ubicaciones fuera mapa');
    }
    XLSX.writeFile(libro, `previsualizacion_stock_${filtro}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const { resumen: r } = previa;

  // portal a <body>: ningún contenedor del almacén la recorta ni la tapa
  return createPortal(
    <div className="alm-pv-fondo" role="dialog" aria-modal="true" aria-label="Previsualización de la carga de stock">
      <div className="alm-pv">
        <header className="alm-pv-cab">
          <div>
            <span className="alm-pv-etq">STOCK DEL ALMACÉN</span>
            <h2>Revisar carga antes de subir</h2>
            <p>{previa.archivo} · {num(r.filasCsv)} filas en el CSV → <b>{num(r.filas)}</b> líneas · {num(r.skus)} SKU · {num(r.unidades)} unidades</p>
          </div>
          <button type="button" className="alm-pv-x" onClick={onCancelar} disabled={subiendo} title="Cerrar"><FaTimes /></button>
        </header>

        {(previa.avisos.length > 0 || !maestro) && (
          <div className="alm-pv-avisos">
            {!maestro && <span><FaExclamationTriangle /> No hay copia local del maestro cíclico: el servidor hará el match al subir (abre "Maestro SKU" una vez para ver aquí los SKU sin maestro).</span>}
            {previa.avisos.map((a) => <span key={a}><FaExclamationTriangle /> {a}</span>)}
          </div>
        )}

        <div className="alm-pv-kpis">
          {TARJETAS.map(([k, t, tono]) => (
            <button key={k} type="button" className={`alm-pv-kpi ${tono} ${filtro === k ? 'activo' : ''}`} onClick={() => elegir(k)}
              disabled={k === 'sinMaestro' && !maestro}>
              <small>{t}</small>
              <b>{num(cuenta[k])}</b>
              {k === 'sinMaestro' && maestro && <em>{cuenta.skusSin.size} SKU</em>}
              {k === 'fuera' && <em>{cuenta.ubicFuera.size} ubicaciones</em>}
            </button>
          ))}
        </div>

        {filtro === 'sinMaestro' && cuenta.skusSin.size > 0 && (
          <div className="alm-pv-chips">
            <span>SKU que no están en el maestro (clic para buscar):</span>
            {[...cuenta.skusSin].map(([sku, v]) => (
              <button key={sku} type="button" title={v.desc} className={q === sku ? 'activo' : ''} onClick={() => { setQ(q === sku ? '' : sku); setPagina(0); }}>
                {sku} <small>{v.desc.slice(0, 28)}</small> <b>{v.n}</b>
              </button>
            ))}
          </div>
        )}
        {filtro === 'fuera' && cuenta.ubicFuera.size > 0 && (
          <div className="alm-pv-chips">
            <span>Ubicaciones que no existen en el mapa (clic para buscar):</span>
            {[...cuenta.ubicFuera].sort((a, b) => a[0].localeCompare(b[0])).map(([loc, n]) => (
              <button key={loc} type="button" className={q === loc ? 'activo' : ''} onClick={() => { setQ(q === loc ? '' : loc); setPagina(0); }}>
                {loc} <b>{n}</b>
              </button>
            ))}
          </div>
        )}

        <div className="alm-pv-acciones">
          <button type="button" className="rojo" disabled={!nSel} onClick={() => quitar(filas.filter((x) => sel.has(x._i)).map((x) => x._i))}>
            <FaTrashAlt /> Eliminar seleccionadas ({num(nSel)})
          </button>
          <button type="button" className="rojo" disabled={!visibles.length || (filtro === 'todas' && !q)} onClick={() => quitar(visibles.map((x) => x._i))}
            title="Quita todas las líneas que se ven con el filtro y la búsqueda actual (todas las páginas)">
            <FaTrashAlt /> Quitar las filtradas ({num(filtro === 'todas' && !q ? 0 : visibles.length)})
          </button>
          <button type="button" disabled={!cuenta.fuera} onClick={() => quitarSi((x) => x.fuera)}>Quitar fuera del mapa ({num(cuenta.fuera)})</button>
          <button type="button" disabled={!cuenta.sinMaestro} onClick={() => quitarSi((x) => x.sinMaestro)}>Quitar sin maestro ({num(cuenta.sinMaestro)})</button>
          <button type="button" disabled={!cuenta.errores} onClick={() => quitarSi((x) => x._problemas.length)}>Quitar inválidas ({num(cuenta.errores)})</button>
          <button type="button" disabled={!cuenta.noRack} onClick={() => quitarSi((x) => !x.deRack)}>Quitar piso / bodega / otros ({num(cuenta.noRack)})</button>
          {quitadas.size > 0 && (
            <button type="button" className="verde" onClick={restaurar}><FaUndoAlt /> Restaurar quitadas ({num(quitadas.size)})</button>
          )}
        </div>

        <div className="alm-pv-barra">
          <span className="alm-pv-buscar"><FaSearch />
            <input value={q} onChange={(e) => { setQ(e.target.value); setPagina(0); }} placeholder="Buscar SKU, descripción, lote o ubicación" />
            {q && <button type="button" onClick={() => setQ('')}><FaTimes /></button>}
          </span>
          <span className="alm-pv-cuenta">{num(visibles.length)} líneas{selVisibles ? ` · ${num(selVisibles)} seleccionadas` : ''}{quitadas.size ? ` · ${num(quitadas.size)} quitadas` : ''}</span>
          <button type="button" className="alm-btn alm-btn-sec" onClick={exportar} disabled={!visibles.length}><FaFileExcel /> Descargar Excel</button>
        </div>

        <div className="alm-pv-tabla">
          <table>
            <thead>
              <tr>
                <th className="chk">
                  <input type="checkbox" checked={todasMarcadas} disabled={!visibles.length}
                    ref={(el) => { if (el) el.indeterminate = selVisibles > 0 && !todasMarcadas; }}
                    onChange={marcarTodas} title="Seleccionar todas las filtradas (todas las páginas)" />
                </th>
                <th>Fila CSV</th><th>Estado</th><th>Motivo</th><th>Location CSV</th><th>Location</th><th>SKU</th>
                <th>Description</th><th>Batch</th><th className="der">Qty On Hand</th><th>Expiry Date</th><th>Last Move</th><th>Received</th>
              </tr>
            </thead>
            <tbody>
              {visibles.slice(pag * POR_PAGINA, (pag + 1) * POR_PAGINA).map((x) => (
                <tr key={x._i} className={`${x.estado} ${sel.has(x._i) ? 'sel' : ''}`}>
                  <td className="chk"><input type="checkbox" checked={sel.has(x._i)} onChange={() => marcar(x._i)} /></td>
                  <td title={x._filas.join(', ')}>{x._filas[0]}{x._filas.length > 1 ? ` +${x._filas.length - 1}` : ''}</td>
                  <td><span className={`alm-pv-estado ${x.estado}`}>{x.estado === 'ok' ? 'Lista' : x.estado === 'warn' ? 'Observada' : 'Error'}</span></td>
                  <td className="motivo">{x.motivos.join(' · ')}</td>
                  <td className="mono">{x.loc_csv}</td>
                  <td className={`mono ${x.fuera ? 'rojo' : ''}`}><b>{x.loc}</b></td>
                  <td className={`mono ${x.sinMaestro ? 'rojo' : ''}`}>{x.sku}</td>
                  <td className="desc" title={x.desc}>{x.desc}</td>
                  <td>{x.batch || '-'}</td>
                  <td className="der">{num(x.qty)}</td>
                  <td>{fechaUniforme(x.exp) || '-'}</td>
                  <td>{fechaUniforme(x.mov) || '-'}</td>
                  <td>{fechaUniforme(x.rec) || '-'}</td>
                </tr>
              ))}
              {!visibles.length && <tr><td colSpan={13} className="vacio">No hay líneas para este filtro.</td></tr>}
            </tbody>
          </table>
        </div>
        {paginas > 1 && (
          <div className="alm-pv-paginas">
            <button type="button" disabled={pag === 0} onClick={() => setPagina(pag - 1)}>‹ Anterior</button>
            <span>Página {pag + 1} de {paginas}</span>
            <button type="button" disabled={pag >= paginas - 1} onClick={() => setPagina(pag + 1)}>Siguiente ›</button>
          </div>
        )}

        {error && <div className="alm-pv-error"><FaExclamationTriangle /> {error}</div>}
        <footer className="alm-pv-pie">
          <label>
            <input type="checkbox" checked={confirmo} onChange={(e) => setConfirmo(e.target.checked)} />
            Entiendo que reemplaza TODO el stock actual con {num(filas.length)} líneas{quitadas.size ? ` (${num(quitadas.size)} quitadas no se suben)` : ''}
          </label>
          <button type="button" className="alm-btn alm-btn-sec" onClick={onCancelar} disabled={subiendo}>Cancelar</button>
          <button type="button" className="alm-btn alm-pv-subir" onClick={() => onSubir(filas.map((x) => previa.filas[x._i]))} disabled={!confirmo || subiendo || !filas.length}>
            <FaFileUpload /> {subiendo ? 'Subiendo…' : `Subir (${num(filas.length)})`}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
