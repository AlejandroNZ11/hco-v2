/**
 * Vista de cámara de un módulo: video + overlay de anotaciones + estado del motor + edición de
 * geometría sobre la imagen. Maneja el ciclo de vida de CameraManager y VisionPipeline.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FaCog, FaCompress, FaExpand, FaPlay, FaStop, FaVideo } from 'react-icons/fa';
import type { SiteConfig } from '../config/schema';
import type { CameraConfig, CameraGeometry, GeometryTool, ModuleId, VisionEventRecord } from '../core/types';
import { CameraManager, type CameraStatus } from '../engine/camera';
import { drawAnnotations } from '../engine/draw';
import { VisionPipeline, type FrameOutput, type PipelineState } from '../engine/pipeline';
import { EVENT_LABELS, MODULE_COMMANDS, MODULES } from '../modules';
import { DEFAULT_LINE, lineAnnotation } from '../modules/shared';
import AnnotationLayer from './AnnotationLayer';
import GeometryEditor from './GeometryEditor';
import OcrVisor from './OcrVisor';
import type { OcrApuntado } from '../modules/ocrVisor';
import { SummaryView } from './SummaryView';

const TOOL_LABEL: Record<GeometryTool, string> = {
  linea: 'Línea',
  zonas: 'Zonas',
  calibracion: 'Calibrar piso',
  roi: 'Zona de lectura',
};

interface Props {
  moduleId: ModuleId;
  site: SiteConfig;
  camera: CameraConfig;
  onGeometry: (g: CameraGeometry) => Promise<void> | void;
  onEvent?: (rec: VisionEventRecord) => void;
  /** Diseño compacto de pruebas: botones debajo del video y herramientas dentro de «Ajustes». */
  simple?: boolean;
  /** Notifica si la cámara está encendida y la fase del motor (para el indicador de la página). */
  onPhase?: (running: boolean, phase: string) => void;
}

interface Toast {
  id: string;
  text: string;
  severity: string;
}

