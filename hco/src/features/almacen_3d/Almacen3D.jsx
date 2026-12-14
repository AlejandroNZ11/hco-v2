import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FaWarehouse, FaSave, FaSearch, FaFileExcel, FaFileUpload, FaLock, FaTimes, FaUndoAlt,
  FaClipboardCheck, FaExclamationTriangle, FaTruckLoading, FaDolly, FaShippingFast, FaExchangeAlt, FaChevronLeft, FaChevronRight, FaUsers, FaBoxes, FaLayerGroup,
} from 'react-icons/fa';
import * as XLSX from 'xlsx';
import { cargarConfigAlmacen, guardarConfigAlmacen } from '../../services/almacenService';
import {
  claveProf, codProf, codRack, codigoRackbay, codigoUbicacion, colorCliente, generarCatalogo, infoProfundidad,
  esRackPeligrosos, leerAlturas, leerRack, listaRacks, normalizarUbicacion, separarCodigo, zonaDe,
} from './almacenModelo';
import { AlzadoRack, Planta } from './Vista2D';
import EditorConfig from './EditorConfig';
import ContadoresCiclico from './ContadoresCiclico';
import PanelAnomalias from './PanelAnomalias';
import PanelStock from './PanelStock';
import FichaStock from './FichaStock';
import { nombreAbc } from './abcModelo';

const PanelABC = lazy(() => import('./PanelABC'));
import { obtenerUsuarioCiclico } from '../../services/ciclicoService';
import './almacen.css';

const Vista3D = lazy(() => import('./Vista3D'));
const GaleriaPersonal = lazy(() => import('./GaleriaPersonal'));

const VISTAS = [
  ['planta', '2D Planta'],
  ['rack', '2D Rack'],
  ['3d', '3D'],
  ['config', 'Configurar'],
];

// Carrusel de actividades sobre el almacén. "Cíclico" y "Anomalías" están listas; el resto llegará después.
// libre = la ven todos (no solo administradores y supervisores).
const ACTIVIDADES = [
  { k: 'ciclico', t: 'Cíclico', icono: FaClipboardCheck, lista: true },
  { k: 'anomalias', t: 'Anomalías', icono: FaExclamationTriangle, lista: true, libre: true },
  // Stock: cada SKU de un color en el rack (CSV INVENTORY_DETAILS → tabla stock_almacen)
  { k: 'stock', t: 'Stock', icono: FaBoxes, lista: true, libre: true },
  // ABC: Excel (A = SKU, B = categoría) cruzado con el stock; cada ubicación del color de su categoría
  { k: 'abc', t: 'ABC', icono: FaLayerGroup, lista: true, libre: true },
  // Personal: abre una ventana con los uniformes 3D (no cambia la actividad del mapa)
  { k: 'personal', t: 'Personal', icono: FaUsers, lista: true, libre: true, ventana: true },
  { k: 'recepcion', t: 'Recepción', icono: FaTruckLoading },
  { k: 'picking', t: 'Picking', icono: FaDolly },
  { k: 'despacho', t: 'Despacho', icono: FaShippingFast },
  { k: 'reposicion', t: 'Reposición', icono: FaExchangeAlt },
];
const MSG_SIN_ACCESO_ACT = 'Solo administradores y supervisores pueden ver la actividad de los contadores.';

const MSG_SIN_ACCESO = 'No tienes acceso: solo el rol Superadministrador puede configurar el almacén.';

// Rol del usuario con sesión (mismo origen que el menú: authUser en local/sessionStorage)
const esSuperAdmin = () => {
  try {
    const u = JSON.parse(localStorage.getItem('authUser') || sessionStorage.getItem('authUser') || 'null');
    const rol = String(u?.rol || u?.role || u?.roles?.nombre || '').toUpperCase().replace(/[\s_-]+/g, '');
    return rol === 'SUPERADMIN';
  } catch {
    return false;
  }
};

