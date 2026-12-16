/**
 * Detectar personal: /vision/personal
 *
 * Compara los rostros de la cámara con la foto de cada empleado activo (`empleados.foto_url`) y
 * muestra su nombre. A quien no reconoce lo marca «PERSONAL NO RECONOCIDO», le toma una foto y la
 * registra como evento (Dexie → Drive → Supabase, igual que los demás módulos de Visión).
 * El reconocimiento corre en este equipo: la imagen en vivo no se envía a ningún servidor.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { FaArrowLeft, FaCamera, FaCheckCircle, FaExclamationTriangle, FaStop, FaSyncAlt, FaUserCheck, FaUserTimes } from 'react-icons/fa';
import { useNavigate } from 'react-router-dom';
import { newCamera } from '../config/schema';
import { getDeviceId, requestPersistentStorage, type RostroEmpleado } from '../core/db';
import type { NormBox } from '../core/types';
import { CameraManager, type CameraStatus } from '../engine/camera';
import { buildEvidence } from '../engine/evidence';
import { recordEvent } from '../sync/eventStore';
import { syncService } from '../sync/syncService';
import EventsPanel from '../ui/EventsPanel';
import SyncBadge from '../ui/SyncBadge';
import { cargarGaleria, urlFoto, type Galeria } from './galeria';
import { Identificador, MemoriaDesconocidos, promedio, type Pista } from './identificador';
import { cargarMotor, crearLienzo, detectarRostros, type AvisoCalidad, type Rostro } from './motorRostro';
import '../vision_cv.css';
import './detectar_personal.css';

// ------------------------------------------------------------------------------------ Ajustes
interface Ajustes {
  /** corrección al límite calculado con las fotos: positivo = más exigente */
  exigencia: number;
  /** ancho mínimo del rostro en píxeles (define hasta qué distancia reconoce) */
  anchoMinimo: number;
  camara: 'environment' | 'user';
  ubicacion: string;
}
const CLAVE_AJUSTES = 'vision-personal-config';
const AJUSTES: Ajustes = { exigencia: 0, anchoMinimo: 80, camara: 'environment', ubicacion: '' };

function leerAjustes(): Ajustes {
  try {
    return { ...AJUSTES, ...JSON.parse(localStorage.getItem(CLAVE_AJUSTES) || '{}') };
  } catch {
    return AJUSTES;
  }
}

/** El mismo desconocido no se vuelve a fotografiar mientras siga apareciendo dentro de este tiempo. */
const ESPERA_FOTO_MS = 5 * 60_000;
const PAUSA_MS = 60;
const PAUSA_SIN_ROSTROS_MS = 250;
const MAX_FALLOS = 8;

const AVISO: Record<AvisoCalidad, string> = {
  lejos: 'Acérquese a la cámara',
  perfil: 'Mire de frente',
  borroso: 'Quédese quieto',
  luz: 'Falta luz en el rostro',
};
const COLOR = { ok: '#22c55e', mal: '#ef4444', espera: '#f59e0b' };

interface Visto {
  id: string;
  persona: RostroEmpleado;
  hora: number;
}

interface EnPantalla {
  clave: string;
  tono: keyof typeof COLOR;
  titulo: string;
  detalle: string;
  foto: string | null;
}

interface MejorFoto {
  lienzo: HTMLCanvasElement;
  box: NormBox;
  calidad: number;
}

interface Sesion {
  cam: CameraManager;
  identificador: Identificador;
  fotos: Map<number, MejorFoto>;
  cancelada: boolean;
  fallos: number;
}

/** Cabeza y hombros alrededor del rostro. */
function encuadre([x0, y0, x1, y1]: NormBox): NormBox {
  const w = x1 - x0;
  const h = y1 - y0;
  return [Math.max(0, x0 - w * 0.6), Math.max(0, y0 - h * 0.5), Math.min(1, x1 + w * 0.6), Math.min(1, y1 + h * 0.9)];
}

/** Guarda la imagen más grande y nítida de cada persona, por si al final no se reconoce. */
function guardarMejor(s: Sesion, cuadro: HTMLCanvasElement, pista: Pista, r: Rostro) {
  if (!r.descriptor || pista.decision) return;
  const calidad = Math.min(r.ancho, 260) * Math.sqrt(Math.min(r.nitidez, 400));
  const previa = s.fotos.get(pista.id);
  if (previa && calidad < previa.calidad * 1.1) return;
  const lienzo = previa?.lienzo ?? crearLienzo(cuadro.width, cuadro.height);
  lienzo.width = cuadro.width;
  lienzo.height = cuadro.height;
  lienzo.getContext('2d')?.drawImage(cuadro, 0, 0);
  s.fotos.set(pista.id, { lienzo, box: r.box, calidad });
}

