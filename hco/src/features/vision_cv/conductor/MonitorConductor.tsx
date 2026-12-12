/**
 * Monitor de conductor (camión / tráiler): /vision/conductor
 *
 * Celular o tablet montado en la cabina frente al conductor (cámara frontal). FaceLandmarker en
 * modo VIDEO analiza cada cuadro en el propio equipo (sin servidor, funciona sin señal una vez
 * descargado el modelo) y suena una alarma fuerte cuando el estado pasa a rojo:
 * sirena para el sueño (ojos cerrados, cabeceo, somnolencia, fatiga) y pitido alterno para la
 * distracción (mirada fuera de la ruta o rostro no detectado).
 */
import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FaArrowLeft, FaBullseye, FaCompress, FaExpand, FaSlidersH, FaStop, FaTimes, FaTruck, FaVolumeUp } from 'react-icons/fa';
import { useNavigate } from 'react-router-dom';
import { CameraManager, type CameraStatus } from '../engine/camera';
import { loadCatalog } from '../inference/catalog';
import { fileset, loadLib } from '../inference/mediapipe';
import { AlarmaConductor } from './alarma';
import {
  CAMPOS_CONFIG,
  CONFIG_DEFECTO,
  guardarConfig,
  leerConfig,
  MonitorConductor as Monitor,
  type ConductorConfig,
  type EstadoMonitor,
  type Nivel,
} from './monitor';
import './monitor_conductor.css';

const MODELO_ROSTRO = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task';
const COLOR: Record<Nivel, string> = { ok: '#22c55e', aviso: '#f59e0b', alerta: '#ef4444' };

type Fase = 'inicio' | 'cargando' | 'activo';

interface Runtime {
  cam: CameraManager;
  landmarker: FaceLandmarker | null;
  monitor: Monitor;
  raf: number;
  ultimoVideo: number;
  ultimoTs: number;
  ultimaUi: number;
  clave: string;
  cancelado: boolean;
}

async function crearLandmarker(): Promise<{ lm: FaceLandmarker; delegado: string }> {
  const mp = await loadLib();
  const url = await loadCatalog()
    .then((c) => c.mediapipe.face.url)
    .catch(() => MODELO_ROSTRO);
  let ultimoError: unknown = null;
  for (const delegate of ['GPU', 'CPU'] as const) {
    try {
      const lm = await mp.FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: url, delegate },
        runningMode: 'VIDEO',
        numFaces: 1,
        minFaceDetectionConfidence: 0.6,
        minFacePresenceConfidence: 0.6,
        minTrackingConfidence: 0.6,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
      });
      return { lm, delegado: delegate };
    } catch (err) {
      ultimoError = err;
    }
  }
  throw new Error(`No se pudo cargar el modelo de rostro: ${(ultimoError as Error)?.message ?? ultimoError}`);
}

/** Cuadro de esquinas tipo HUD + puntos de iris y nariz (coordenadas sin espejar). */
function dibujar(cv: HTMLCanvasElement, e: EstadoMonitor) {
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  const W = cv.width;
  const H = cv.height;
  ctx.clearRect(0, 0, W, H);
  if (!e.caja) return;
  const color = COLOR[e.nivel];
  const pad = 0.12;
  const bw = e.caja.x1 - e.caja.x0;
  const bh = e.caja.y1 - e.caja.y0;
  const x0 = Math.max(0, e.caja.x0 - bw * pad) * W;
  const y0 = Math.max(0, e.caja.y0 - bh * pad) * H;
  const x1 = Math.min(1, e.caja.x1 + bw * pad) * W;
  const y1 = Math.min(1, e.caja.y1 + bh * pad) * H;
  const L = Math.min(x1 - x0, y1 - y0) * 0.22;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(3, W / 160);
  ctx.lineCap = 'round';
  ctx.shadowColor = color;
  ctx.shadowBlur = 8;
  ctx.beginPath();
  for (const [x, y, dx, dy] of [
    [x0, y0, 1, 1],
    [x1, y0, -1, 1],
    [x0, y1, 1, -1],
    [x1, y1, -1, -1],
  ]) {
    ctx.moveTo(x + dx * L, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y + dy * L);
  }
  ctx.stroke();
  ctx.shadowBlur = 0;
  const r = Math.max(3, W / 180);
  ctx.fillStyle = color;
  e.puntos.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p.x * W, p.y * H, i === 0 ? r * 1.3 : r, 0, Math.PI * 2);
    ctx.fill();
  });
}

