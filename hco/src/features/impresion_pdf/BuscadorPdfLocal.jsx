import { useEffect, useRef, useState } from 'react';
import {
  FaCheckCircle,
  FaDesktop,
  FaDownload,
  FaExclamationTriangle,
  FaExternalLinkAlt,
  FaLock,
  FaPrint,
  FaSave,
  FaSyncAlt,
  FaUndo,
} from 'react-icons/fa';
import './BuscadorPdfLocal.css';

/*
 * React solo es el PUNTO DE ACTIVACIÓN del buscador local en Python.
 *
 *   [Botón] -> hcoprint://abrir/?r=<reglas> -> Windows ejecuta pythonw busqueda_OC.py
 *           -> Flask abre su propia interfaz en http://127.0.0.1:5050-5059
 *
 * Las reglas de impresión se configuran aquí (por usuario) y viajan en el
 * protocolo; el Python las guarda en su config.json y las aplica al imprimir.
 */

const ROLES_PERMITIDOS = ['ADMIN', 'SUPERVISOR', 'SUPERADMIN'];
const PUERTOS = Array.from({ length: 10 }, (_, i) => 5050 + i);
const ESPERA_MAX_SEG = 30; // cerrar copias anteriores + Python + Flask + pypdf (~10 s)
const ESPERA_SIN_TOKEN_SEG = 20; // motor antiguo instalado (no entiende el token)
const LS_PUERTO = 'hcoBuscadorPdfPuerto';
const LS_REGLAS = 'hcoBuscadorPdfReglas';

// Modos que entiende busqueda_OC.py (PRINT_MODES)
const MODOS = [
  { key: 'simplex', label: 'Normal · una cara' },
  { key: 'duplex', label: 'Dúplex · ambas caras' },
  { key: 'mixto', label: 'Dúplex + última hoja normal' },
  { key: 'nup', label: '2 páginas por cara · dúplex' },
  { key: 'nup_simplex', label: '2 páginas por cara · una cara' },
];
const MODO_LABEL = Object.fromEntries(MODOS.map((m) => [m.key, m.label]));

const TRAMOS = [
  { key: '1', label: '1 página' },
  { key: '2', label: '2 páginas' },
  { key: '3', label: '3 páginas' },
  { key: '4', label: '4 páginas o más' },
];
const REGLAS_DEFAULT = { 1: 'simplex', 2: 'duplex', 3: 'mixto', 4: 'nup' };

const ARCHIVOS_ZIP = [
  { ruta: '/hcoprint/busqueda_OC.py', nombre: 'busqueda_OC.py', firma: '# -*- coding' },
  { ruta: '/hcoprint/registrar_buscador.bat', nombre: 'registrar_buscador.bat', firma: '@echo off' },
];