export default function CameraRunner({ moduleId, site, camera, onGeometry, onEvent, simple = false, onPhase }: Props) {
  const def = MODULES[moduleId];
  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const camRef = useRef<CameraManager | null>(null);
  const pipeRef = useRef<VisionPipeline | null>(null);
  const onEventRef = useRef(onEvent);
  const siteRef = useRef(site);
  const cameraRef = useRef(camera);
  const [running, setRunning] = useState(false);
  const [camStatus, setCamStatus] = useState<CameraStatus | null>(null);
  const [state, setState] = useState<PipelineState | null>(null);
  const [tool, setTool] = useState<GeometryTool | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [aspect, setAspect] = useState('16 / 9');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [showSettings, setShowSettings] = useState(false);
  const [panelHost, setPanelHost] = useState<HTMLDivElement | null>(null);
  const [focus, setFocus] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [ocrModo, setOcrModo] = useState<OcrApuntado>(() => (localStorage.getItem('vision-cv-ocr-modo') === 'texto' ? 'texto' : 'codigo'));
  const ocrModoRef = useRef(ocrModo);
  const [deviceId, setDeviceId] = useState<string>(() => localStorage.getItem('vision-cv-device') || '');

  useEffect(() => {
    onEventRef.current = onEvent;
    siteRef.current = site;
    cameraRef.current = camera;
  });

  const drawFrame = useCallback((f: FrameOutput) => {
    const c = overlayRef.current;
    if (!c) return;
    if (c.width !== f.width || c.height !== f.height) {
      c.width = f.width;
      c.height = f.height;
      setAspect(`${f.width} / ${f.height}`);
    }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    drawAnnotations(ctx, c.width, c.height, f.annotations);
  }, []);

  const pushToast = useCallback((rec: VisionEventRecord) => {
    const t = { id: rec.id, text: `${EVENT_LABELS[rec.event_type] ?? rec.event_type}: ${rec.message}`, severity: rec.severity };
    setToasts((ts) => [t, ...ts].slice(0, 4));
    setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== t.id)), 6000);
    if (rec.severity === 'critical' || rec.severity === 'high') navigator.vibrate?.([200, 100, 200]);
  }, []);

  const stop = useCallback(async () => {
    const p = pipeRef.current;
    pipeRef.current = null;
    await p?.stop();
    camRef.current?.stop();
    camRef.current = null;
    setRunning(false);
    const c = overlayRef.current;
    c?.getContext('2d')?.clearRect(0, 0, c.width, c.height);
  }, []);

  const start = useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    await stop();
    const cam = new CameraManager(video, { deviceId: deviceId || null, facingMode: moduleId === 'fatiga' ? 'user' : 'environment' });
    camRef.current = cam;
    cam.subscribe((s) => {
      setCamStatus(s);
      if (s.width && s.height) setAspect(`${s.width} / ${s.height}`);
    });
    setRunning(true);
    await cam.start();
    if (cam.current.state === 'error') return;
    CameraManager.listDevices().then(setDevices);
    const p = new VisionPipeline({
      video,
      def: def as never,
      site: siteRef.current,
      camera: cameraRef.current,
      onState: setState,
      onFrame: drawFrame,
      onEvent: (rec) => {
        pushToast(rec);
        onEventRef.current?.(rec);
      },
    });
    pipeRef.current = p;
    await p.start();
    if (moduleId === 'ocr') void p.command('modo', ocrModoRef.current);
  }, [def, deviceId, drawFrame, moduleId, pushToast, stop]);

  // Cambios de configuración en caliente (sin recargar modelos ni cámara)
  useEffect(() => {
    void pipeRef.current?.reconfigure(site, camera);
  }, [site, camera]);

  // Al cambiar de módulo o desmontar: detener todo (y guardar el último lote)
  useEffect(() => () => void stop(), [moduleId, stop]);

  const saveGeometry = async (g: CameraGeometry) => {
    setTool(null);
    await onGeometry(g);
  };

  // Con la cámara apagada se muestra la línea de cruce (la guardada o la de por defecto)
  const conteoModo = (site.modulos as Record<string, { modo?: string } | undefined>).conteo_objetos?.modo;
  const usesLine = def.geometry.includes('linea') && !(moduleId === 'conteo_objetos' && conteoModo === 'zona');
  const linea = camera.geometria.linea;
  const invertir = !!camera.geometria.invertir;
  const idleAnnotations = useMemo(() => (usesLine ? lineAnnotation(linea ?? DEFAULT_LINE, invertir) : []), [usesLine, linea, invertir]);

  // En OCR «Leer ahora» es el botón rojo del visor
  const commands = (MODULE_COMMANDS[moduleId] ?? []).filter((c) => !(moduleId === 'ocr' && c.name === 'leer_ahora'));
  const changeOcrModo = useCallback((m: OcrApuntado) => {
    setOcrModo(m);
    ocrModoRef.current = m;
    localStorage.setItem('vision-cv-ocr-modo', m);
    void pipeRef.current?.command('modo', m);
  }, []);
  const getTrack = useCallback(() => camRef.current?.getTrack() ?? null, []);
  const cs = camStatus?.state ?? 'idle';
  const phase = state?.phase ?? 'idle';

  useEffect(() => {
    onPhase?.(running, running ? phase : 'idle');
  }, [onPhase, running, phase]);

  const deviceSelect =
    devices.length > 1 || (simple && devices.length > 0) ? (
      <select
        className="form-select form-select-sm vcv-device"
        value={deviceId}
        onChange={(e) => {
          setDeviceId(e.target.value);
          localStorage.setItem('vision-cv-device', e.target.value);
        }}
      >
        <option value="">Cámara por defecto</option>
        {devices.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || `Cámara ${i + 1}`}
          </option>
        ))}
      </select>
    ) : null;

  const tools = def.geometry.map((t) => (
    <button key={t} type="button" className={`btn btn-sm ${tool === t ? 'btn-primary' : 'btn-outline-primary'}`} onClick={() => setTool(tool === t ? null : t)}>
      {TOOL_LABEL[t]}
    </button>
  ));

  const commandButtons = running
    ? commands.map((c) => (
        <button key={c.name} type="button" className="btn btn-sm btn-outline-dark" onClick={() => pipeRef.current?.command(c.name)}>
          {c.label}
        </button>
      ))
    : null;

  // «Solo cámara»: video a pantalla completa con los controles mínimos. Usa la API de pantalla
  // completa si existe (en iPhone no hay para divs) y en todo caso un layout fijo que cubre todo.
  const toggleFocus = useCallback(async () => {
    const next = !focus;
    setFocus(next);
    try {
      if (next && !document.fullscreenElement) await rootRef.current?.requestFullscreen?.({ navigationUI: 'hide' });
      if (!next && document.fullscreenElement) await document.exitFullscreen();
    } catch {
      /* sin pantalla completa: queda el layout fijo */
    }
  }, [focus]);

  useEffect(() => {
    if (!focus) return;
    const onFs = () => {
      if (!document.fullscreenElement) setFocus(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFocus(false);
    };
    document.addEventListener('fullscreenchange', onFs);
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [focus]);

  const arNum = (() => {
    const [w, h] = aspect.split('/').map((v) => Number(v.trim()));
    return w > 0 && h > 0 ? w / h : 16 / 9;
  })();

  const focusButton = (
    <button type="button" className={`btn ${simple ? '' : 'btn-sm '}${focus ? 'btn-light' : 'btn-outline-dark'} vcv-focus-btn`} onClick={toggleFocus} title={focus ? 'Salir de solo cámara' : 'Ver solo la cámara'}>
      {focus ? <FaCompress /> : <FaExpand />} {focus ? 'Salir' : 'Solo cámara'}
    </button>
  );

  // En modo simple la lista de cámaras se pide al abrir «Ajustes» (antes de encender)
  useEffect(() => {
    if (simple && showSettings && !devices.length) CameraManager.listDevices().then(setDevices).catch(() => undefined);
  }, [simple, showSettings, devices.length]);

  return (
    <div ref={rootRef} className={`vcv-runner${focus ? ' vcv-focus' : ''}`}>
      {!simple && (<div className="vcv-toolbar">
        {!running ? (
          <button type="button" className="btn btn-success btn-sm" onClick={start}>
            <FaPlay /> Iniciar
          </button>
        ) : (
          <button type="button" className="btn btn-danger btn-sm" onClick={stop}>
            <FaStop /> Detener
          </button>
        )}
        {focusButton}
        {deviceSelect}
        {tools}
        {commandButtons}
      </div>)}

      <div className="vcv-stage" style={{ aspectRatio: aspect, ['--vcv-ar' as string]: arNum }}>
        <video ref={videoRef} className="vcv-video" playsInline muted />
        <canvas ref={overlayRef} className="vcv-overlay" style={tool ? { visibility: 'hidden' } : undefined} />
        {running && !tool && moduleId === 'ocr' && cs === 'live' && (
          <OcrVisor
            aspect={arNum}
            customRoi={camera.geometria.roi ?? null}
            modo={ocrModo}
            onModo={changeOcrModo}
            onShoot={() => void pipeRef.current?.command('leer_ahora')}
            summary={state?.summary}
            live={cs === 'live'}
            getTrack={getTrack}
            manual={(site.modulos as Record<string, { modo?: string } | undefined>).ocr?.modo === 'manual'}
          />
        )}
        {!running && !tool && idleAnnotations.length > 0 && <AnnotationLayer annotations={idleAnnotations} />}
        {tool && <GeometryEditor tool={tool} geometry={camera.geometria} onSave={saveGeometry} onCancel={() => setTool(null)} panelHost={panelHost} />}
        {!running && !tool && !simple && <div className="vcv-stage-msg">Pulsa «Iniciar» para encender la cámara</div>}
        {!running && !tool && simple && (
          <div className="vcv-stage-idle">
            <FaVideo />
            <span>Cámara detenida</span>
          </div>
        )}
        {running && (cs === 'starting' || phase === 'loading') && <div className="vcv-stage-msg">{state?.message || 'Abriendo cámara…'}</div>}
        {cs === 'reconnecting' && <div className="vcv-stage-msg warn">Reconectando cámara… ({camStatus?.error})</div>}
        {cs === 'error' && <div className="vcv-stage-msg error">{camStatus?.error}</div>}
        <div className="vcv-toasts">
          {toasts.map((t) => (
            <div key={t.id} className={`vcv-toast sev-${t.severity}`}>
              {t.text}
            </div>
          ))}
        </div>
      </div>
      <div ref={setPanelHost} className="vcv-geo-host" />

      {simple && (
        <>
          <div className="vcv-simple-bar">
            {!running ? (
              <button type="button" className="btn btn-primary" onClick={start}>
                <FaVideo /> Iniciar cámara
              </button>
            ) : (
              <button type="button" className="btn btn-danger" onClick={stop}>
                <FaStop /> Detener cámara
              </button>
            )}
            {focusButton}
            {!focus && (
              <button type="button" className={`btn ${showSettings ? 'btn-secondary' : 'btn-light border'}`} onClick={() => setShowSettings((v) => !v)}>
                <FaCog /> Ajustes
              </button>
            )}
            {commandButtons}
          </div>
          {showSettings && !focus && (
            <div className="vcv-simple-settings">
              {deviceSelect}
              {tools.length ? tools : <span className="text-muted small">Este módulo no requiere marcar línea ni zonas.</span>}
            </div>
          )}
        </>
      )}

      {running && state && (
        <div className="vcv-status">
          <span className={`vcv-dot ${phase}`} />
          <span>{phase === 'running' ? 'Analizando' : phase === 'loading' ? 'Cargando' : phase === 'error' ? 'Error' : 'Detenido'}</span>
          <span>{state.fps} FPS</span>
          <span>{state.ms} ms</span>
          <span>{state.backend === 'remote' ? 'Servidor' : 'Dispositivo'}</span>
          <span title="Pantalla siempre encendida">{camStatus?.wakeLock ? 'Pantalla activa' : 'Sin Wake Lock'}</span>
          {state.device.battery !== null && (
            <span>
              Batería {state.device.battery}%{state.device.charging ? ' (cargando)' : ''}
            </span>
          )}
          {state.throttle && <span className="text-warning">{state.throttle}</span>}
          {state.message && <span className="text-danger">{state.message}</span>}
        </div>
      )}
      {state?.warnings?.length ? (
        <ul className="vcv-warnings">
          {state.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
      {state?.confirming?.length ? (
        <div className="vcv-confirming">
          {state.confirming.map((c) => (
            <div key={c.key} className="vcv-confirm-item">
              <span>{c.label}</span>
              <div className="vcv-bar">
                <div style={{ width: `${Math.round(c.progress * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {state && <SummaryView moduleId={moduleId} summary={state.summary} />}
    </div>
  );
}