const fmt = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d));

export default function MonitorConductor() {
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rt = useRef<Runtime | null>(null);
  const alarma = useRef<AlarmaConductor | null>(null);
  const [cfg, setCfg] = useState<ConductorConfig>(leerConfig);
  const cfgRef = useRef(cfg);
  const [fase, setFase] = useState<Fase>('inicio');
  const [error, setError] = useState<string | null>(null);
  const [estado, setEstado] = useState<EstadoMonitor | null>(null);
  const [cam, setCam] = useState<CameraStatus | null>(null);
  const [delegado, setDelegado] = useState<string | null>(null);
  const [ajustes, setAjustes] = useState(false);
  const [pantallaCompleta, setPantallaCompleta] = useState(false);

  const getAlarma = () => (alarma.current ??= new AlarmaConductor());

  useEffect(() => {
    cfgRef.current = cfg;
    rt.current?.monitor.setConfig(cfg);
    guardarConfig(cfg);
  }, [cfg]);

  useEffect(() => {
    const onFs = () => setPantallaCompleta(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const detener = useCallback(() => {
    const r = rt.current;
    rt.current = null;
    if (r) {
      r.cancelado = true;
      cancelAnimationFrame(r.raf);
      r.cam.stop();
      r.landmarker?.close();
    }
    alarma.current?.set('off');
    const cv = canvasRef.current;
    cv?.getContext('2d')?.clearRect(0, 0, cv.width, cv.height);
  }, []);

  // al salir de la pantalla: cámara, modelo y audio fuera
  useEffect(
    () => () => {
      detener();
      alarma.current?.cerrar();
      alarma.current = null;
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    },
    [detener],
  );

  const loop = useCallback(() => {
    const r = rt.current;
    const video = videoRef.current;
    const cv = canvasRef.current;
    if (!r || r.cancelado || !video || !cv) return;
    r.raf = requestAnimationFrame(loop);
    if (!r.landmarker || video.readyState < 2 || video.currentTime === r.ultimoVideo) return;
    r.ultimoVideo = video.currentTime;
    const W = video.videoWidth;
    const H = video.videoHeight;
    if (!W || !H) return;
    if (cv.width !== W || cv.height !== H) {
      cv.width = W;
      cv.height = H;
    }
    const now = performance.now();
    r.ultimoTs = Math.max(Math.round(now), r.ultimoTs + 1);
    let res;
    try {
      res = r.landmarker.detectForVideo(video, r.ultimoTs);
    } catch {
      return;
    }
    const lms = res.faceLandmarks?.[0];
    const blend: Record<string, number> = {};
    res.faceBlendshapes?.[0]?.categories?.forEach((c) => {
      blend[c.categoryName] = c.score;
    });
    const e = r.monitor.update(
      lms ? { landmarks: lms, blendshapes: blend, matriz: res.facialTransformationMatrixes?.[0]?.data ?? null } : null,
      W,
      H,
      now,
    );
    dibujar(cv, e);
    const al = getAlarma();
    al.set(e.nivel === 'alerta' && e.tipo ? e.tipo : 'off');
    if (e.avisoNuevo) al.aviso();
    // la interfaz se refresca ~7 veces por segundo, o al instante si cambia el estado
    const clave = `${e.nivel}|${e.etiqueta}|${e.alertas.total}`;
    if (clave !== r.clave || now - r.ultimaUi > 140) {
      r.clave = clave;
      r.ultimaUi = now;
      setEstado(e);
    }
  }, []);

  const iniciar = () => {
    // Gesto del usuario: el audio y la pantalla completa se piden ANTES de cualquier await
    void getAlarma().desbloquear();
    void rootRef.current?.requestFullscreen?.().catch(() => undefined);
    const video = videoRef.current;
    if (!video) return;
    detener();
    setError(null);
    setEstado(null);
    setFase('cargando');
    const camara = new CameraManager(video, { facingMode: 'user', idealWidth: 640, idealHeight: 480 });
    const r: Runtime = {
      cam: camara,
      landmarker: null,
      monitor: new Monitor(cfgRef.current),
      raf: 0,
      ultimoVideo: -1,
      ultimoTs: -1,
      ultimaUi: 0,
      clave: '',
      cancelado: false,
    };
    rt.current = r;
    camara.subscribe((s) => {
      if (!r.cancelado) setCam({ ...s });
    });
    Promise.all([camara.start(), crearLandmarker()])
      .then(([, { lm, delegado: d }]) => {
        if (r.cancelado) {
          lm.close();
          return;
        }
        const s = camara.current;
        if (s.state === 'error') throw new Error(s.error ?? 'No se pudo abrir la cámara');
        r.landmarker = lm;
        setDelegado(d);
        setFase('activo');
        r.raf = requestAnimationFrame(loop);
      })
      .catch((err: unknown) => {
        if (r.cancelado) return;
        detener();
        setError((err as Error).message || String(err));
        setFase('inicio');
      });
  };

  const parar = () => {
    detener();
    setFase('inicio');
    setEstado(null);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  };

  const alternarPantalla = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void rootRef.current?.requestFullscreen?.().catch(() => undefined);
  };

  const probar = () => {
    const al = getAlarma();
    void al.desbloquear().then(() => al.probar('sueno'));
  };

  const nivel: Nivel = estado?.nivel ?? 'ok';
  const alerta = fase === 'activo' && nivel === 'alerta';
  const v = estado?.valores;
  const camError = cam?.state === 'error' ? cam.error : null;

  return (
    <div ref={rootRef} className={`mc-root mc-fase-${fase} mc-nivel-${fase === 'activo' ? nivel : 'ok'} ${estado?.tipo ? `mc-tipo-${estado.tipo}` : ''}`}>
      <div className="mc-stage">
        <div className="mc-espejo">
          <video ref={videoRef} className="mc-video" muted playsInline autoPlay />
          <canvas ref={canvasRef} className="mc-canvas" />
        </div>
        {alerta && <div className="mc-velo" />}
        {alerta && (
          <div className="mc-grito" role="alert">
            {estado?.tipo === 'sueno' ? '¡DESPIERTA!' : '¡MIRA AL FRENTE!'}
          </div>
        )}
      </div>

      <header className="mc-top">
        {fase === 'inicio' ? (
          <button type="button" className="mc-icon-btn" onClick={() => navigate(-1)} aria-label="Volver">
            <FaArrowLeft />
          </button>
        ) : (
          <FaTruck className="mc-top-ico" />
        )}
        <div className="mc-top-title">
          <strong>MONITOR CONDUCTOR</strong>
          <span>
            ALERTAS: <b>{estado?.alertas.total ?? 0}</b>
            {estado && estado.alertas.total > 0 && (
              <small>
                {' '}
                · sueño {estado.alertas.sueno} · distracción {estado.alertas.distraccion}
              </small>
            )}
          </span>
        </div>
        {fase === 'activo' && cam?.wakeLock && <span className="mc-chip">Pantalla fija</span>}
        <button type="button" className="mc-icon-btn" onClick={() => setAjustes(true)} aria-label="Ajustes">
          <FaSlidersH />
        </button>
        <button type="button" className="mc-icon-btn" onClick={alternarPantalla} aria-label="Pantalla completa">
          {pantallaCompleta ? <FaCompress /> : <FaExpand />}
        </button>
      </header>

      {fase !== 'activo' ? (
        <div className="mc-inicio">
          <div className="mc-card">
            <FaTruck className="mc-card-ico" />
            <h1>Monitor de conductor</h1>
            <p>Detecta sueño (ojos cerrados, cabeceo, bostezos) y distracción (mirada fuera de la ruta) y suena una alarma fuerte.</p>
            <ul>
              <li>Monta el celular o la tablet frente al conductor, a la altura del tablero, con la cámara frontal hacia su rostro.</li>
              <li>Sube el volumen al máximo y quita el modo silencio.</li>
              <li>Al iniciar, mira al frente (hacia la ruta) un segundo: así se calibra.</li>
              <li>Mantén esta pantalla abierta mientras manejas.</li>
            </ul>
            {(error || camError) && <div className="mc-error">{error || camError}</div>}
            <button type="button" className="mc-btn mc-btn-main" onClick={iniciar} disabled={fase === 'cargando'}>
              {fase === 'cargando' ? 'Cargando cámara y modelo…' : 'Iniciar monitor'}
            </button>
            <button type="button" className="mc-btn mc-btn-sec" onClick={probar}>
              <FaVolumeUp /> Probar alarma
            </button>
            <p className="mc-nota">Es una ayuda: no reemplaza el descanso. Si suena la alarma de sueño, detente en un lugar seguro.</p>
          </div>
        </div>
      ) : (
        <footer className="mc-panel">
          <div className="mc-estado">
            <span className="mc-dot" />
            <div>
              <strong>{estado?.etiqueta ?? 'INICIANDO'}</strong>
              <span>{estado?.motivo ?? 'Buscando el rostro…'}</span>
            </div>
          </div>
          <div className="mc-valores">
            <span>
              Yaw <b>{fmt(v?.yaw)}°</b>
            </span>
            <span>
              Pitch <b>{fmt(v?.pitch)}°</b>
            </span>
            <span>
              Mirada{' '}
              <b>
                {fmt(v?.gx, 2)} / {fmt(v?.gy, 2)}
              </b>
            </span>
            <span>
              EAR{' '}
              <b>
                {fmt(v?.ear, 2)}
                {v?.earBase ? ` / ${fmt(v.earBase, 2)}` : ''}
              </b>
            </span>
            <span>
              Boca <b>{fmt(v?.boca, 2)}</b>
            </span>
            <span>
              PERCLOS <b>{v?.perclos === null || v?.perclos === undefined ? '—' : `${Math.round(v.perclos * 100)}%`}</b>
            </span>
            <span>
              Bostezos <b>{v?.bostezos ?? 0}</b>
            </span>
            {delegado && (
              <span>
                Motor <b>{delegado}</b>
              </span>
            )}
          </div>
          <div className="mc-acciones">
            <button type="button" className="mc-btn mc-btn-sec" onClick={() => rt.current?.monitor.calibrar()}>
              <FaBullseye /> Calibrar
            </button>
            <button type="button" className="mc-btn mc-btn-stop" onClick={parar}>
              <FaStop /> Detener
            </button>
          </div>
          {cam && cam.state !== 'live' && cam.state !== 'idle' && <div className="mc-error">{cam.error ?? 'Reconectando la cámara…'}</div>}
        </footer>
      )}

      {ajustes && <Ajustes cfg={cfg} onChange={setCfg} onClose={() => setAjustes(false)} />}
    </div>
  );
}

function Ajustes({ cfg, onChange, onClose }: { cfg: ConductorConfig; onChange: (c: ConductorConfig) => void; onClose: () => void }) {
  const grupos = ['Distracción', 'Sueño', 'Alarma'] as const;
  return (
    <div className="mc-ajustes" role="dialog" aria-label="Ajustes del monitor">
      <div className="mc-ajustes-head">
        <strong>Ajustes de detección</strong>
        <button type="button" className="mc-icon-btn" onClick={onClose} aria-label="Cerrar">
          <FaTimes />
        </button>
      </div>
      <div className="mc-ajustes-body">
        {grupos.map((g) => (
          <section key={g}>
            <h2>{g}</h2>
            {CAMPOS_CONFIG.filter((c) => c.grupo === g).map((c) => (
              <label key={c.key}>
                <span>
                  {c.label}
                  <b>
                    {cfg[c.key]}
                    {c.unidad ? ` ${c.unidad}` : ''}
                  </b>
                </span>
                <input
                  type="range"
                  min={c.min}
                  max={c.max}
                  step={c.step}
                  value={cfg[c.key]}
                  onChange={(e) => onChange({ ...cfg, [c.key]: Number(e.target.value) })}
                />
              </label>
            ))}
          </section>
        ))}
      </div>
      <div className="mc-ajustes-foot">
        <button type="button" className="mc-btn mc-btn-sec" onClick={() => onChange({ ...CONFIG_DEFECTO })}>
          Restablecer
        </button>
        <button type="button" className="mc-btn mc-btn-main" onClick={onClose}>
          Listo
        </button>
      </div>
    </div>
  );
}