function getStoredAuthUser() {
  const raw = localStorage.getItem('authUser') || sessionStorage.getItem('authUser');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

const claveUsuario = (u) => String(u?.id || u?.dni || u?.usuario || u?.nombre || 'anonimo');

function leerReglas(usuarioKey) {
  try {
    const guardadas = JSON.parse(localStorage.getItem(`${LS_REGLAS}:${usuarioKey}`) || 'null');
    if (guardadas && TRAMOS.every((t) => MODO_LABEL[guardadas[t.key]])) return guardadas;
  } catch { /* reglas corruptas → default */ }
  return { ...REGLAS_DEFAULT };
}

const mismasReglas = (a, b) => TRAMOS.every((t) => a[t.key] === b[t.key]);

/** Texto del ejemplo para el tramo (3 págs. en "mixto" = 1-2 dúplex + 3 normal). */
function detalleTramo(tramo, modo) {
  if (modo !== 'mixto') return MODO_LABEL[modo];
  if (tramo === '1') return 'Normal · una cara';
  if (tramo === '2') return 'Dúplex · ambas caras';
  if (tramo === '3') return 'Págs 1-2 dúplex + pág 3 normal';
  return 'Pares en dúplex + última hoja normal si es impar';
}

const esMovil = () =>
  window.matchMedia('(max-width: 768px)').matches || /Android|iPhone|iPad/i.test(navigator.userAgent);

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/** ¿Hay algo escuchando en ese puerto? (no-cors: solo comprueba que contestó). */
async function puertoVivo(puerto) {
  try {
    await fetch(`http://127.0.0.1:${puerto}/api/ping`, {
      mode: 'no-cors',
      cache: 'no-store',
      signal: AbortSignal.timeout(500),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * ¿Este puerto es la copia NUEVA abierta por este clic? El motor devuelve una
 * imagen 1x1 solo si el token coincide; así no confundimos la copia nueva con
 * una anterior que el propio motor está cerrando en ese momento.
 */
function esCopiaDelClic(puerto, token) {
  return new Promise((resolve) => {
    const img = new Image();
    const fin = (ok) => {
      clearTimeout(t);
      img.onload = img.onerror = null;
      resolve(ok);
    };
    const t = setTimeout(() => fin(false), 1500);
    img.onload = () => fin(true);
    img.onerror = () => fin(false);
    img.src = `http://127.0.0.1:${puerto}/api/lanzado/${token}.gif?_=${Date.now()}`;
  });
}

async function buscarCopiaDelClic(token) {
  const vivos = (await Promise.all(PUERTOS.map(async (p) => ((await puertoVivo(p)) ? p : null))))
    .filter(Boolean);
  for (const p of vivos) {
    if (await esCopiaDelClic(p, token)) {
      localStorage.setItem(LS_PUERTO, String(p));
      return p;
    }
  }
  return null;
}

const nuevoToken = () =>
  (crypto.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^a-zA-Z0-9]/g, '');

/** Busca el buscador en 5050-5059, empezando por el último puerto conocido. */
async function buscarMotor() {
  const guardado = Number(localStorage.getItem(LS_PUERTO));
  const orden = guardado ? [guardado, ...PUERTOS.filter((p) => p !== guardado)] : PUERTOS;
  for (const p of orden) {
    if (await puertoVivo(p)) {
      localStorage.setItem(LS_PUERTO, String(p));
      return p;
    }
  }
  return null;
}

export default function BuscadorPdfLocal() {
  const [authUser] = useState(getStoredAuthUser);
  const rol = String(authUser?.rol || '').trim().toUpperCase();
  const usuarioKey = claveUsuario(authUser);
  const permitido = ROLES_PERMITIDOS.includes(rol);

  // inactivo | abriendo | abierto | sin_respuesta | comprobando
  const [estado, setEstado] = useState('inactivo');
  const [puerto, setPuerto] = useState(null);
  const [segundos, setSegundos] = useState(0);
  const [descargando, setDescargando] = useState(false);
  const [errorZip, setErrorZip] = useState('');
  const [reglasGuardadas, setReglasGuardadas] = useState(() => leerReglas(usuarioKey));
  const [reglas, setReglas] = useState(() => leerReglas(usuarioKey));
  const [aviso, setAviso] = useState('');
  const [movil] = useState(esMovil);
  const cancelado = useRef(false);

  useEffect(() => {
    cancelado.current = false; // StrictMode monta/desmonta/monta: reiniciar la marca
    return () => { cancelado.current = true; };
  }, []);

  useEffect(() => {
    if (!aviso) return undefined;
    const t = setTimeout(() => setAviso(''), 3500);
    return () => clearTimeout(t);
  }, [aviso]);

  const hayCambios = !mismasReglas(reglas, reglasGuardadas);
  const esDefault = mismasReglas(reglasGuardadas, REGLAS_DEFAULT);

  const guardarReglas = () => {
    localStorage.setItem(`${LS_REGLAS}:${usuarioKey}`, JSON.stringify(reglas));
    setReglasGuardadas({ ...reglas });
    setAviso(estado === 'abierto'
      ? 'Reglas guardadas. Pulsa «Abrir Buscador PDF» para aplicarlas al buscador abierto.'
      : 'Reglas guardadas. Se aplicarán al abrir el buscador.');
  };

  const restaurarDefault = () => setReglas({ ...REGLAS_DEFAULT });

  const abrirBuscador = async () => {
    if (estado === 'abriendo') return;
    setEstado('abriendo');
    setPuerto(null);
    setSegundos(0);

    // Windows lanza el Python registrado para hcoprint:// (con las reglas guardadas).
    // El motor cierra TODAS las copias anteriores (5050-5059) y levanta una nueva
    // marcada con este token, que es la única que aceptamos como "abierta".
    const r = TRAMOS.map((t) => reglasGuardadas[t.key]).join(',');
    const token = nuevoToken();
    window.location.href = `hcoprint://abrir/?r=${encodeURIComponent(r)}&t=${token}`;

    for (let s = 1; s <= ESPERA_MAX_SEG; s++) {
      await dormir(1000);
      if (cancelado.current) return;
      setSegundos(s);
      let p = await buscarCopiaDelClic(token);
      // Instalaciones antiguas (sin token): pasado un rato se acepta cualquier copia viva
      if (!p && s >= ESPERA_SIN_TOKEN_SEG) p = await buscarMotor();
      if (p) {
        setPuerto(p);
        setEstado('abierto');
        return;
      }
    }
    setEstado('sin_respuesta');
  };

  const comprobar = async () => {
    setEstado('comprobando');
    const p = await buscarMotor();
    if (cancelado.current) return;
    setPuerto(p);
    setEstado(p ? 'abierto' : 'sin_respuesta');
  };

  const descargarInstalador = async () => {
    setDescargando(true);
    setErrorZip('');
    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      for (const a of ARCHIVOS_ZIP) {
        const resp = await fetch(a.ruta, { cache: 'no-store' });
        if (!resp.ok) throw new Error(`No se pudo obtener ${a.nombre} (${resp.status})`);
        const buf = await resp.arrayBuffer();
        // Poka-yoke: que no nos devuelvan el index.html del SPA en lugar del archivo
        const inicio = new TextDecoder().decode(buf.slice(0, 40));
        if (!inicio.startsWith(a.firma)) throw new Error(`${a.nombre} no es válido en el servidor`);
        zip.file(`BuscadorPDF/${a.nombre}`, buf);
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'BuscadorPDF_HCO.zip';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) {
      setErrorZip(e.message || 'Error al generar el instalador');
    } finally {
      setDescargando(false);
    }
  };

  const urlMotor = puerto ? `http://127.0.0.1:${puerto}/` : null;
  const motorTexto = {
    inactivo: 'SIN CHEQUEAR',
    abriendo: 'INICIANDO',
    comprobando: 'COMPROBANDO',
    abierto: 'ACTIVO',
    sin_respuesta: 'APAGADO',
  }[estado];

  return (
    <div className="hco-impresion-pdf">
      <div className="ipdf-page">
        {/* 1. SECCIÓN SUPERIOR: TÍTULO + TARJETAS KPI */}
        <div className="top-summary-grid">
          <section className="hero-card">
            <span className="module-pill">EXCELENCIA OPERATIVA / IMPRESIÓN</span>
            <h1>Buscador e Impresor de PDFs</h1>
            <p>
              Busca órdenes de compra en tu carpeta <b>Downloads\archivos</b> e imprímelas con SumatraPDF
              según las reglas configuradas. Se ejecuta en tu laptop con Python, no en el servidor.
            </p>
          </section>

          <section className="kpi-container-card">
            <div className={`kpi-blue-box ${estado === 'abierto' ? 'kpi-ok' : estado === 'sin_respuesta' ? 'kpi-off' : ''}`}>
              <span className="kpi-box-title">BUSCADOR</span>
              <strong className="kpi-box-value kpi-box-texto">{motorTexto}</strong>
            </div>
            <div className="kpi-blue-box">
              <span className="kpi-box-title">PUERTO</span>
              <strong className="kpi-box-value">{puerto || '—'}</strong>
            </div>
            <div className="kpi-blue-box">
              <span className="kpi-box-title">REGLAS</span>
              <strong className="kpi-box-value kpi-box-texto">{esDefault ? 'DEFAULT' : 'PERSONAL'}</strong>
            </div>
          </section>
        </div>

        {!permitido ? (
          <section className="panel-card ipdf-bloqueo">
            <FaLock className="ipdf-bloqueo-icono" />
            <div>
              <h2>Acceso restringido</h2>
              <p>Este módulo está disponible solo para los roles ADMIN, SUPERVISOR y SUPERADMIN.</p>
            </div>
          </section>
        ) : movil ? (
          <section className="panel-card ipdf-bloqueo">
            <FaDesktop className="ipdf-bloqueo-icono" />
            <div>
              <h2>Disponible solo en laptop o PC con Windows</h2>
              <p>El buscador usa Python y SumatraPDF instalados en el equipo. Ábrelo desde tu computadora.</p>
            </div>
          </section>
        ) : (
          <>
            {/* 2. BARRA DE ACCIÓN */}
            <section className="panel-card ipdf-accion">
              <div className="ipdf-accion-botones">
                <button
                  type="button"
                  className="btn-action-primary btn-abrir"
                  onClick={abrirBuscador}
                  disabled={estado === 'abriendo' || estado === 'comprobando'}
                >
                  {estado === 'abriendo'
                    ? <><span className="ipdf-spinner" /> Abriendo… {segundos}s</>
                    : <><FaPrint /> Abrir Buscador PDF</>}
                </button>
                <button
                  type="button"
                  className="btn-action-secondary"
                  onClick={comprobar}
                  disabled={estado === 'abriendo' || estado === 'comprobando'}
                >
                  <FaSyncAlt /> Comprobar
                </button>
                {urlMotor && (
                  <a href={urlMotor} target="_blank" rel="noreferrer" className="btn-action-secondary">
                    <FaExternalLinkAlt /> Ir al buscador
                  </a>
                )}
              </div>

              <div className="ipdf-estado">
                {estado === 'inactivo' && (
                  <span className="ipdf-chip">Pulsa «Abrir Buscador PDF» para iniciar el buscador local con tus reglas.</span>
                )}
                {estado === 'abriendo' && (
                  <span className="ipdf-chip ipdf-chip-info">
                    Si el navegador pregunta <b>«¿Abrir Buscador PDF HCO?»</b>, marca <b>«Permitir siempre»</b> y acepta.
                  </span>
                )}
                {estado === 'comprobando' && (
                  <span className="ipdf-chip ipdf-chip-info"><span className="ipdf-spinner ipdf-spinner-oscuro" /> Comprobando…</span>
                )}
                {estado === 'abierto' && (
                  <span className="ipdf-chip ipdf-chip-ok">
                    <FaCheckCircle /> Buscador activo en <b>127.0.0.1:{puerto}</b>
                  </span>
                )}
                {estado === 'sin_respuesta' && (
                  <span className="ipdf-chip ipdf-chip-warn">
                    <FaExclamationTriangle /> No se detectó el buscador. Si no se abrió, falta instalarlo en esta laptop.
                  </span>
                )}
              </div>
            </section>

            {/* 3. REGLAS + INSTALACIÓN */}
            <div className="ipdf-grid">
              <section className="panel-card">
                <div className="panel-header">
                  <h2>Reglas de impresión</h2>
                  <span className={`ipdf-tag ${esDefault ? 'tag-default' : 'tag-personal'}`}>
                    {esDefault ? 'Por defecto' : 'Personalizadas'}
                  </span>
                </div>
                <p className="panel-sub">
                  Elige cómo se imprime cada PDF según su número de páginas. Se guardan para tu usuario
                  y se envían al buscador cada vez que lo abres.
                </p>

                <div className="tabla-reglas">
                  <div className="fila-regla fila-head">
                    <span>Páginas del PDF</span>
                    <span>Modo de impresión</span>
                    <span>Resultado</span>
                  </div>
                  {TRAMOS.map((t) => (
                    <div className="fila-regla" key={t.key}>
                      <span className="regla-tramo">{t.label}</span>
                      <select
                        value={reglas[t.key]}
                        onChange={(e) => setReglas({ ...reglas, [t.key]: e.target.value })}
                        className={reglas[t.key] !== REGLAS_DEFAULT[t.key] ? 'select-modificado' : ''}
                      >
                        {MODOS.map((m) => (
                          <option key={m.key} value={m.key}>
                            {m.label}{m.key === REGLAS_DEFAULT[t.key] ? ' (default)' : ''}
                          </option>
                        ))}
                      </select>
                      <span className={`ipdf-regla r-${reglas[t.key]}`}>{detalleTramo(t.key, reglas[t.key])}</span>
                    </div>
                  ))}
                </div>

                <div className="filters-actions-row">
                  <button type="button" className="btn-action-primary" onClick={guardarReglas} disabled={!hayCambios}>
                    <FaSave /> Guardar reglas
                  </button>
                  <button
                    type="button"
                    className="btn-action-secondary"
                    onClick={restaurarDefault}
                    disabled={mismasReglas(reglas, REGLAS_DEFAULT)}
                  >
                    <FaUndo /> Restaurar por defecto
                  </button>
                  {hayCambios && <span className="ipdf-pendiente">Cambios sin guardar</span>}
                  {aviso && <span className="ipdf-aviso-ok"><FaCheckCircle /> {aviso}</span>}
                </div>
              </section>

              <section className="panel-card">
                <div className="panel-header">
                  <h2>Instalación (una sola vez por laptop). Puede ayudarse con Equipo de proyectos BPE.</h2> 
                </div>
                <ol className="ipdf-pasos">
                  <li>
                    Ten instalados <b>Python 3.8+</b>{' '}
                    (<a href="https://www.python.org/downloads/" target="_blank" rel="noreferrer">python.org</a>,
                    marca «Add python.exe to PATH») y <b>SumatraPDF</b>{' '}
                    (<a href="https://www.sumatrapdfreader.org/download-free-pdf-viewer" target="_blank" rel="noreferrer">sumatrapdfreader.org</a>). 
                  </li>
                  <li>
                    Descarga el instalador y descomprime el .zip:
                    <div>
                      <button
                        type="button"
                        className="btn-action-primary ipdf-btn-zip"
                        onClick={descargarInstalador}
                        disabled={descargando}
                      >
                        {descargando
                          ? <><span className="ipdf-spinner" /> Preparando…</>
                          : <><FaDownload /> Descargar BuscadorPDF_HCO.zip</>}
                      </button>
                    </div>
                    {errorZip && <div className="ipdf-error">{errorZip}</div>}
                  </li>
                  <li>
                    Doble clic en <code>registrar_buscador.bat</code>: verifica Python y SumatraPDF, instala
                    Flask + pypdf y registra el botón. Al final abre el buscador para probar.
                  </li>
                  <li>Vuelve aquí y pulsa <b>«Abrir Buscador PDF»</b>.</li>
                </ol>
              </section>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
