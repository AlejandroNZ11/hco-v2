import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  FaBoxes, FaTimes, FaSyncAlt, FaFilter, FaFileUpload, FaMapMarkerAlt, FaCheckCircle, FaExclamationTriangle, FaLock, FaSearch,
} from 'react-icons/fa';
import { cargarStock, stockAlDia, stockLocal } from '../../services/stockAlmacenService';
import { useSupabaseRealtime } from '../../hooks/useSupabaseRealtime';
import { localDb } from '../../services/localDb';
import { claveProf, normalizarUbicacion, separarCodigo } from './almacenModelo';
import {
  coincideTerminos, colorSku, diasHasta, fechaDelNombre, filaParaSubir, leerTextoArchivo, pegarListaSkus, procesarCsvStock, terminosBusqueda,
} from './stockCsv';
import PreviaStock from './PreviaStock';

// Actividad "Stock" del Almacén 3D: cada SKU con su color en el rack, filtros y carga del CSV de inventario.

const TODOS = '';
const DIA = 86400000;

const VENCE = [
  ['vencido', 'Vencidos'],
  ['30', 'Vence ≤ 30 días'],
  ['90', 'Vence ≤ 90 días'],
  ['mas90', 'Vence > 90 días'],
  ['con', 'Con vencimiento'],
  ['sin', 'Sin vencimiento'],
];

const opciones = (lista, campo) =>
  [...new Set(lista.map((a) => a[campo]).filter((x) => x !== null && x !== undefined && x !== ''))]
    .sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b))));

const num = (n) => Number(n || 0).toLocaleString('es-PE', { maximumFractionDigits: 2 });

const FILTROS_VACIOS = {
  sku: '', batch: '', location: '', um: TODOS, fac: TODOS, negocio: TODOS, negocioDesc: TODOS, commodity: TODOS,
  vence: TODOS, expDesde: '', expHasta: '', soloMapa: false,
};

