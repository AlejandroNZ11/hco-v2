import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  FaLayerGroup, FaTimes, FaSyncAlt, FaFileUpload, FaFileExcel, FaTrashAlt, FaSearch, FaMapMarkerAlt,
  FaExclamationCircle, FaExclamationTriangle, FaInfoCircle, FaChevronDown, FaChevronRight, FaCheckCircle,
} from 'react-icons/fa';
import * as XLSX from 'xlsx';
import { stockAlDia, stockLocal } from '../../services/stockAlmacenService';
import { claveProf, codRack, listaRacks, normalizarUbicacion, separarCodigo } from './almacenModelo';
import {
  SIN_CAT, colorAbc, nombreAbc, rangoCat, borrarAbcLocal, cruzarAbc, guardarAbcLocal, leerAbcLocal, leerArchivoAbc,
} from './abcModelo';
import { coincideTerminos, pegarListaSkus, terminosBusqueda } from './stockCsv';

// Actividad "ABC" del Almacén 3D: el usuario sube un Excel (A = SKU, B = categoría A+, A, B, C…), se cruza con el stock
// y cada ubicación toma el color de la categoría de su SKU principal. Incluye filtros y poka-yokes.
//
// Rendimiento: el Excel se lee en un Web Worker (archivos grandes), el cruce es O(n) con Map por SKU y se
// calcula una sola vez por (stock, clasificación); los filtros solo recorren las ubicaciones ya cruzadas
// (≈10 mil) y el 3D reutiliza el mismo InstancedMesh del modo Stock (1 draw call, color por instancia).

const num = (n) => Number(n || 0).toLocaleString('es-PE', { maximumFractionDigits: 2 });
const ms = (t) => `${t < 10 ? t.toFixed(1) : Math.round(t)} ms`;
const ICONO = { error: FaExclamationCircle, aviso: FaExclamationTriangle, info: FaInfoCircle };

const prepararStock = (lista) => (lista || []).map((s) => ({ ...s, qty_on_hand: Number(s.qty_on_hand) || 0, _ubic: normalizarUbicacion(s.location) }));

