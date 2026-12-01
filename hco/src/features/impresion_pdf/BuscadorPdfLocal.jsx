import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FaArrowLeft,
  FaCheckCircle,
  FaDesktop,
  FaDownload,
  FaExclamationTriangle,
  FaExternalLinkAlt,
  FaFilePdf,
  FaPrint,
  FaSyncAlt,
} from 'react-icons/fa';
import './BuscadorPdfLocal.css';

/*
 * React solo es el PUNTO DE ACTIVACIÓN del buscador local en Python.
 *
 *   [Botón] -> hcoprint://abrir -> Windows ejecuta pythonw busqueda_OC.py
 *           -> Flask abre su propia interfaz en http://127.0.0.1:5050-5059
 *
 * El protocolo hcoprint:// se registra una sola vez por PC con
 * public/hcoprint/registrar_buscador.bat (va dentro del .zip descargable).
 */

const PROTOCOLO = 'hcoprint://abrir';
const PUERTOS = Array.from({ length: 10 }, (_, i) => 5050 + i);
const ESPERA_MAX_SEG = 15;
const LS_PUERTO = 'hcoBuscadorPdfPuerto';

const ARCHIVOS_ZIP = [
  { ruta: '/hcoprint/busqueda_OC.py', nombre: 'busqueda_OC.py', firma: '# -*- coding' },
  { ruta: '/hcoprint/registrar_buscador.bat', nombre: 'registrar_buscador.bat', firma: '@echo off' },
];

const esMovil = () =>
  window.matchMedia('(max-width: 768px)').matches || /Android|iPhone|iPad/i.test(navigator.userAgent);

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/** ¿Hay algo escuchando en ese puerto? (no-cors: no lee la respuesta, solo
 *  comprueba que el servidor contestó; no requiere cambiar el Python). */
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
  const navigate = useNavigate();
  // inactivo | abriendo | abierto | sin_respuesta | comprobando
  const [estado, setEstado] = useState('inactivo');
  const [puerto, setPuerto] = useState(null);
  const [segundos, setSegundos] = useState(0);
  const [descargando, setDescargando] = useState(false);
  const [errorZip, setErrorZip] = useState('');
  const [movil] = useState(esMovil);
  const cancelado = useRef(false);

  useEffect(() => {
    cancelado.current = false; // StrictMode monta/desmonta/monta: reiniciar la marca
    return () => { cancelado.current = true; };
  }, []);

  const abrirBuscador = async () => {
    if (estado === 'abriendo') return;
    setEstado('abriendo');
    setPuerto(null);
    setSegundos(0);

    // Windows lanza el Python registrado para hcoprint://
    window.location.href = PROTOCOLO;

    for (let s = 1; s <= ESPERA_MAX_SEG; s++) {
      await dormir(1000);
      if (cancelado.current) return;
      setSegundos(s);
      const p = await buscarMotor();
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

  return (
    <div className="hco-impresion-pdf">
      <div className="ipdf-page">
        <button type="button" className="ipdf-volver" onClick={() => navigate('/menu')}>
          <FaArrowLeft /> Menú
        </button>

        <section className="ipdf-hero">
          <div className="ipdf-hero-icono"><FaFilePdf /></div>
          <div>
            <h1>Buscador e Impresor de PDFs</h1>
            <p>
              Busca órdenes de compra en tu carpeta <code>Downloads\archivos</code> e imprímelas
              con SumatraPDF aplicando las reglas automáticas (simple, dúplex y 2 por cara).
              Se ejecuta <b>en tu laptop</b>, no en el servidor.
            </p>
          </div>
        </section>

        {movil ? (
          <section className="ipdf-card ipdf-aviso">
            <FaDesktop className="ipdf-aviso-icono" />
            <div>
              <h2>Disponible solo en laptop o PC con Windows</h2>
              <p>El buscador usa Python y SumatraPDF instalados en el equipo. Ábrelo desde tu computadora.</p>
            </div>
          </section>
        ) : (
          <>
            <section className="ipdf-card ipdf-accion">
              <button
                type="button"
                className="ipdf-btn-principal"
                onClick={abrirBuscador}
                disabled={estado === 'abriendo' || estado === 'comprobando'}
              >
                {estado === 'abriendo' ? (
                  <><span className="ipdf-spinner" /> Abriendo… {segundos}s</>
                ) : (
                  <><FaPrint /> Abrir Buscador PDF</>
                )}
              </button>

              <div className="ipdf-estado">
                {estado === 'inactivo' && (
                  <span className="ipdf-chip">Pulsa el botón para iniciar el buscador local.</span>
                )}
                {estado === 'abriendo' && (
                  <span className="ipdf-chip ipdf-chip-info">
                    Si el navegador pregunta <b>«¿Abrir Buscador PDF HCO?»</b>, marca
                    <b> «Permitir siempre»</b> y acepta.
                  </span>
                )}
                {estado === 'comprobando' && (
                  <span className="ipdf-chip ipdf-chip-info"><span className="ipdf-spinner" /> Comprobando…</span>
                )}
                {estado === 'abierto' && (
                  <span className="ipdf-chip ipdf-chip-ok">
                    <FaCheckCircle /> Buscador activo en <b>127.0.0.1:{puerto}</b>
                    <a href={urlMotor} target="_blank" rel="noreferrer" className="ipdf-link">
                      Ir al buscador <FaExternalLinkAlt />
                    </a>
                  </span>
                )}
                {estado === 'sin_respuesta' && (
                  <span className="ipdf-chip ipdf-chip-warn">
                    <FaExclamationTriangle /> No se detectó el buscador. Si no se abrió, falta
                    instalarlo en esta laptop (ver pasos abajo).
                    <button type="button" className="ipdf-link" onClick={comprobar}>
                      <FaSyncAlt /> Volver a comprobar
                    </button>
                  </span>
                )}
              </div>
            </section>

            <section className="ipdf-card">
              <h2>Instalación (una sola vez por laptop)</h2>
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
                      className="ipdf-btn-secundario"
                      onClick={descargarInstalador}
                      disabled={descargando}
                    >
                      {descargando ? <><span className="ipdf-spinner ipdf-spinner-oscuro" /> Preparando…</> : <><FaDownload /> Descargar BuscadorPDF_HCO.zip</>}
                    </button>
                  </div>
                  {errorZip && <div className="ipdf-error">{errorZip}</div>}
                </li>
                <li>
                  Doble clic en <code>registrar_buscador.bat</code>. Verifica Python y SumatraPDF, instala
                  Flask + pypdf y registra el botón. Al final abre el buscador para probar.
                </li>
                <li>Vuelve aquí y pulsa <b>«Abrir Buscador PDF»</b>.</li>
              </ol>
            </section>

            <section className="ipdf-reglas">
              <span className="ipdf-regla r-simplex">1 pág → normal</span>
              <span className="ipdf-regla r-duplex">2 págs → dúplex</span>
              <span className="ipdf-regla r-mixto">3 págs → 1-2 dúplex + 3 normal</span>
              <span className="ipdf-regla r-nup">4+ págs → 2 por cara · dúplex</span>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