function describir(p: Pista, personas: Map<string, RostroEmpleado>): EnPantalla {
  const d = p.decision;
  if (d?.tipo === 'reconocido') {
    const e = personas.get(d.id);
    return {
      clave: `${p.id}-${d.id}`,
      tono: 'ok',
      titulo: e?.nombre ?? 'Empleado',
      detalle: [e?.cargo, e?.area].filter(Boolean).join(' · '),
      foto: e ? urlFoto(e.foto_url, 160) : null,
    };
  }
  if (d) return { clave: `${p.id}-x`, tono: 'mal', titulo: 'PERSONAL NO RECONOCIDO', detalle: 'No coincide con ninguna foto del personal', foto: null };
  return { clave: `${p.id}-e`, tono: 'espera', titulo: 'Identificando…', detalle: p.aviso ? AVISO[p.aviso] : 'Mire a la cámara', foto: null };
}

function dibujar(cv: HTMLCanvasElement, pistas: Pista[], vistas: EnPantalla[], espejo: boolean) {
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  const W = cv.width;
  const H = cv.height;
  ctx.clearRect(0, 0, W, H);
  // Tamaño constante en pantalla aunque el video sea grande y el celular chico
  const k = Math.max(1, W / Math.max(1, cv.clientWidth));
  const letra = Math.round(15 * k);
  ctx.font = `700 ${letra}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  pistas.forEach((p, i) => {
    const v = vistas[i];
    const [x0, y0, x1, y1] = espejo ? [1 - p.box[2], p.box[1], 1 - p.box[0], p.box[3]] : p.box;
    ctx.strokeStyle = COLOR[v.tono];
    ctx.lineWidth = 3 * k;
    ctx.strokeRect(x0 * W, y0 * H, (x1 - x0) * W, (y1 - y0) * H);
    const texto = v.tono === 'espera' && p.aviso ? AVISO[p.aviso] : v.titulo;
    const ancho = ctx.measureText(texto).width + 14 * k;
    const alto = letra + 10 * k;
    const tx = Math.max(0, Math.min(W - ancho, x0 * W));
    const ty = y0 * H - alto >= 0 ? y0 * H - alto : Math.min(H - alto, y1 * H);
    ctx.fillStyle = COLOR[v.tono];
    ctx.fillRect(tx, ty, ancho, alto);
    ctx.fillStyle = v.tono === 'espera' ? '#1c1917' : '#fff';
    ctx.fillText(texto, tx + 7 * k, ty + alto / 2);
  });
}

const hora = (ms: number) => new Date(ms).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export default function DetectarPersonal() {
  const navigate = useNavigate();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sesion = useRef<Sesion | null>(null);
  const memoria = useRef(new MemoriaDesconocidos());
  const personas = useRef(new Map<string, RostroEmpleado>());
  const [ajustes, setAjustes] = useState(leerAjustes);
  const ajustesRef = useRef(ajustes);

  const [galeria, setGaleria] = useState<Galeria | null>(null);
  const [avance, setAvance] = useState<{ hechas: number; total: number } | null>(null);
  const [errorGaleria, setErrorGaleria] = useState<string | null>(null);
  const [lento, setLento] = useState(false);
  const [vuelta, setVuelta] = useState(0);

  const [activa, setActiva] = useState(false);
  const [cam, setCam] = useState<CameraStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [enPantalla, setEnPantalla] = useState<EnPantalla[]>([]);
  const [vistos, setVistos] = useState<Visto[]>([]);

  useEffect(() => {
    ajustesRef.current = ajustes;
    try {
      localStorage.setItem(CLAVE_AJUSTES, JSON.stringify(ajustes));
    } catch {
      /* almacenamiento no disponible */
    }
  }, [ajustes]);

  // Motor y fotos del personal: se preparan al abrir la pantalla (o al pedir «Actualizar fotos»)
  useEffect(() => {
    let vivo = true;
    void requestPersistentStorage();
    void syncService.start();
    setErrorGaleria(null);
    setAvance(null);
    (async () => {
      const { backend } = await cargarMotor();
      if (!vivo) return;
      setLento(backend === 'cpu');
      const g = await cargarGaleria(
        (hechas, total) => vivo && setAvance({ hechas, total }),
        () => !vivo,
      );
      if (!vivo) return;
      personas.current = new Map(g.personas.map((p) => [p.id, p]));
      setGaleria(g);
    })().catch((err: unknown) => {
      if (vivo) setErrorGaleria((err as Error).message || String(err));
    });
    return () => {
      vivo = false;
    };
  }, [vuelta]);

  const umbral = (galeria?.limite ?? 0.46) - ajustes.exigencia;
  useEffect(() => {
    if (sesion.current) sesion.current.identificador.umbral = umbral;
  }, [umbral]);

  const actualizarFotos = () => {
    setGaleria(null);
    setVuelta((v) => v + 1);
  };

  const detener = useCallback(() => {
    const s = sesion.current;
    sesion.current = null;
    if (s) {
      s.cancelada = true;
      s.cam.stop();
      s.fotos.clear();
    }
    const cv = canvasRef.current;
    cv?.getContext('2d')?.clearRect(0, 0, cv.width, cv.height);
    setActiva(false);
    setEnPantalla([]);
  }, []);

  useEffect(() => detener, [detener]);

  const registrarDesconocido = useCallback(async (s: Sesion, pista: Pista) => {
    const foto = s.fotos.get(pista.id);
    s.fotos.delete(pista.id);
    if (!foto || !memoria.current.esNuevo(promedio(pista.vectores), Date.now(), ESPERA_FOTO_MS)) return;
    const camara = {
      ...newCamera(`personal-${getDeviceId()}`),
      nombre: 'Detectar personal',
      location_label: ajustesRef.current.ubicacion.trim(),
    };
    const ahora = Date.now();
    // Con un parecido cercano conviene revisar: puede ser un empleado con una foto mala o antigua
    const cerca = pista.parecido && pista.parecido.distancia < 0.58 ? pista.parecido : null;
    const candidate = {
      eventType: 'personal_no_reconocido',
      subject: `pista-${pista.id}`,
      severity: 'high' as const,
      confidence: 1,
      message: 'Personal no reconocido',
      metadata: cerca ? { revisar_si_es: cerca.nombre, diferencia: Math.round(cerca.distancia * 100) / 100 } : {},
      trackId: pista.id,
      evidence: 'crop' as const,
      cropBox: encuadre(foto.box),
    };
    try {
      const evidence = await buildEvidence(foto.lienzo, [], candidate, camara, ahora, { maxSide: 640, format: 'image/jpeg', quality: 0.85 });
      await recordEvent({ module: 'personal', camera: camara, candidate, evidence, wallClock: ahora, engine: 'local' });
    } catch (err) {
      setError(`No se pudo guardar la foto de la persona no reconocida: ${(err as Error).message}`);
    }
  }, []);

  const ciclo = useCallback(
    async (s: Sesion, cuadro: HTMLCanvasElement) => {
      const video = videoRef.current;
      const cv = canvasRef.current;
      if (s.cancelada || !video || !cv) return;
      let pausa = PAUSA_SIN_ROSTROS_MS;
      if (!document.hidden && video.readyState >= 2 && video.videoWidth && s.cam.current.state === 'live') {
        cuadro.width = video.videoWidth;
        cuadro.height = video.videoHeight;
        cuadro.getContext('2d')?.drawImage(video, 0, 0);
        try {
          const rostros = await detectarRostros(cuadro, ajustesRef.current.anchoMinimo);
          if (s.cancelada) return;
          s.fallos = 0;
          const { pistas, cambios } = s.identificador.actualizar(rostros, [...personas.current.values()], performance.now());
          pistas.forEach((p, i) => guardarMejor(s, cuadro, p, rostros[i]));
          for (const { pista, decision } of cambios) {
            if (decision.tipo === 'desconocido') {
              // Si la persona ya tenía otra decisión no hay foto guardada: sirve el cuadro actual
              if (!s.fotos.has(pista.id)) {
                const lienzo = crearLienzo(cuadro.width, cuadro.height);
                lienzo.getContext('2d')?.drawImage(cuadro, 0, 0);
                s.fotos.set(pista.id, { lienzo, box: pista.box, calidad: 0 });
              }
              void registrarDesconocido(s, pista);
              continue;
            }
            s.fotos.delete(pista.id);
            const persona = personas.current.get(decision.id);
            if (!persona) continue;
            setVistos((prev) => {
              const resto = prev.filter((v) => v.id !== persona.id);
              return [{ id: persona.id, persona, hora: Date.now() }, ...resto].slice(0, 100);
            });
          }
          const vivas = s.identificador.vivas();
          [...s.fotos.keys()].filter((id) => !vivas.has(id)).forEach((id) => s.fotos.delete(id));
          const vistas = pistas.map((p) => describir(p, personas.current));
          if (cv.width !== cuadro.width || cv.height !== cuadro.height) {
            cv.width = cuadro.width;
            cv.height = cuadro.height;
          }
          dibujar(cv, pistas, vistas, ajustesRef.current.camara === 'user');
          setEnPantalla(vistas);
          if (pistas.length) pausa = PAUSA_MS;
        } catch (err) {
          s.fallos += 1;
          if (s.fallos >= MAX_FALLOS && !s.cancelada) {
            detener();
            setError(`El reconocimiento se detuvo: ${(err as Error).message}. Vuelve a iniciar la cámara.`);
            return;
          }
        }
      }
      setTimeout(() => void ciclo(s, cuadro), pausa);
    },
    [detener, registrarDesconocido],
  );

  const iniciar = async (camara = ajustes.camara) => {
    const video = videoRef.current;
    if (!video) return;
    detener();
    setError(null);
    const s: Sesion = {
      cam: new CameraManager(video, { facingMode: camara, idealWidth: 1280, idealHeight: 720 }),
      identificador: new Identificador(umbral),
      fotos: new Map(),
      cancelada: false,
      fallos: 0,
    };
    sesion.current = s;
    s.cam.subscribe((e) => {
      if (!s.cancelada) setCam({ ...e });
    });
    setActiva(true);
    await s.cam.start();
    if (!s.cancelada) void ciclo(s, crearLienzo(16, 16));
  };

  const cambiarCamara = () => {
    const camara = ajustes.camara === 'user' ? 'environment' : 'user';
    ajustesRef.current = { ...ajustesRef.current, camara };
    setAjustes((a) => ({ ...a, camara }));
    if (activa) void iniciar(camara);
  };

  const listos = galeria?.personas.length ?? 0;
  const porcentaje = avance?.total ? Math.round((avance.hechas / avance.total) * 100) : 0;
  const estado = errorGaleria ? 'error' : !galeria ? 'loading' : activa ? 'running' : 'idle';

  return (
    <div className="vcv-page vcv-va dp">
      <header className="vcv-va-head">
        <button type="button" className="btn btn-outline-secondary" onClick={() => navigate(-1)} aria-label="Volver">
          <FaArrowLeft />
        </button>
        <div>
          <h1>Detectar personal</h1>
          <p>Compara el rostro con la foto de cada empleado activo.</p>
        </div>
        <span className={`vcv-va-pill ${estado}`}>
          {estado === 'error' ? 'Error' : estado === 'loading' ? 'Preparando' : estado === 'running' ? 'Identificando' : 'Listo'}
        </span>
      </header>

      {errorGaleria && (
        <div className="alert alert-danger dp-alerta">
          <span>{errorGaleria}</span>
          <button type="button" className="btn btn-sm btn-danger" onClick={actualizarFotos}>
            Reintentar
          </button>
        </div>
      )}
      {!galeria && !errorGaleria && (
        <div className="dp-prep" role="status">
          <span>{avance?.total ? `Leyendo las fotos del personal: ${avance.hechas} de ${avance.total}` : 'Cargando el reconocimiento facial…'}</span>
          <div className="progress">
            <div className={`progress-bar ${avance?.total ? '' : 'progress-bar-striped progress-bar-animated'}`} style={{ width: avance?.total ? `${porcentaje}%` : '100%' }} />
          </div>
          <small>Solo tarda la primera vez en cada equipo.</small>
        </div>
      )}
      {galeria && !listos && <div className="alert alert-warning">Ningún empleado activo tiene una foto válida. Sin fotos no se puede reconocer a nadie.</div>}
      {galeria?.sinConexion && <div className="alert alert-warning">Sin conexión con la base de datos: se usan las fotos guardadas en este equipo.</div>}
      {lento && <div className="alert alert-warning">Este equipo no tiene aceleración gráfica: la identificación será lenta.</div>}
      {error && <div className="alert alert-danger">{error}</div>}

      <div className="vcv-va-body">
        <section className="dp-camara">
          <div className="dp-escena">
            <video ref={videoRef} className={ajustes.camara === 'user' ? 'espejo' : ''} muted playsInline autoPlay />
            <canvas ref={canvasRef} />
            {!activa && (
              <div className="dp-inicio">
                <FaUserCheck />
                <button type="button" className="btn btn-primary btn-lg" onClick={() => void iniciar()} disabled={!listos}>
                  <FaCamera /> Iniciar cámara
                </button>
              </div>
            )}
            {activa && cam?.error && <div className="dp-aviso">{cam.error}</div>}
          </div>

          <div className="dp-ahora" aria-live="polite">
            {enPantalla.map((v) => (
              <div key={v.clave} className={`dp-persona ${v.tono}`}>
                {v.foto ? <img src={v.foto} alt="" referrerPolicy="no-referrer" /> : v.tono === 'mal' ? <FaUserTimes /> : <FaUserCheck />}
                <div>
                  <strong>{v.titulo}</strong>
                  <span>{v.detalle}</span>
                </div>
              </div>
            ))}
            {activa && !enPantalla.length && <p className="dp-nadie">No hay nadie frente a la cámara.</p>}
          </div>

          <div className="dp-botones">
            {activa && (
              <button type="button" className="btn btn-danger" onClick={detener}>
                <FaStop /> Detener
              </button>
            )}
            <button type="button" className="btn btn-outline-primary" onClick={cambiarCamara}>
              <FaSyncAlt /> Usar cámara {ajustes.camara === 'user' ? 'trasera' : 'frontal'}
            </button>
          </div>

          <details className="dp-caja">
            <summary>Ajustes</summary>
            <label>
              Ubicación de esta cámara
              <input
                type="text"
                className="form-control"
                maxLength={60}
                placeholder="Ej.: Puerta principal"
                value={ajustes.ubicacion}
                onChange={(e) => setAjustes((a) => ({ ...a, ubicacion: e.target.value }))}
              />
            </label>
            <label>
              Exigencia para reconocer: <b>{ajustes.exigencia > 0 ? 'alta' : ajustes.exigencia < 0 ? 'baja' : 'normal'}</b>
              <input
                type="range"
                className="form-range"
                min={-0.08}
                max={0.08}
                step={0.02}
                value={ajustes.exigencia}
                onChange={(e) => setAjustes((a) => ({ ...a, exigencia: Math.round(Number(e.target.value) * 100) / 100 }))}
              />
              <small>Súbela si confunde a una persona con otra. Bájala si no reconoce a quien sí está registrado.</small>
            </label>
            <label>
              Tamaño mínimo del rostro: <b>{ajustes.anchoMinimo} px</b>
              <input
                type="range"
                className="form-range"
                min={50}
                max={180}
                step={10}
                value={ajustes.anchoMinimo}
                onChange={(e) => setAjustes((a) => ({ ...a, anchoMinimo: Number(e.target.value) }))}
              />
              <small>Más bajo reconoce desde más lejos, con menos seguridad.</small>
            </label>
          </details>
        </section>

        <aside className="dp-lado">
          {galeria && (
            <details className="dp-caja">
              <summary>
                {galeria.problemas.length ? <FaExclamationTriangle className="text-warning" /> : <FaCheckCircle className="text-success" />}{' '}
                {listos} de {galeria.total} empleados con foto válida
              </summary>
              {galeria.problemas.length > 0 && (
                <>
                  <p>Estas personas pueden salir como «no reconocido» hasta corregir su foto en Usuarios:</p>
                  <ul>
                    {galeria.problemas.map((p) => (
                      <li key={p.id}>
                        <b>{p.nombre}</b> <span>{p.motivo}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <button type="button" className="btn btn-sm btn-outline-primary" onClick={actualizarFotos} disabled={activa}>
                <FaSyncAlt /> Actualizar fotos
              </button>
            </details>
          )}

          <section className="dp-caja">
            <h2>Reconocidos en esta sesión ({vistos.length})</h2>
            {vistos.length ? (
              <ul className="dp-vistos">
                {vistos.map((v) => (
                  <li key={v.id}>
                    <img src={urlFoto(v.persona.foto_url, 120)} alt="" loading="lazy" referrerPolicy="no-referrer" />
                    <div>
                      <b>{v.persona.nombre}</b>
                      <span>{[v.persona.cargo, v.persona.area].filter(Boolean).join(' · ')}</span>
                    </div>
                    <time>{hora(v.hora)}</time>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="dp-nadie">Todavía no se ha reconocido a nadie.</p>
            )}
          </section>

          <section className="dp-caja">
            <div className="dp-titulo">
              <h2>No reconocidos</h2>
              <SyncBadge />
            </div>
            <EventsPanel moduleId="personal" />
          </section>
        </aside>
      </div>
    </div>
  );
}