const sinTildes = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// Lee un Excel de ocupación. Necesita una columna "Ubicación"; opcionales SKU, Cliente y Cantidad.
const leerOcupacion = async (archivo) => {
  const wb = XLSX.read(await archivo.arrayBuffer(), { type: 'array' });
  const filas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  if (!filas.length) throw new Error('El archivo está vacío.');
  const cols = Object.keys(filas[0]);
  const buscar = (...claves) => cols.find((c) => claves.some((k) => sinTildes(c).includes(k)));
  const cUbi = buscar('ubic', 'location');
  if (!cUbi) throw new Error('No se encontró la columna "Ubicación".');
  const cSku = buscar('sku', 'item', 'articulo', 'codigo');
  const cCli = buscar('cliente', 'propietario', 'compan', 'owner');
  const cCant = buscar('cant', 'unid', 'qty');
  const datos = {};
  const malas = new Set();
  filas.forEach((f) => {
    const cod = normalizarUbicacion(f[cUbi]);
    if (!cod) {
      if (String(f[cUbi]).trim()) malas.add(String(f[cUbi]).trim());
      return;
    }
    const d = (datos[cod] ||= { skus: [], unidades: 0, cliente: '' });
    const sku = cSku ? String(f[cSku]).trim() : '';
    if (sku && !d.skus.includes(sku)) d.skus.push(sku);
    d.unidades += cCant ? Number(f[cCant]) || 0 : 0;
    if (cCli && !d.cliente) d.cliente = String(f[cCli]).trim();
  });
  return { datos, malas: [...malas] };
};

