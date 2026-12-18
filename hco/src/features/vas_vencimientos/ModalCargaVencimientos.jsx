import { useEffect, useRef, useState } from 'react';
import { FaCheckCircle, FaCloudUploadAlt, FaExclamationTriangle, FaFileExcel, FaRedo } from 'react-icons/fa';
import {
  EXTENSIONES,
  MAX_MB,
  cargarVencimientos,
  diferenciaLocal,
  formatearFecha,
  formatearFechaHora,
  hoyIso,
  leerArchivo,
  validarArchivo,
} from '../../services/vencimientosService';
import { COLUMNAS } from './columnas';

const n = (x) => Number(x || 0).toLocaleString('es-PE');

/**
 * Carga diaria del Excel de vencimientos (solo ADMIN / SUPERVISOR / SUPERADMIN).
 * elegir → leyendo (worker) → revisar (resumen + poka-yokes) → subiendo → listo
 */
export default function ModalCargaVencimientos({ estado, local, online, onCerrar, onCargado }) {
  const [paso, setPaso] = useState('elegir');
  const [progreso, setProgreso] = useState('');
  const [error, setError] = useState(null);
  const [lectura, setLectura] = useState(null);
  const [confirmado, setConfirmado] = useState(false);
  const [forzar, setForzar] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [arrastrando, setArrastrando] = useState(false);
  const inputRef = useRef(null);
  const subiendo = paso === 'subiendo' || paso === 'leyendo';

  // Poka-yoke: no cerrar la pestaña a mitad de la carga
  useEffect(() => {
    if (!subiendo) return undefined;
    const aviso = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', aviso);
    return () => window.removeEventListener('beforeunload', aviso);
  }, [subiendo]);

  const cerrar = () => {
    if (subiendo) return;
    if (resultado) onCargado(resultado);
    onCerrar();
  };

  useEffect(() => {
    const esc = (e) => e.key === 'Escape' && cerrar();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  });

  const reiniciar = () => {
    setPaso('elegir');
    setError(null);
    setLectura(null);
    setConfirmado(false);
    setForzar(false);
    if (inputRef.current) inputRef.current.value = '';
  };

  const elegir = async (archivo) => {
    if (!archivo || subiendo) return;
    const problema = validarArchivo(archivo);
    if (problema) {
      setError(problema);
      setPaso('error');
      return;
    }
    setError(null);
    setPaso('leyendo');
    setProgreso('Abriendo el archivo…');
    try {
      const res = await leerArchivo(archivo, setProgreso);
      setLectura(res);
      setConfirmado(false);
      setForzar(false);
      setPaso('revisar');
    } catch (err) {
      setError(err.message);
      setPaso('error');
    }
  };

  // ---- poka-yokes de la revisión ----
  const r = lectura?.resumen;
  const yaCargado = !!(lectura && estado?.hash && estado.hash === lectura.hash);
  const localAlDia = !!(local && estado && local.hash === estado.hash);
  const diff = lectura && localAlDia ? diferenciaLocal(lectura, local) : null;
  const reduccion = !!(lectura && estado?.filas >= 100 && r.unicos < estado.filas * 0.5);
  const hoy = hoyIso();
  const todoVencido = !!(r && r.maxFecha < hoy);
  const muchosVencidos = !!(r && !todoVencido && r.vencidos / r.unicos > 0.5);
  const pideConfirmar = reduccion || todoVencido || muchosVencidos || forzar;
  const puedeSubir = paso === 'revisar' && online && !yaCargado && (!pideConfirmar || confirmado);

  const subir = async () => {
    if (!puedeSubir) return;
    setPaso('subiendo');
    setError(null);
    try {
      const res = await cargarVencimientos(lectura, { forzar: reduccion || forzar });
      setResultado({ ...res, archivo: lectura.archivo });
      setPaso('listo');
    } catch (err) {
      if (err.codigo === 'REDUCCION') {
        // alguien cargó otro archivo mientras tanto: se pide confirmar
        setForzar(true);
        setConfirmado(false);
        setError(err.message);
        setPaso('revisar');
        return;
      }
      setError(err.message);
      setPaso('revisar');
    }
  };

  return (
    <div className="cc-modal-fondo" onMouseDown={(e) => e.target === e.currentTarget && cerrar()}>
      <div className="cc-modal vv-modal" role="dialog" aria-modal="true">
        <div className="cc-modal-head">
          <span>Cargar Excel de vencimientos</span>
          <button type="button" onClick={cerrar} disabled={subiendo} aria-label="Cerrar">×</button>
        </div>

        <div className="vv-modal-body">
          {estado && paso !== 'listo' && (
            <div className="vv-actual">
              Base actual: <b>{n(estado.filas)}</b> registros · {estado.usuario} · {formatearFechaHora(estado.fecha)}
              {estado.archivo ? <> · <i>{estado.archivo}</i></> : null}
            </div>
          )}

          {(paso === 'elegir' || paso === 'error') && (
            <>
              <label
                className={`vv-zona ${arrastrando ? 'activa' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setArrastrando(true);
                }}
                onDragLeave={() => setArrastrando(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setArrastrando(false);
                  if (e.dataTransfer.files.length > 1) {
                    setError('Arrastra un solo archivo.');
                    setPaso('error');
                    return;
                  }
                  elegir(e.dataTransfer.files[0]);
                }}
              >
                <FaFileExcel size={34} />
                <b>Elige o arrastra el Excel del día</b>
                <span>{EXTENSIONES.join(' · ')} · máx. {MAX_MB} MB</span>
                <input ref={inputRef} type="file" accept={EXTENSIONES.join(',')} onChange={(e) => elegir(e.target.files?.[0])} hidden />
              </label>
              <ul className="vv-reglas">
                <li>La <b>primera fila</b> debe tener los títulos de las columnas.</li>
                <li>Se filtra <b>{COLUMNAS.pais} = Peru</b>.</li>
                <li>Se cargan <b>{COLUMNAS.sku}</b>, <b>{COLUMNAS.lote}</b> y <b>{COLUMNAS.vence}</b>, sin duplicados.</li>
                <li>La base se <b>reemplaza</b>: queda solo lo del archivo nuevo.</li>
              </ul>
            </>
          )}

          {paso === 'error' && error && (
            <div className="cc-aviso error vv-pre">
              <FaExclamationTriangle /> {error}
            </div>
          )}

          {paso === 'leyendo' && (
            <div className="vv-cargando">
              <div className="vv-spinner" />
              <b>{progreso}</b>
              <span>Se lee en tu equipo: aún no se sube nada.</span>
            </div>
          )}

          {(paso === 'revisar' || paso === 'subiendo') && lectura && (
            <>
              <div className="vv-archivo">
                <FaFileExcel /> <b>{lectura.archivo}</b> <span>· hoja “{lectura.hoja}” · leído en {(r.ms / 1000).toFixed(1)} s</span>
              </div>

              <div className="vv-resumen">
                <div><span>Filas del Excel</span><strong>{n(r.filasExcel)}</strong></div>
                <div><span>Filas de Perú</span><strong>{n(r.filasPeru)}</strong></div>
                <div className={r.descartados ? 'warn' : ''}><span>Descartadas</span><strong>{n(r.descartados)}</strong></div>
                <div className={r.duplicados ? 'info' : ''}><span>Duplicados quitados</span><strong>{n(r.duplicados)}</strong></div>
                <div className="ok grande"><span>Registros a cargar</span><strong>{n(r.unicos)}</strong><em>{n(r.skus)} SKU</em></div>
              </div>

              <div className="vv-rango">
                Vencimientos del {formatearFecha(r.minFecha)} al {formatearFecha(r.maxFecha)} · {n(r.vencidos)} ya vencidos
              </div>

              {diff && !yaCargado && (
                <div className="vv-diff">
                  <span className="mas">+{n(diff.nuevos)} nuevos</span>
                  <span className="menos">−{n(diff.eliminados)} se eliminan</span>
                  <span className="igual">{n(diff.iguales)} sin cambio</span>
                </div>
              )}

              {yaCargado && (
                <div className="cc-aviso info">
                  <FaCheckCircle /> Este archivo ya está cargado (mismo contenido que la base actual). No hay nada que subir.
                </div>
              )}
              {!online && <div className="cc-aviso warn">Sin internet: conéctate para subir el archivo.</div>}

              {r.descartados > 0 && (
                <details className="vv-detalle">
                  <summary>Ver filas descartadas ({n(r.descartados)})</summary>
                  <ul>
                    {r.descartes.sinSku > 0 && <li>{n(r.descartes.sinSku)} sin {COLUMNAS.sku}</li>}
                    {r.descartes.sinLote > 0 && <li>{n(r.descartes.sinLote)} sin {COLUMNAS.lote}</li>}
                    {r.descartes.sinFecha > 0 && <li>{n(r.descartes.sinFecha)} sin {COLUMNAS.vence}</li>}
                    {r.descartes.fechaInvalida > 0 && <li>{n(r.descartes.fechaInvalida)} con fecha no válida</li>}
                    {r.descartes.muyLargo > 0 && <li>{n(r.descartes.muyLargo)} con código demasiado largo</li>}
                  </ul>
                  <table className="vv-mini">
                    <thead><tr><th>Fila</th><th>SKU</th><th>Lote</th><th>Motivo</th></tr></thead>
                    <tbody>
                      {lectura.muestraDescartes.map((d) => (
                        <tr key={d.fila}><td>{d.fila}</td><td>{d.sku}</td><td>{d.lote}</td><td>{d.motivo}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              )}

              {r.duplicados > 0 && (
                <details className="vv-detalle">
                  <summary>Ver duplicados quitados ({n(r.duplicados)})</summary>
                  <table className="vv-mini">
                    <thead><tr><th>Fila</th><th>Igual a fila</th><th>SKU</th><th>Lote</th><th>Vence</th></tr></thead>
                    <tbody>
                      {lectura.duplicadas.map((d) => (
                        <tr key={d.fila}><td>{d.fila}</td><td>{d.primera}</td><td>{d.sku}</td><td>{d.lote}</td><td>{formatearFecha(d.fecha)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              )}

              {r.conflictos > 0 && (
                <details className="vv-detalle warn">
                  <summary>⚠ {n(r.conflictos)} SKU + lote con más de una fecha de vencimiento</summary>
                  <p>Se cargan todas las fechas; en la consulta se marcan para revisarlas.</p>
                  <table className="vv-mini">
                    <thead><tr><th>SKU</th><th>Lote</th><th>Fechas</th></tr></thead>
                    <tbody>
                      {lectura.conflictos.map((c) => (
                        <tr key={`${c.sku}-${c.lote}`}><td>{c.sku}</td><td>{c.lote}</td><td>{c.fechas.map(formatearFecha).join(' · ')}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              )}

              {error && <div className="cc-aviso error vv-pre"><FaExclamationTriangle /> {error}</div>}

              {pideConfirmar && !yaCargado && (
                <div className="cc-aviso warn">
                  {(reduccion || forzar) && (
                    <p>
                      ⚠ El archivo trae <b>{n(r.unicos)}</b> registros y la base tiene <b>{n(estado?.filas)}</b>: es menos de la mitad.
                      ¿Es el archivo completo del día?
                    </p>
                  )}
                  {todoVencido && <p>⚠ <b>Todas</b> las fechas ya vencieron (la más lejana es {formatearFecha(r.maxFecha)}). ¿Es un archivo antiguo?</p>}
                  {muchosVencidos && <p>⚠ Más de la mitad de los registros ya están vencidos. ¿Es el archivo de hoy?</p>}
                  <label className="vv-check">
                    <input type="checkbox" checked={confirmado} onChange={(e) => setConfirmado(e.target.checked)} disabled={paso === 'subiendo'} />
                    Revisé el archivo y quiero reemplazar la base igual
                  </label>
                </div>
              )}
            </>
          )}

          {paso === 'subiendo' && (
            <div className="vv-cargando chico">
              <div className="vv-spinner" />
              <b>Actualizando la base…</b>
              <span>No cierres esta ventana.</span>
            </div>
          )}

          {paso === 'listo' && resultado && (
            <div className="vv-listo">
              <FaCheckCircle size={44} />
              {resultado.sin_cambios ? (
                <>
                  <h3>La base ya estaba al día</h3>
                  <p>El archivo es igual a la última carga: no se modificó nada.</p>
                </>
              ) : (
                <>
                  <h3>Base actualizada</h3>
                  <p><b>{n(resultado.filas)}</b> registros de Perú cargados.</p>
                  <div className="vv-diff">
                    <span className="mas">+{n(resultado.insertados)} nuevos</span>
                    <span className="menos">−{n(resultado.eliminados)} eliminados</span>
                    <span className="igual">{n(resultado.sin_cambio)} sin cambio</span>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <div className="cc-modal-foot">
          {paso === 'listo' ? (
            <button type="button" className="cc-btn verde" onClick={cerrar}>Listo</button>
          ) : (
            <>
              {(paso === 'revisar' || paso === 'error') && (
                <button type="button" className="cc-btn borde-gris" onClick={reiniciar}><FaRedo /> Otro archivo</button>
              )}
              {paso === 'elegir' && (
                <button type="button" className="cc-btn primario" onClick={() => inputRef.current?.click()}><FaFileExcel /> Elegir Excel</button>
              )}
              {(paso === 'revisar' || paso === 'subiendo') && (
                <button type="button" className="cc-btn verde" onClick={subir} disabled={!puedeSubir}>
                  <FaCloudUploadAlt /> {paso === 'subiendo' ? 'Subiendo…' : `Reemplazar base (${n(r?.unicos)})`}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