export default function PanelABC({ cfg, validas, onCalor, onEnfocar, onCerrar }) {
  const [stock, setStock] = useState(null);
  const [errorStock, setErrorStock] = useState('');
  const [clasif, setClasif] = useState(() => leerAbcLocal()); // { mapa, archivo, fecha, info?, tLectura? }
  const [leyendo, setLeyendo] = useState(false);
  const [error, setError] = useState('');
  const [ocultas, setOcultas] = useState(() => new Set()); // categorías que el filtro esconde
  const [q, setQ] = useState('');
  const [rack, setRack] = useState('');
  const [nivelMaxA, setNivelMaxA] = useState(2);
  const [soloAlertas, setSoloAlertas] = useState(false);
  // SKU con stock que no están en el Excel: por defecto se asumen C (se puede desactivar)
  const [asumirC, setAsumirC] = useState(() => localStorage.getItem('almacen3d.abc.asumirC') !== '0');
  const cambiarAsumirC = (v) => { setAsumirC(v); try { localStorage.setItem('almacen3d.abc.asumirC', v ? '1' : '0'); } catch { /* nada */ } };
  const [abierto, setAbierto] = useState(null);
  const archivoRef = useRef(null);

  // mismo origen de datos que la actividad Stock: copia local al instante y luego la versión del servidor
  const cargarStock = () => {
    stockAlDia()
      .then(({ filas }) => { setErrorStock(''); setStock(prepararStock(filas)); })
      .catch((e) => { setErrorStock(e.message || 'No se pudo leer el stock.'); setStock((s) => s ?? []); });
  };
  useEffect(() => {
    let vivo = true;
    stockLocal().then((l) => { if (vivo && l) setStock((s) => s ?? prepararStock(l.filas)); }).finally(() => vivo && cargarStock());
    return () => { vivo = false; };
  }, []);

  const elegirArchivo = async (e) => {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    setError('');
    if (archivo.size > 150 * 1024 * 1024) return setError('El archivo pesa más de 150 MB.');
    setLeyendo(true);
    const t0 = performance.now();
    try {
      const { mapa, info } = await leerArchivoAbc(archivo);
      const tLectura = performance.now() - t0;
      const guardado = guardarAbcLocal(mapa, archivo.name);
      setClasif({ mapa, info, archivo: archivo.name, fecha: Date.now(), tLectura, guardado });
      setAbierto(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLeyendo(false);
    }
  };

  const quitar = () => { borrarAbcLocal(); setClasif(null); setError(''); };

  // ---------- Cruce (una vez por stock + clasificación) ----------
  const cruce = useMemo(() => {
    if (!stock || !clasif?.mapa) return null;
    return cruzarAbc(stock, clasif.mapa, validas, (cod) => separarCodigo(cod, cfg), asumirC ? 'C' : null);
  }, [stock, clasif, validas, cfg, asumirC]);

  // ---------- Poka-yokes de ubicación (dependen del nivel máximo para A) ----------
  const alertasUbic = useMemo(() => {
    if (!cruce) return null;
    const aAltas = [];
    const cAbajo = [];
    for (const u of cruce.ubicaciones.values()) {
      if (u.cat[0] === 'A' && u.nivel > nivelMaxA) aAltas.push(u); // A+, A y A-
      else if (u.cat !== SIN_CAT && u.cat[0] >= 'C' && u.nivel === 1) cAbajo.push(u); // C, D, E
    }
    const porCod = (a, b) => a.cod.localeCompare(b.cod);
    aAltas.sort(porCod);
    cAbajo.sort(porCod);
    const conAlerta = new Set();
    aAltas.forEach((u) => conAlerta.add(u.cod));
    cAbajo.forEach((u) => conAlerta.add(u.cod));
    cruce.mixtas.forEach((u) => conAlerta.add(u.cod));
    return { aAltas, cAbajo, conAlerta };
  }, [cruce, nivelMaxA]);

  // ---------- Filtros → mapa de colores ----------
  const filtroActual = useMemo(() => ({ ocultas, q, rack, soloAlertas }), [ocultas, q, rack, soloAlertas]);
  const filtro = useDeferredValue(filtroActual); // escribir en el buscador nunca se traba
  const filtrando = filtro !== filtroActual;
  const vista = useMemo(() => {
    if (!cruce) return null;
    const qq = terminosBusqueda(filtro.q); // varios SKU separados por coma
    const rk = filtro.rack;
    const ubic = {};
    const colores = {};
    const lineas = {};
    const prof = {};
    const coloresProf = {};
    const catProf = {};
    const conteo = {};
    let n = 0;
    for (const u of cruce.ubicaciones.values()) {
      if (rk && String(u.rack) !== rk) continue;
      if (filtro.soloAlertas && !alertasUbic.conAlerta.has(u.cod)) continue;
      // con búsqueda de SKU la ubicación muestra solo las líneas buscadas: su color, tooltip y ficha salen del SKU
      // buscado y no del SKU con más cantidad de la ubicación (que puede ser otro)
      let ls = u.lineas;
      let cat = u.cat;
      if (qq.length) {
        ls = u.lineas.filter((l) => coincideTerminos(qq, l.sku));
        if (!ls.length) continue;
        cat = ls.reduce((a, b) => (b.qty_on_hand > a.qty_on_hand ? b : a)).cat;
      }
      if (filtro.ocultas.has(cat)) continue;
      n++;
      conteo[cat] = (conteo[cat] || 0) + 1;
      ubic[u.cod] = 1;
      colores[u.cod] = colorAbc(cat);
      lineas[u.cod] = ls;
      if (u.prof != null) {
        const kp = claveProf(u.rack, u.prof);
        prof[kp] = (prof[kp] || 0) + 1;
        // en planta 2D la profundidad toma la categoría más alta de sus niveles
        if (catProf[kp] == null || rangoCat(cat) < rangoCat(catProf[kp])) { catProf[kp] = cat; coloresProf[kp] = colorAbc(cat); }
      }
    }
    return { ubic, colores, lineas, prof, coloresProf, conteo, n, maxProf: Math.max(1, ...Object.values(prof)) };
  }, [cruce, alertasUbic, filtro]);

  useEffect(() => {
    if (!vista) { onCalor(null); return; }
    onCalor({
      modo: 'abc', ubic: vista.ubic, colores: vista.colores, prof: vista.prof, coloresProf: vista.coloresProf,
      max: 1, maxProf: vista.maxProf, lineas: vista.lineas, nombre: (k) => `${k} ubic.`,
    });
  }, [vista, onCalor]);
  useEffect(() => () => onCalor(null), [onCalor]);

  // ---------- Lista de poka-yokes ----------
  const avisos = useMemo(() => {
    if (!cruce || !clasif) return [];
    const i = clasif.info;
    const L = [];
    const add = (id, nivel, texto, n, items, tipo) => n > 0 && L.push({ id, nivel, texto, n, items, tipo });
    if (i) {
      add('conflictos', 'error', 'SKU repetidos con categorías distintas en el Excel (se usó la primera)', i.nConflictos, i.conflictos, 'conflicto');
      add('invalidas', 'error', 'Filas con categoría inválida (no es A+, A, B, C…)', i.nInvalidas, i.invalidas, 'fila');
      add('sinCat', 'aviso', 'Filas con SKU pero columna B vacía', i.nSinCategoria, i.sinCategoria, 'fila');
      add('sinSku', 'aviso', 'Filas con categoría pero columna A (SKU) vacía', i.sinSku, [], null);
      add('repetidos', 'info', 'SKU repetidos en el Excel (misma o distinta categoría)', i.repetidos, [], null);
      add('numericos', 'info', 'SKU guardados como número en Excel (pueden perder ceros a la izquierda; se cruzan también sin ceros)', i.numericos, [], null);
      if (i.otrasHojas) add('hojas', 'info', `El archivo tiene ${i.otrasHojas + 1} hojas: solo se leyó "${i.hoja}"`, 1, [], null);
      if (i.conColumnasExtra) add('cols', 'info', 'La hoja tiene más columnas: solo se leen A (SKU) y B (categoría)', 1, [], null);
    }
    add('stockSinCat', asumirC ? 'aviso' : 'error', asumirC ? 'SKU con stock que no están en el Excel (asumidos como C)' : 'SKU con stock que no tienen categoría en el Excel', cruce.nStockSinCat, cruce.stockSinCat, 'sku');
    add('excelSinStock', 'aviso', 'SKU del Excel que no existen en el stock actual', cruce.nExcelSinStock, cruce.excelSinStock, 'skuExcel');
    add('aAltas', 'aviso', `Productos A / A+ por encima del nivel ${nivelMaxA} (lejos de la zona de picking)`, alertasUbic.aAltas.length, alertasUbic.aAltas, 'ubic');
    add('cAbajo', 'aviso', 'Productos C (o menor) ocupando el nivel 1 (posición de picking para A)', alertasUbic.cAbajo.length, alertasUbic.cAbajo, 'ubic');
    add('mixtas', 'aviso', 'Ubicaciones con SKU de categorías distintas', cruce.mixtas.length, cruce.mixtas, 'ubic');
    add('fuera', 'info', 'Líneas de stock fuera del mapa (pisos, bodegas…): no se pintan', cruce.fueraMapa, [], null);
    const orden = { error: 0, aviso: 1, info: 2 };
    return L.sort((a, b) => orden[a.nivel] - orden[b.nivel]);
  }, [cruce, clasif, alertasUbic, nivelMaxA, asumirC]);

  const exportar = () => {
    if (!cruce) return;
    const wb = XLSX.utils.book_new();
    const hoja = (nombre, filas) => filas.length && XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(filas), nombre.slice(0, 31));
    hoja('Resumen', avisos.map((a) => ({ Nivel: a.nivel.toUpperCase(), Aviso: a.texto, Cantidad: a.n })));
    hoja('Ubicaciones', [...cruce.ubicaciones.values()].map((u) => ({
      Ubicacion: u.cod, Categoria: u.cat === SIN_CAT ? 'SIN CATEGORIA' : u.cat + (u.principal.asumida ? ' (asumida)' : ''), 'SKU principal': u.principal.sku,
      Cantidad: u.principal.qty_on_hand, Categorias: u.cats, Nivel: u.nivel, Alerta: alertasUbic.conAlerta.has(u.cod) ? 'SI' : '',
    })));
    hoja(asumirC ? 'Stock asumido C' : 'Stock sin categoria', cruce.stockSinCat.map((s) => ({ SKU: s.sku, Categoria: asumirC ? 'C (asumida)' : 'SIN CATEGORIA', Descripcion: s.desc, Cantidad: s.qty, UM: s.um, Ubicaciones: s.ubic.size })));
    hoja('Excel sin stock', cruce.excelSinStock.map((s) => ({ SKU: s.sku, Categoria: s.cat })));
    hoja(`A sobre nivel ${nivelMaxA}`, alertasUbic.aAltas.map((u) => ({ Ubicacion: u.cod, SKU: u.principal.sku, Nivel: u.nivel })));
    hoja('C en nivel 1', alertasUbic.cAbajo.map((u) => ({ Ubicacion: u.cod, SKU: u.principal.sku })));
    hoja('Mixtas', cruce.mixtas.map((u) => ({ Ubicacion: u.cod, Categorias: u.cats, SKUs: u.lineas.map((l) => `${l.sku}(${l.cat})`).join(', ') })));
    if (clasif?.info) {
      hoja('Excel categoria invalida', clasif.info.invalidas.map((x) => ({ Fila: x.fila, SKU: x.sku, Valor: x.valor })));
      hoja('Excel conflictos', clasif.info.conflictos.map((x) => ({ SKU: x.sku, Categorias: x.cats, Usada: x.usada })));
      hoja('Excel sin categoria', clasif.info.sinCategoria.map((x) => ({ Fila: x.fila, SKU: x.sku })));
    }
    XLSX.writeFile(wb, `abc_pokayokes_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const categorias = cruce?.categorias || [];
  const alternarCat = (c) => setOcultas((s) => { const n = new Set(s); n.has(c) ? n.delete(c) : n.add(c); return n.size >= categorias.length ? s : n; });
  const soloCat = (c) => setOcultas(new Set(categorias.filter((x) => x !== c)));
  const racks = useMemo(() => listaRacks(cfg), [cfg]);

  const detalle = (a) => {
    const items = a.items.slice(0, 60);
    return (
      <ul className="alm-anom-detalle">
        {items.map((x, k) => {
          if (a.tipo === 'ubic') return (
            <li key={x.cod}><button type="button" className="alm-abc-link" onClick={() => onEnfocar(x.cod)}>
              <FaMapMarkerAlt /> {x.cod} · {x.principal.sku} {x.mixta ? <em>({x.cats})</em> : <small>nivel {x.nivel}</small>}
            </button></li>
          );
          if (a.tipo === 'sku') return <li key={x.sku}><span><b>{x.sku}</b> · {num(x.qty)} {x.um || ''} · {x.ubic.size} ubic.</span><small>{x.desc}</small></li>;
          if (a.tipo === 'skuExcel') return <li key={x.sku}><span><b>{x.sku}</b> · categoría {x.cat}</span></li>;
          if (a.tipo === 'conflicto') return <li key={x.sku}><span><b>{x.sku}</b> · {x.cats} <small>(se usó {x.usada})</small></span></li>;
          if (a.tipo === 'fila') return <li key={k}><span>Fila {x.fila} · <b>{x.sku}</b>{x.valor != null && <> · “{x.valor}”</>}</span></li>;
          return null;
        })}
        {a.n > items.length && <li><small>… y {num(a.n - items.length)} más (usa Exportar para la lista completa)</small></li>}
      </ul>
    );
  };

  const totalUbic = cruce?.ubicaciones.size || 0;

  return (
    <aside className="alm-panel alm-anomalias alm-stock alm-abc">
      <div className="alm-panel-cab">
        <h3 className={filtrando ? 'alm-stock-filtrando' : undefined}><FaLayerGroup /> ABC{vista ? ` · ${vista.n.toLocaleString()} ubic.` : ''}</h3>
        <span>
          <button type="button" onClick={() => archivoRef.current?.click()} title="Subir Excel ABC (A = SKU, B = categoría)" disabled={leyendo}><FaFileUpload /></button>
          {cruce && <button type="button" onClick={exportar} title="Exportar poka-yokes a Excel"><FaFileExcel /></button>}
          {clasif && <button type="button" onClick={quitar} title="Quitar clasificación"><FaTrashAlt /></button>}
          <button type="button" onClick={cargarStock} title="Actualizar stock"><FaSyncAlt /></button>
          <button type="button" onClick={onCerrar} title="Cerrar actividad"><FaTimes /></button>
        </span>
      </div>
      <input ref={archivoRef} type="file" accept=".xlsx,.xls,.xlsm,.csv" hidden onChange={elegirArchivo} />

      {leyendo && <p className="alm-stock-bajando"><FaSyncAlt className="alm-girar" /> Leyendo Excel…</p>}
      {error && <p className="alm-sin-acceso">{error}<button type="button" className="alm-stock-x" onClick={() => setError('')}><FaTimes /></button></p>}
      {errorStock && <p className="alm-sin-acceso">{errorStock}</p>}
      {stock === null && <p className="alm-ayuda">Cargando stock…</p>}
      {stock?.length === 0 && !errorStock && <p className="alm-ayuda">No hay stock cargado: sube primero el CSV en la actividad Stock.</p>}

      {!clasif && !leyendo && (
        <div className="alm-abc-vacio">
          <p>Sube un Excel con la <b>columna A = SKU</b> y la <b>columna B = categoría</b> (A+, A, B, C…). El encabezado es opcional.</p>
          <table><tbody><tr><th>A</th><th>B</th></tr><tr><td>2610035829</td><td>A+</td></tr><tr><td>2610041177</td><td>C</td></tr></tbody></table>
          <button type="button" className="alm-btn" onClick={() => archivoRef.current?.click()}><FaFileUpload /> Subir Excel ABC</button>
        </div>
      )}

      {clasif && (
        <p className="alm-stock-carga" title={clasif.archivo}>
          {clasif.archivo} · {num(clasif.mapa.size)} SKU clasificados
          {clasif.info?.encabezado && ` · encabezado: ${clasif.info.encabezado}`}
          {clasif.tLectura != null && ` · lectura ${ms(clasif.tLectura)}`}
          {cruce && ` · cruce ${ms(cruce.tCruce)}`}
          {clasif.guardado === false && ' · (muy grande para guardarse en el navegador: solo esta sesión)'}
        </p>
      )}

      {cruce && (
        <>
          <div className="alm-abc-cats">
            {categorias.map((c) => (
              <button key={c} type="button" className={ocultas.has(c) ? '' : 'activo'} onClick={() => alternarCat(c)} onDoubleClick={() => soloCat(c)}
                title={`${nombreAbc(c)} · clic: mostrar/ocultar · doble clic: solo esta`} style={{ '--c': colorAbc(c) }}>
                <i />
                <span><b>{c === SIN_CAT ? 'Sin cat.' : c}</b><small>{num(cruce.skus[c])} SKU · {num(vista?.conteo[c] ?? 0)} ubic.</small></span>
              </button>
            ))}
          </div>
          <p className="alm-ayuda">
            Cobertura: <b>{Math.round(cruce.cobertura * 100)}%</b> de los SKU con stock están en el Excel{asumirC && cruce.nStockSinCat > 0 ? ` (los otros ${num(cruce.nStockSinCat)} se asumen C)` : ''} · {num(totalUbic)} ubicaciones del mapa con stock.
          </p>

          <div className="alm-anom-filtros">
            <label className="alm-col2">SKU
              <span className="alm-stock-buscar"><FaSearch />
                <input value={q} onChange={(e) => setQ(e.target.value)} onPaste={(e) => pegarListaSkus(e, setQ)}
                  placeholder="Ej. 2610035829, 2610041177" title="Varios SKU: sepáralos con coma (también puedes pegar una columna de Excel)" />
              </span>
            </label>
            <label>Rack
              <select value={rack} onChange={(e) => setRack(e.target.value)}>
                <option value="">Todos</option>
                {racks.map((r) => <option key={r} value={String(r)}>{typeof r === 'number' ? `Rack ${codRack(r)}` : r}</option>)}
              </select>
            </label>
            <label title="Productos A por encima de este nivel se marcan como mal ubicados">Nivel máx. para A
              <input type="number" min="1" max="12" value={nivelMaxA} onChange={(e) => setNivelMaxA(Math.max(1, +e.target.value || 1))} />
            </label>
            <label className="alm-check-linea" title="Los SKU con stock que no aparecen en el Excel se pintan y cuentan como C">
              <input type="checkbox" checked={asumirC} onChange={(e) => cambiarAsumirC(e.target.checked)} /> SKU que no están en el Excel = C
            </label>
            <label className="alm-check-linea">
              <input type="checkbox" checked={soloAlertas} onChange={(e) => setSoloAlertas(e.target.checked)} /> Solo ubicaciones con alerta ({num(alertasUbic.conAlerta.size)})
            </label>
            {(ocultas.size > 0 || q || rack || soloAlertas) && (
              <button type="button" className="alm-btn alm-btn-sec" onClick={() => { setOcultas(new Set()); setQ(''); setRack(''); setSoloAlertas(false); }}>Limpiar filtros</button>
            )}
          </div>

          <h4 className="alm-contadores-sub">Poka-yokes</h4>
          {!avisos.length && <p className="alm-stock-ok"><FaCheckCircle /> Sin observaciones: el Excel y el stock cuadran.</p>}
          <ul className="alm-anom-lista">
            {avisos.map((a) => {
              const Icono = ICONO[a.nivel];
              const puede = a.items.length > 0;
              return (
                <li key={a.id}>
                  <button type="button" className={`alm-anom-fila alm-abc-aviso ${a.nivel}`} disabled={!puede}
                    onClick={() => setAbierto((x) => (x === a.id ? null : a.id))}>
                    {puede ? (abierto === a.id ? <FaChevronDown /> : <FaChevronRight />) : <span className="alm-abc-sp" />}
                    <Icono className="alm-abc-ico" />
                    <span>{a.texto}</span>
                    <b>{num(a.n)}</b>
                  </button>
                  {abierto === a.id && detalle(a)}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </aside>
  );
}