export default function Almacen3D() {
  const [cfg, setCfgInterno] = useState(null);
  const [guardada, setGuardada] = useState(null);
  const [origen, setOrigen] = useState('');
  const [aviso, setAviso] = useState('');
  const [guardando, setGuardando] = useState(false);
  // Solo el rol SUPERADMIN configura el almacén; los demás solo miran.
  const [puedeConfigurar] = useState(esSuperAdmin);
  const [vista, setVista] = useState(() => {
    const v = localStorage.getItem('almacen3d.vista') || 'planta';
    return v === 'config' && !esSuperAdmin() ? 'planta' : v;
  });
  const [rack, setRack] = useState(1);
  const [seleccion, setSeleccion] = useState(null); // código de ubicación RR-PPP-N
  const [selProf, setSelProf] = useState(null); // { rack, prof }
  const [busqueda, setBusqueda] = useState('');
  const [ocupacion, setOcupacion] = useState({});
  const [infoOcupacion, setInfoOcupacion] = useState('');
  const modoColor = 'cliente'; // futuro: condición, rotación
  const [tip, setTip] = useState(null);
  const archivoRef = useRef(null);
  const carruselRef = useRef(null);
  const [verActividades] = useState(() => obtenerUsuarioCiclico().esAdmin);
  const [actividad, setActividad] = useState(null); // 'ciclico' | 'anomalias' | null
  const [verPersonal, setVerPersonal] = useState(false); // ventana con los uniformes 3D
  const cerrarPersonal = useCallback(() => setVerPersonal(false), []);
  const [personas, setPersonas] = useState(null);
  const [enfoque, setEnfoque] = useState(null);
  const [calorAnom, setCalorAnom] = useState(null); // mapa de calor de anomalías { ubic, prof, max, maxProf }
  const [calorStock, setCalorStock] = useState(null); // stock por ubicación { ubic, colores, lineas, … }
  const [calorAbc, setCalorAbc] = useState(null); // clasificación ABC por ubicación { ubic, colores, lineas, … }
  const calor = actividad === 'anomalias' ? calorAnom : actividad === 'stock' ? calorStock : actividad === 'abc' ? calorAbc : null;

  useEffect(() => {
    cargarConfigAlmacen().then((r) => {
      setCfgInterno(r.config);
      setGuardada(JSON.stringify(r.config));
      setOrigen(r.origen);
      if (r.aviso) setAviso(r.aviso);
    });
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('almacen3d.vista', vista);
    } catch { /* ignorar */ }
  }, [vista]);

  const setCfg = useCallback((upd) => setCfgInterno((c) => (typeof upd === 'function' ? upd(c) : upd)), []);
  const sucia = cfg && JSON.stringify(cfg) !== guardada;

  const catalogo = useMemo(() => (cfg ? generarCatalogo(cfg) : []), [cfg]);
  const validas = useMemo(() => new Set(catalogo.map((u) => u.codigo)), [catalogo]);
  const clientes = useMemo(() => [...new Set(Object.values(ocupacion).map((d) => d.cliente).filter(Boolean))].sort(), [ocupacion]);
  const ocupadas = useMemo(() => Object.keys(ocupacion).filter((c) => validas.has(c)).length, [ocupacion, validas]);
  const fueraDeCatalogo = useMemo(() => Object.keys(ocupacion).filter((c) => !validas.has(c)), [ocupacion, validas]);

  const guardar = async () => {
    setGuardando(true);
    const r = await guardarConfigAlmacen(cfg);
    setGuardando(false);
    setGuardada(JSON.stringify(cfg));
    setOrigen(r.ok ? 'nube' : 'local');
    setAviso(r.ok ? '' : r.aviso);
  };

  const descartar = () => setCfgInterno(JSON.parse(guardada));

  const elegirActividad = (a) => {
    if (!a.lista) return setAviso(`${a.t}: próximamente.`);
    if (!verActividades && !a.libre) return setAviso(MSG_SIN_ACCESO_ACT);
    if (a.ventana) return setVerPersonal(true);
    if (actividad === a.k) return setActividad(null);
    setActividad(a.k);
    // en planta 2D también se ven los contadores; anomalías y stock se ven también en 2D Rack
    if (vista === 'config' || (vista === 'rack' && a.k === 'ciclico')) setVista('3d');
  };
  const moverCarrusel = (d) => carruselRef.current?.scrollBy({ left: d * 220, behavior: 'smooth' });
  const enfocar = useCallback((ubic) => {
    setVista((v) => (v === 'planta' ? v : '3d')); // en planta 2D se desplaza hasta el punto
    setEnfoque({ ubic, n: Date.now() }); // n = repetir el mismo enfoque
  }, []);
  // desde el panel de anomalías: en 2D Rack muestra su rack; si no, la lleva a la vista y la marca
  const enfocarAnomalia = useCallback((ubic) => {
    const { rack: r } = separarCodigo(ubic, cfg);
    setSeleccion(ubic);
    setRack(r);
    if (vista !== 'rack') enfocar(ubic);
  }, [cfg, vista, enfocar]);

  const seleccionarUbicacion = useCallback((cod) => {
    const { rack: r, prof: p } = separarCodigo(cod, cfg);
    setSeleccion(cod);
    if (p != null) setSelProf({ rack: r, prof: p });
    setRack(r);
  }, [cfg]);

  const seleccionarProf = useCallback((r, p) => {
    setSelProf({ rack: r, prof: p });
    setSeleccion(null);
    setRack(r);
  }, []);

  const hover = useCallback((texto, x, y) => setTip(texto ? { texto, x, y } : null), []);
  const hover3d = useCallback(
    (cod, x, y) => {
      if (!cod) return setTip(null);
      if (calor?.modo === 'abc') {
        const ls = calor.lineas[cod];
        if (!ls) return setTip({ texto: `${cod} · sin stock / filtrada`, x, y });
        const p = ls.reduce((a, b) => (b.qty_on_hand > a.qty_on_hand ? b : a));
        const cats = [...new Set(ls.map((l) => l.cat))].join(' / ');
        return setTip({ texto: `${cod} · ${nombreAbc(p.cat)}${p.asumida && p.cat !== '-' ? ' (asumida: no está en el Excel)' : ''} · ${p.sku} · ${String(p.descripcion || '').slice(0, 36)} · ${p.qty_on_hand.toLocaleString()} ${p.um || ''}${ls.length > 1 ? ` · ${ls.length} líneas (${cats})` : ''}`, x, y });
      }
      if (calor?.modo === 'stock') {
        const ls = calor.lineas[cod];
        if (!ls) return setTip({ texto: `${cod} · sin stock`, x, y });
        const p = ls.reduce((a, b) => (b.qty_on_hand > a.qty_on_hand ? b : a));
        const otros = new Set(ls.map((l) => l.sku)).size - 1;
        return setTip({ texto: `${cod} · ${p.sku} · ${String(p.descripcion || '').slice(0, 40)} · ${p.qty_on_hand.toLocaleString()} ${p.um || ''}${otros > 0 ? ` · +${otros} SKU` : ''}`, x, y });
      }
      const d = ocupacion[cod];
      const na = calor?.ubic[cod];
      const extra = calor ? ` · ${na || 0} anomalía${na === 1 ? '' : 's'}` : '';
      setTip({ texto: (d ? `${cod} · ${d.cliente || 'Sin cliente'} · ${d.skus.length} SKU · ${d.unidades} und` : cod) + extra, x, y });
    },
    [ocupacion, calor],
  );

  const buscar = (e) => {
    e.preventDefault();
    const cod = normalizarUbicacion(busqueda);
    if (!cod) return setAviso('Formato: RR-PPP-N, ej. 07-007-3 o P2-007-1 (rackbay: R03043)');
    if (!validas.has(cod)) return setAviso(`${cod} no existe en la configuración actual.`);
    setAviso('');
    seleccionarUbicacion(cod);
    if (vista === 'config' || vista === 'planta') setVista('rack');
  };

  const cargarArchivo = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const { datos, malas } = await leerOcupacion(f);
      setOcupacion(datos);
      setInfoOcupacion(`${f.name}: ${Object.keys(datos).length} ubicaciones con stock${malas.length ? ` · ${malas.length} códigos no reconocidos` : ''}`);
    } catch (err) {
      setAviso(err.message);
    }
  };

  const exportarCatalogo = () => {
    const filas = catalogo.map((u) => ({
      Ubicacion: u.codigo, Tipo: u.rackbay ? 'Rackbay' : 'Rack', Rack: codRack(u.rack),
      Profundidad: u.rackbay ? String(u.prof).padStart(2, '0') : codProf(u.prof), Nivel: u.nivel, Pallets: u.pallets,
      'En ubicación': u.rackbay ? `${codigoUbicacion(u.rack, u.rackbay.desde, u.rackbay.nivel)}${u.rackbay.ocupa > 1 ? ` a ${codProf(u.rackbay.desde + u.rackbay.ocupa - 1)}` : ''}` : '',
    }));
    const ws = XLSX.utils.json_to_sheet(filas);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Ubicaciones');
    XLSX.writeFile(wb, `ubicaciones_almacen_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  // Edición rápida de la profundidad seleccionada
  const editarProf = (cambios) =>
    setCfg((c) => {
      const k = claveProf(selProf.rack, selProf.prof);
      const d = { ...(c.posiciones[k] || {}), ...cambios };
      Object.keys(d).forEach((x) => (d[x] == null || d[x] === false) && delete d[x]);
      const posiciones = { ...c.posiciones };
      if (Object.keys(d).length) posiciones[k] = d;
      else delete posiciones[k];
      return { ...c, posiciones };
    });

  if (!cfg) return <div className="alm-wrapper"><p className="alm-cargando">Cargando almacén…</p></div>;

  const infoSel = selProf ? infoProfundidad(cfg, selProf.rack, selProf.prof) : null;

  return (
    <div className="alm-wrapper">
      <header className="alm-header">
        <div className="alm-titulo">
          <span className="alm-icono"><FaWarehouse /></span>
          <div>
            <h1>Almacén 3D y 2D</h1>
            <p>
              {cfg.racks} racks · {catalogo.length.toLocaleString()} ubicaciones
              {Object.keys(ocupacion).length > 0 && ` · ocupadas ${ocupadas.toLocaleString()} (${Math.round((ocupadas / catalogo.length) * 100)}%)`}
              <span className={`alm-badge alm-badge-${origen}`}>{origen === 'nube' ? 'Guardado en la nube' : origen === 'local' ? 'Solo en este navegador' : 'Configuración inicial'}</span>
            </p>
          </div>
        </div>
        <div className="alm-acciones">
          <form onSubmit={buscar} className="alm-buscar">
            <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Buscar 07-007-3" />
            <button type="submit" title="Buscar"><FaSearch /></button>
          </form>
          <button type="button" className="alm-btn alm-btn-sec" onClick={() => archivoRef.current?.click()} title="Excel con columna Ubicación (y opcional SKU, Cliente, Cantidad)">
            <FaFileUpload /> Cargar ocupación
          </button>
          <input ref={archivoRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={cargarArchivo} />
          <button type="button" className="alm-btn alm-btn-sec" onClick={exportarCatalogo}><FaFileExcel /> Exportar ubicaciones</button>
          {puedeConfigurar && sucia && <button type="button" className="alm-btn alm-btn-sec" onClick={descartar}><FaUndoAlt /> Descartar</button>}
          {puedeConfigurar && (
            <button type="button" className="alm-btn" disabled={!sucia || guardando} onClick={guardar}>
              <FaSave /> {guardando ? 'Guardando…' : sucia ? 'Guardar cambios' : 'Guardado'}
            </button>
          )}
        </div>
      </header>

      {aviso && <div className="alm-aviso">{aviso}<button type="button" onClick={() => setAviso('')}><FaTimes /></button></div>}
      {infoOcupacion && (
        <div className="alm-info">
          {infoOcupacion}
          {fueraDeCatalogo.length > 0 && ` · ${fueraDeCatalogo.length} con stock fuera de la configuración (ej. ${fueraDeCatalogo.slice(0, 3).join(', ')})`}
          <button type="button" onClick={() => { setOcupacion({}); setInfoOcupacion(''); }}><FaTimes /> Quitar</button>
        </div>
      )}

      <nav className="alm-tabs">
        {VISTAS.map(([k, t]) => {
          const bloqueado = k === 'config' && !puedeConfigurar;
          return (
            <button key={k} type="button" title={bloqueado ? MSG_SIN_ACCESO : undefined}
              className={`${vista === k ? 'activo' : ''} ${bloqueado ? 'bloqueado' : ''}`}
              aria-disabled={bloqueado || undefined}
              onClick={() => (bloqueado ? setAviso(MSG_SIN_ACCESO) : setVista(k))}>
              {bloqueado && <FaLock />} {t}
            </button>
          );
        })}
        {vista === 'rack' && (
          <select value={rack} onChange={(e) => setRack(leerRack(e.target.value))} className="alm-sel-rack">
            {listaRacks(cfg).map((r) => <option key={r} value={r}>{esRackPeligrosos(r) ? `${zonaDe(cfg, r) === 'medicos' ? 'Médicos' : 'Peligrosos'} ${r}` : `Rack ${codRack(r)}`}</option>)}
          </select>
        )}
        {(vista === '3d' || vista === 'rack') && clientes.length > 0 && (
          <span className="alm-leyenda">
            {clientes.slice(0, 12).map((c) => (
              <span key={c}><i style={{ background: colorCliente(clientes, c) }} />{c}</span>
            ))}
          </span>
        )}
        {vista === 'planta' && (
          <span className="alm-leyenda">
            {Object.keys(ocupacion).length ? (
              <>
                <span><i style={{ background: '#e2e8f0' }} />Vacía</span>
                <span><i style={{ background: '#22c55e' }} />&lt; 50%</span>
                <span><i style={{ background: '#eab308' }} />50–79%</span>
                <span><i style={{ background: '#ef4444' }} />≥ 80%</span>
              </>
            ) : (
              <span>El número = niveles de altura · azul más oscuro = más niveles</span>
            )}
            <span><i className="alm-i-puente" />Puente</span>
            <span><i className="alm-i-cambio" />Cambio puntual</span>
          </span>
        )}
      </nav>

      <div className="alm-actividades">
        <button type="button" className="alm-act-flecha" onClick={() => moverCarrusel(-1)} aria-label="Anterior"><FaChevronLeft /></button>
        <div className="alm-act-pista" ref={carruselRef}>
          {ACTIVIDADES.map((a) => {
            const Icono = a.icono;
            const bloqueada = a.lista && !a.libre && !verActividades;
            return (
              <button key={a.k} type="button" onClick={() => elegirActividad(a)}
                className={`alm-act ${actividad === a.k || (a.ventana && verPersonal) ? 'activo' : ''} ${a.lista ? '' : 'pronto'}`}
                title={!a.lista ? 'Próximamente' : bloqueada ? MSG_SIN_ACCESO_ACT : `Ver ${a.t} en el almacén`}>
                <Icono className="alm-act-icono" />
                <span>{a.t}</span>
                {!a.lista && <small>Próximamente</small>}
                {bloqueada && <FaLock className="alm-act-candado" />}
              </button>
            );
          })}
        </div>
        <button type="button" className="alm-act-flecha" onClick={() => moverCarrusel(1)} aria-label="Siguiente"><FaChevronRight /></button>
      </div>

      {verPersonal && (
        <Suspense fallback={null}>
          <GaleriaPersonal onCerrar={cerrarPersonal} />
        </Suspense>
      )}

      <div className="alm-cuerpo">
        <main className="alm-lienzo">
          {vista === 'planta' && (
            <Planta cfg={cfg} ocupacion={ocupacion} seleccionProf={selProf ? claveProf(selProf.rack, selProf.prof) : null}
              onSeleccionarProf={seleccionarProf} onHover={hover}
              personas={actividad === 'ciclico' ? personas : null} enfoque={enfoque} calor={calor} />
          )}
          {vista === 'rack' && (
            <AlzadoRack cfg={cfg} rack={rack} ocupacion={ocupacion} clientes={clientes} seleccion={seleccion}
              seleccionProf={selProf ? claveProf(selProf.rack, selProf.prof) : null}
              onSeleccionar={seleccionarUbicacion} onSeleccionarProf={seleccionarProf} onHover={hover} calor={calor} />
          )}
          {vista === '3d' && (
            <Suspense fallback={<p className="alm-cargando">Cargando 3D…</p>}>
              <Vista3D cfg={cfg} ocupacion={ocupacion} clientes={clientes} modoColor={modoColor}
                seleccion={seleccion} onSeleccionar={seleccionarUbicacion} onHover={hover3d}
                personas={actividad === 'ciclico' ? personas : null} enfoque={enfoque} calor={calor} />
            </Suspense>
          )}
          {vista === 'config' && puedeConfigurar && <EditorConfig cfg={cfg} setCfg={setCfg} />}
          {actividad === 'stock' && vista !== 'config' && seleccion && calorStock?.lineas[seleccion] && (
            <FichaStock key={seleccion} codigo={seleccion} lineas={calorStock.lineas[seleccion]} cfg={cfg}
              onCerrar={() => { setSeleccion(null); setSelProf(null); }} />
          )}
        </main>

        {actividad === 'ciclico' && verActividades && vista !== 'config' && (
          <ContadoresCiclico validas={validas} onPersonas={setPersonas} onEnfocar={enfocar} onCerrar={() => setActividad(null)} />
        )}

        {actividad === 'anomalias' && vista !== 'config' && (
          <PanelAnomalias cfg={cfg} validas={validas} onCalor={setCalorAnom} onEnfocar={enfocarAnomalia} onCerrar={() => setActividad(null)} />
        )}

        {actividad === 'abc' && vista !== 'config' && (
          <Suspense fallback={null}>
            <PanelABC cfg={cfg} validas={validas} onCalor={setCalorAbc} onEnfocar={enfocarAnomalia} onCerrar={() => setActividad(null)} />
          </Suspense>
        )}

        {actividad === 'stock' && vista !== 'config' && (
          <PanelStock cfg={cfg} validas={validas} puedeCargar={verActividades} onCalor={setCalorStock} onEnfocar={enfocarAnomalia} onCerrar={() => setActividad(null)} />
        )}

        {selProf && vista !== 'config' && infoSel && !(actividad === 'stock' && seleccion && calorStock?.lineas[seleccion]) && (
          <aside className="alm-panel">
            <div className="alm-panel-cab">
              <h3>{claveProf(selProf.rack, selProf.prof)}</h3>
              <button type="button" onClick={() => { setSelProf(null); setSeleccion(null); }}><FaTimes /></button>
            </div>
            <p className="alm-ayuda">
              Rack {codRack(selProf.rack)} · Profundidad {codProf(selProf.prof)}
              {` · Altura ${infoSel.altura} niveles base`}
              {infoSel.puente && ` · Puente: existe desde el nivel ${infoSel.desde}`}
              {infoSel.enrejado && (infoSel.enrejadoHasta ? ` · Enrejado hasta el nivel ${infoSel.enrejadoHasta}` : ' · Enrejado')}
              {` · ${infoSel.pallets} pallet${infoSel.pallets > 1 ? 's' : ''} por ubicación`}
              {infoSel.rackbay && ` · Rackbay en el nivel ${infoSel.rackbay.nivel}${infoSel.rackbay.propio ? '' : ` (del rack ${codRack(infoSel.rackbay.rack)})`}`}
            </p>
            {!puedeConfigurar && <p className="alm-sin-acceso"><FaLock /> Solo lectura. No tienes acceso para editar.</p>}
            {puedeConfigurar && <div className="alm-panel-edit">
              <label>Niveles
                <input type="number" min="1" value={infoSel.niveles}
                  onChange={(e) => { const n = parseInt(e.target.value, 10); if (n >= 1) editarProf({ niveles: n, alturas: null }); }} />
              </label>
              <label>Alturas (abajo → arriba)
                <input key={`${claveProf(selProf.rack, selProf.prof)}-${infoSel.alturas.join(',')}`} type="text" className="alm-in-alturas"
                  defaultValue={infoSel.alturasPersonalizadas ? infoSel.alturas.join(', ') : ''}
                  placeholder={`iguales (suma ${infoSel.altura})`}
                  onBlur={(e) => {
                    const t = e.target.value.trim();
                    if (!t) return editarProf({ alturas: null });
                    const a = leerAlturas(t);
                    const suma = a ? a.reduce((s, x) => s + x, 0) : 0;
                    if (!a || a.length !== infoSel.niveles || Math.abs(suma - infoSel.altura) > 0.01) {
                      setAviso(`Alturas: ${infoSel.niveles} números que sumen ${infoSel.altura} (ej. ${infoSel.niveles === 4 && infoSel.altura === 6 ? '1,1,2,2' : 'iguales'})`);
                      e.target.value = infoSel.alturasPersonalizadas ? infoSel.alturas.join(', ') : '';
                      return;
                    }
                    editarProf({ alturas: a });
                  }} />
              </label>
              <label>Pallets por ubicación
                <select value={infoSel.pallets} onChange={(e) => editarProf({ pallets: +e.target.value })}>
                  {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label className="alm-check">
                <input type="checkbox" checked={infoSel.inactiva} onChange={(e) => editarProf({ inactiva: e.target.checked })} /> Inactiva
              </label>
              {infoSel.cambiada && <button type="button" className="alm-btn alm-btn-sec" onClick={() => editarProf({ niveles: null, inactiva: null, alturas: null, pallets: null })}>Volver al general</button>}
            </div>}
            <ul className="alm-niveles">
              {Array.from({ length: infoSel.niveles }, (_, i) => infoSel.niveles - i).map((n) => {
                const rb = infoSel.rackbay?.nivel === n ? infoSel.rackbay : null;
                if (rb) {
                  // nivel del rackbay: sus ubicaciones propias, de la profundidad 01 (pasillo) hacia atrás
                  const posiciones = Array.from({ length: rb.ultima - rb.primera + 1 }, (_, k) => rb.primera + k);
                  return (
                    <li key={n} className="alm-rackbay">
                      <b>{codigoUbicacion(selProf.rack, selProf.prof, n)}</b>
                      <span>Rackbay R{codRack(rb.rack)} · {rb.niveles} niveles × {rb.profundidades} profundidades</span>
                      <div className="alm-rb-grid" style={{ gridTemplateColumns: `repeat(${posiciones.length}, 1fr)` }}>
                        {Array.from({ length: rb.niveles }, (_, i) => rb.niveles - i).flatMap((nb) => posiciones.map((pos) => {
                          const c = codigoRackbay(rb.rack, pos, nb);
                          const d = ocupacion[c];
                          return (
                            <button type="button" key={c} title={d ? `${c} · ${d.cliente || 'Sin cliente'} · ${d.skus.length} SKU` : c}
                              className={`${seleccion === c ? 'sel' : ''} ${d ? 'ocupada' : ''}`}
                              onClick={(e) => { e.stopPropagation(); seleccionarUbicacion(c); }}>{String(pos).padStart(2, '0')}{nb}</button>
                          );
                        }))}
                      </div>
                    </li>
                  );
                }
                const cod = codigoUbicacion(selProf.rack, selProf.prof, n);
                const existe = !infoSel.inactiva && n >= infoSel.desde;
                const d = ocupacion[cod];
                return (
                  <li key={n} className={`${seleccion === cod ? 'sel' : ''} ${existe ? '' : 'no-existe'}`} onClick={() => existe && seleccionarUbicacion(cod)}>
                    <b>{cod}</b>
                    <span>{!existe ? (infoSel.puente ? 'Puente' : 'No existe') : d ? `${d.cliente || 'Sin cliente'} · ${d.skus.length} SKU · ${d.unidades} und` : Object.keys(ocupacion).length ? 'Vacía' : ''}</span>
                    {d?.skus?.length > 0 && seleccion === cod && <small>{d.skus.slice(0, 10).join(', ')}{d.skus.length > 10 ? '…' : ''}</small>}
                  </li>
                );
              })}
            </ul>
            {puedeConfigurar && sucia && <p className="alm-msg">Hay cambios sin guardar.</p>}
          </aside>
        )}
      </div>

      {tip && <div className="alm-tip" style={{ left: tip.x + 14, top: tip.y + 14 }}>{tip.texto}</div>}
    </div>
  );
}