export default function PanelStock({ cfg, validas, puedeCargar, onCalor, onEnfocar, onCerrar }) {
  const [datos, setDatos] = useState(null);
  const [carga, setCarga] = useState(null);
  const [error, setError] = useState('');
  const [f, setF] = useState(FILTROS_VACIOS);
  const [previa, setPrevia] = useState(null); // { archivo, filas, resumen, avisos, fuera, sinMaestro }
  const [subiendo, setSubiendo] = useState(false);
  const [okMsg, setOkMsg] = useState('');
  const [bajando, setBajando] = useState(false); // descargando una carga nueva del servidor
  // en celular los filtros empiezan plegados para que el mapa tenga espacio
  const [verFiltros, setVerFiltros] = useState(() => !window.matchMedia?.('(max-width: 700px)').matches);
  const archivoRef = useRef(null);
  const cargaIdRef = useRef(null);

  const preparar = (lista) => (lista || []).map((s) => ({
    ...s,
    qty_on_hand: Number(s.qty_on_hand) || 0,
    sku_fac: s.sku_fac == null ? null : Number(s.sku_fac),
    _ubic: normalizarUbicacion(s.location),
    _dias: diasHasta(s.expiry_date),
  }));

  // Stock al día: primero la copia del equipo (al instante, sin egress); luego se pregunta al
  // servidor por la versión (1 fila) y solo se descarga si hay una carga nueva.
  const cargar = () => {
    const t = setTimeout(() => setBajando(true), 400); // "Actualizando…" solo si de verdad descarga
    stockAlDia()
      .then(({ filas, carga: c, descargado }) => {
        setError('');
        if (descargado || cargaIdRef.current !== c?.id || !c) setDatos(preparar(filas));
        cargaIdRef.current = c?.id ?? null;
        setCarga(c ? { ...c, dias: Math.floor((Date.now() - new Date(c.cargado_en)) / DIA) } : null);
      })
      .catch((e) => { setError(e.message || 'No se pudo leer el stock.'); setDatos((d) => d ?? []); })
      .finally(() => { clearTimeout(t); setBajando(false); });
  };
  useEffect(() => {
    let vivo = true;
    stockLocal().then((l) => {
      if (vivo && l && cargaIdRef.current == null) { cargaIdRef.current = l.cargaId; setDatos(preparar(l.filas)); }
    }).finally(() => vivo && cargar());
    return () => { vivo = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Evento en tiempo real: cuando alguien termina de subir un CSV, este equipo se actualiza solo
  useSupabaseRealtime('stock_almacen_cargas', (cambio) => {
    const n = cambio?.nuevo;
    if (n?.filas != null && n.id !== cargaIdRef.current) cargar();
  });

  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const lista = useMemo(() => (datos || []).map((s) => ({ ...s, _enMapa: !!s._ubic && validas.has(s._ubic) })), [datos, validas]);

  const op = useMemo(() => ({
    um: opciones(lista, 'um'),
    fac: opciones(lista, 'sku_fac'),
    negocio: opciones(lista, 'negocio'),
    negocioDesc: opciones(lista, 'negocio_desc'),
    commodity: opciones(lista, 'commodity'),
    skus: [...new Map(lista.map((s) => [s.sku, s.descripcion])).entries()].slice(0, 3000),
  }), [lista]);

  // los filtros se aplican en segundo plano: escribir no se traba aunque haya miles de líneas
  const fd = useDeferredValue(f);
  const filtrando = fd !== f;
  const filtradas = useMemo(() => {
    const f = fd;
    const qSku = terminosBusqueda(f.sku); // varios SKU separados por coma
    const qBatch = f.batch.trim().toUpperCase();
    const qLoc = f.location.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    return lista.filter((s) => {
      if (qSku.length && !coincideTerminos(qSku, s.sku)) return false;
      if (qBatch && !String(s.batch || '').toUpperCase().includes(qBatch)) return false;
      // ubicación: se busca con o sin guiones (010011 = 01-001-1)
      if (qLoc && !String(s.location).replace(/[^A-Z0-9]/g, '').startsWith(qLoc)) return false;
      if (f.um && s.um !== f.um) return false;
      if (f.fac !== TODOS && String(s.sku_fac) !== String(f.fac)) return false;
      if (f.negocio && s.negocio !== f.negocio) return false;
      if (f.negocioDesc && s.negocio_desc !== f.negocioDesc) return false;
      if (f.commodity && s.commodity !== f.commodity) return false;
      if (f.soloMapa && !s._enMapa) return false;
      if (f.expDesde && (!s.expiry_date || s.expiry_date < f.expDesde)) return false;
      if (f.expHasta && (!s.expiry_date || s.expiry_date > f.expHasta)) return false;
      const d = s._dias;
      switch (f.vence) {
        case 'vencido': return d !== null && d < 0;
        case '30': return d !== null && d >= 0 && d <= 30;
        case '90': return d !== null && d >= 0 && d <= 90;
        case 'mas90': return d !== null && d > 90;
        case 'con': return d !== null;
        case 'sin': return d === null;
        default: return true;
      }
    });
  }, [lista, fd]);

  const resumen = useMemo(() => {
    const porUbic = {};
    const porProf = {};
    const porSku = {};
    let fuera = 0;
    let unidades = 0;
    let vencidos = 0;
    let por30 = 0;
    const sinMaestro = new Set();
    filtradas.forEach((s) => {
      unidades += s.qty_on_hand;
      if (s._dias !== null && s._dias < 0) vencidos++;
      else if (s._dias !== null && s._dias <= 30) por30++;
      if (!s.en_maestro) sinMaestro.add(s.sku);
      const k = (porSku[s.sku] ||= { sku: s.sku, desc: s.descripcion, ubic: new Set(), qty: 0, um: s.um, lineas: [] });
      k.qty += s.qty_on_hand;
      k.lineas.push(s);
      if (!s._enMapa) { fuera++; return; }
      k.ubic.add(s._ubic);
      (porUbic[s._ubic] ||= []).push(s);
    });
    const colores = {};
    const conteo = {};
    const coloresProf = {};
    const qtyProf = {};
    Object.entries(porUbic).forEach(([cod, items]) => {
      // color = el SKU con más cantidad en la ubicación
      const principal = items.reduce((a, b) => (b.qty_on_hand > a.qty_on_hand ? b : a));
      colores[cod] = colorSku(principal.sku);
      conteo[cod] = new Set(items.map((x) => x.sku)).size;
      const sp = separarCodigo(cod, cfg);
      if (sp.prof != null) {
        const kp = claveProf(sp.rack, sp.prof);
        porProf[kp] = (porProf[kp] || 0) + 1;
        if (!qtyProf[kp] || principal.qty_on_hand > qtyProf[kp]) { qtyProf[kp] = principal.qty_on_hand; coloresProf[kp] = colores[cod]; }
      }
    });
    const ranking = Object.values(porSku).sort((a, b) => b.ubic.size - a.ubic.size || b.qty - a.qty);
    return {
      porUbic, porProf, colores, conteo, coloresProf, ranking, fuera, unidades, vencidos, por30,
      sinMaestro: sinMaestro.size, ubicaciones: Object.keys(porUbic).length, skus: ranking.length,
      max: Math.max(0, ...Object.values(conteo)), maxProf: Math.max(0, ...Object.values(porProf)),
    };
  }, [filtradas, cfg]);

  useEffect(() => {
    if (datos === null) return;
    onCalor({
      modo: 'stock',
      ubic: resumen.conteo,
      colores: resumen.colores,
      prof: resumen.porProf,
      coloresProf: resumen.coloresProf,
      max: resumen.max,
      maxProf: resumen.maxProf,
      lineas: resumen.porUbic,
      nombre: (n) => `${n} SKU`,
    });
  }, [resumen, onCalor, datos]);
  useEffect(() => () => onCalor(null), [onCalor]);

  // ---------- Carga del CSV ----------
  const elegirArchivo = async (e) => {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    setOkMsg('');
    try {
      if (!/\.csv$/i.test(archivo.name)) throw new Error('Sube el archivo .csv del reporte INVENTORY_DETAILS (no Excel).');
      if (archivo.size > 40 * 1024 * 1024) throw new Error('El archivo pesa más de 40 MB: no parece el reporte de inventario.');
      const { filas, resumen: r } = procesarCsvStock(await leerTextoArchivo(archivo));
      const avisos = [];
      // poka-yoke: archivo repetido o más antiguo que el cargado
      if (carga?.archivo && carga.archivo === archivo.name) avisos.push(`Este mismo archivo ya se cargó el ${new Date(carga.cargado_en).toLocaleString('es-PE')}.`);
      const fNuevo = fechaDelNombre(archivo.name);
      const fActual = fechaDelNombre(carga?.archivo);
      if (fNuevo && fActual && fNuevo < fActual) avisos.push(`El archivo es MÁS ANTIGUO (${fNuevo.toLocaleString('es-PE')}) que el stock cargado (${fActual.toLocaleString('es-PE')}).`);
      if (fNuevo && Date.now() - fNuevo > 3 * DIA) avisos.push(`El reporte es de hace ${Math.floor((Date.now() - fNuevo) / DIA)} días.`);
      if (datos?.length && filas.length < datos.length * 0.5) avisos.push(`Trae ${filas.length.toLocaleString()} líneas, menos de la mitad de las ${datos.length.toLocaleString()} actuales. ¿Es el reporte completo?`);
      // códigos del maestro cíclico (copia local) para marcar los SKU sin maestro; sin copia lo calcula el servidor
      let maestro = null;
      try {
        const lista = await localDb.ciclico_maestro.toArray();
        if (lista.length) {
          maestro = new Set();
          lista.forEach((m) => { maestro.add(String(m.sku_code)); maestro.add(String(m.sku_code).replace(/^0+/, '')); });
        }
      } catch { /* sin copia local */ }
      setError('');
      setPrevia({ archivo: archivo.name, filas, resumen: r, avisos, maestro });
    } catch (err) {
      setPrevia(null);
      setError(err.message);
    }
  };

  const subir = async (lineas) => {
    if (!previa || !lineas?.length) return;
    setSubiendo(true);
    setError('');
    try {
      const r = await cargarStock(lineas.map(filaParaSubir), previa.archivo, previa.resumen.filasCsv);
      setOkMsg(`Stock actualizado: ${num(r.filas)} líneas · ${num(r.skus)} SKU · ${num(r.unidades)} unidades${r.sin_maestro ? ` · ${r.sin_maestro} SKU sin maestro (sin UM)` : ''}.`);
      setPrevia(null);
      cargar();
    } catch (err) {
      setError(err.message || 'No se pudo cargar el stock.');
    } finally {
      setSubiendo(false);
    }
  };

  const hayFiltros = JSON.stringify(f) !== JSON.stringify(FILTROS_VACIOS);
  const antiguedad = carga?.dias ?? null;
  const skuElegido = f.sku && resumen.ranking.length === 1 ? resumen.ranking[0] : null;

  const sel = (k, t, lst, fmt = (x) => x) => (
    <label>{t}
      <select value={f[k]} onChange={(e) => set(k, e.target.value)}>
        <option value={TODOS}>Todos</option>
        {lst.map((x) => <option key={x} value={x}>{fmt(x)}</option>)}
      </select>
    </label>
  );

  return (
    <aside className="alm-panel alm-anomalias alm-stock">
      <div className="alm-panel-cab">
        <h3 className={filtrando ? 'alm-stock-filtrando' : undefined}><FaBoxes /> Stock · {filtradas.length.toLocaleString()}</h3>
        <span>
          {puedeCargar ? (
            <button type="button" onClick={() => archivoRef.current?.click()} title="Cargar CSV de inventario"><FaFileUpload /></button>
          ) : (
            <button type="button" title="Solo administradores y supervisores cargan el stock" disabled><FaLock /></button>
          )}
          <button type="button" onClick={cargar} title="Actualizar"><FaSyncAlt /></button>
          <button type="button" onClick={onCerrar} title="Cerrar actividad"><FaTimes /></button>
        </span>
      </div>
      <input ref={archivoRef} type="file" accept=".csv,text/csv" hidden onChange={elegirArchivo} />

      {carga && (
        <p className={`alm-stock-carga ${antiguedad >= 2 ? 'viejo' : ''}`} title={carga.archivo}>
          {antiguedad >= 2 && <FaExclamationTriangle />} Cargado {new Date(carga.cargado_en).toLocaleString('es-PE')}
          {carga.usuario_nombre ? ` por ${carga.usuario_nombre}` : ''}{antiguedad >= 2 ? ` · hace ${antiguedad} días` : ''}
        </p>
      )}
      {datos === null && !error && <p className="alm-ayuda">Cargando stock…</p>}
      {bajando && datos !== null && <p className="alm-stock-bajando"><FaSyncAlt className="alm-girar" /> Hay una carga nueva: descargando…</p>}
      {error && <p className="alm-sin-acceso">{error}<button type="button" className="alm-stock-x" onClick={() => setError('')}><FaTimes /></button></p>}
      {okMsg && <p className="alm-stock-ok"><FaCheckCircle /> {okMsg}</p>}
      {datos?.length === 0 && !error && !previa && (
        <p className="alm-ayuda">Aún no hay stock cargado.{puedeCargar ? ' Usa el botón ⬆ para subir el CSV INVENTORY_DETAILS.' : ''}</p>
      )}

      {previa && (
        <PreviaStock previa={previa} validas={validas} maestro={previa.maestro} subiendo={subiendo} error={error}
          onCancelar={() => { setPrevia(null); setError(''); }} onSubir={subir} />
      )}

      <button type="button" className="alm-stock-plegar" onClick={() => setVerFiltros((v) => !v)}>
        <FaFilter /> {verFiltros ? 'Ocultar filtros' : 'Mostrar filtros'}{hayFiltros ? ' · hay filtros activos' : ''}
      </button>
      {verFiltros && <div className="alm-anom-filtros">
        <label className="alm-col2">SKU
          <span className="alm-stock-buscar"><FaSearch />
            <input list={/[,;]/.test(f.sku) ? undefined : 'alm-stock-skus'} value={f.sku} onChange={(e) => set('sku', e.target.value)}
              onPaste={(e) => pegarListaSkus(e, (v) => set('sku', v))} placeholder="Ej. 2610035829, 2610041177"
              title="Varios SKU: sepáralos con coma (también puedes pegar una columna de Excel)" />
          </span>
          <datalist id="alm-stock-skus">
            {op.skus.map(([s, d]) => <option key={s} value={s}>{d}</option>)}
          </datalist>
        </label>
        <label>Batch
          <input value={f.batch} onChange={(e) => set('batch', e.target.value)} placeholder="Lote" />
        </label>
        <label>Location
          <input value={f.location} onChange={(e) => set('location', e.target.value)} placeholder="01-001 · P5 · R05" />
        </label>
        {sel('um', 'UM', op.um)}
        {sel('fac', 'Factor (sku_fac)', op.fac, (x) => num(x))}
        {sel('negocio', 'Negocio', op.negocio)}
        {sel('negocioDesc', 'Negocio desc.', op.negocioDesc)}
        <label className="alm-col2">Commodity
          <select value={f.commodity} onChange={(e) => set('commodity', e.target.value)}>
            <option value={TODOS}>Todos</option>
            {op.commodity.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
        <label className="alm-col2">Expiry Date
          <select value={f.vence} onChange={(e) => set('vence', e.target.value)}>
            <option value={TODOS}>Todas</option>
            {VENCE.map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        </label>
        <label>Vence desde
          <input type="date" value={f.expDesde} onChange={(e) => set('expDesde', e.target.value)} />
        </label>
        <label>Vence hasta
          <input type="date" value={f.expHasta} min={f.expDesde || undefined} onChange={(e) => set('expHasta', e.target.value)} />
        </label>
        <label className="alm-check-linea">
          <input type="checkbox" checked={f.soloMapa} onChange={(e) => set('soloMapa', e.target.checked)} /> Solo ubicaciones del mapa (sin pisos ni bodegas)
        </label>
        {hayFiltros && <button type="button" className="alm-btn alm-btn-sec" onClick={() => setF(FILTROS_VACIOS)}>Limpiar filtros</button>}
      </div>}

      <div className="alm-anom-kpis">
        <span><b>{resumen.skus.toLocaleString()}</b> SKU</span>
        <span><b>{num(resumen.unidades)}</b> unid.</span>
        <span><b>{resumen.ubicaciones.toLocaleString()}</b> ubic. en el mapa</span>
        {resumen.fuera > 0 && <span title="Pisos, bodegas, recepción, despacho… (no son ubicaciones de rack)"><b>{resumen.fuera.toLocaleString()}</b> líneas fuera del mapa</span>}
        {resumen.vencidos > 0 && <button type="button" className="alm-kpi-rojo" onClick={() => set('vence', f.vence === 'vencido' ? TODOS : 'vencido')}><b>{resumen.vencidos}</b> vencidos</button>}
        {resumen.por30 > 0 && <button type="button" className="alm-kpi-ambar" onClick={() => set('vence', f.vence === '30' ? TODOS : '30')}><b>{resumen.por30}</b> vencen ≤ 30 d</button>}
        {resumen.sinMaestro > 0 && <span className="alm-kpi-gris" title="SKU que no están en el maestro cíclico: sin UM, factor ni negocio"><b>{resumen.sinMaestro}</b> SKU sin maestro</span>}
      </div>

      {skuElegido ? (
        <>
          <h4 className="alm-contadores-sub"><i className="alm-stock-color" style={{ background: colorSku(skuElegido.sku) }} /> {skuElegido.sku} · {num(skuElegido.qty)} {skuElegido.um || ''}</h4>
          <p className="alm-ayuda">{skuElegido.desc}</p>
          <ul className="alm-anom-lista">
            {skuElegido.lineas.slice().sort((a, b) => String(a.location).localeCompare(String(b.location))).slice(0, 80).map((s) => (
              <li key={s.id}>
                <button type="button" className="alm-anom-fila" disabled={!s._enMapa} onClick={() => onEnfocar(s._ubic)} title={s._enMapa ? 'Ver en el mapa' : 'No es una ubicación del mapa'}>
                  <i style={{ background: s._enMapa ? colorSku(s.sku) : '#cbd5e1' }} />
                  <span><FaMapMarkerAlt /> {s.location}{s.batch ? <small> · {s.batch}</small> : null}</span>
                  <b>{num(s.qty_on_hand)}</b>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <h4 className="alm-contadores-sub">SKU con más ubicaciones</h4>
          {!resumen.ranking.length && datos?.length > 0 && <p className="alm-ayuda">No hay stock para estos filtros.</p>}
          <ul className="alm-anom-lista">
            {resumen.ranking.slice(0, 40).map((k) => (
              <li key={k.sku}>
                <button type="button" className="alm-anom-fila" onClick={() => set('sku', k.sku)} title={`${k.desc || ''}\nClic: ver sus ubicaciones`}>
                  <i style={{ background: colorSku(k.sku) }} />
                  <span className="alm-stock-sku"><b>{k.sku}</b><small>{k.desc}</small></span>
                  <b>{k.ubic.size}</b>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  );
}
