/**
 * Vista de cámara de un módulo: video + overlay de anotaciones + estado del motor + edición de
 * geometría sobre la imagen. Maneja el ciclo de vida de CameraManager y VisionPipeline.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { FaPlay, FaStop } from 'react-icons/fa';
import type { SiteConfig } from '../config/schema';
import type { CameraConfig, CameraGeometry, GeometryTool, ModuleId, VisionEventRecord } from '../core/types';
import { CameraManager, type CameraStatus } from '../engine/camera';
import { drawAnnotations } from '../engine/draw';
import { VisionPipeline, type FrameOutput, type PipelineState } from '../engine/pipeline';
import { EVENT_LABELS, MODULE_COMMANDS, MODULES } from '../modules';
import GeometryEditor from './GeometryEditor';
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
}

interface Toast {
  id: string;
  text: string;
  severity: string;
}

export default function CameraRunner({ moduleId, site, camera, onGeometry, onEvent }: Props) {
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

  const commands = MODULE_COMMANDS[moduleId] ?? [];
  const cs = camStatus?.state ?? 'idle';
  const phase = state?.phase ?? 'idle';

  return (
    <div className="vcv-runner">
      <div className="vcv-toolbar">
        {!running ? (
          <button type="button" className="btn btn-success btn-sm" onClick={start}>
            <FaPlay /> Iniciar
          </button>
        ) : (
          <button type="button" className="btn btn-danger btn-sm" onClick={stop}>
            <FaStop /> Detener
          </button>
        )}
        {devices.length > 1 && (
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
        )}
        {def.geometry.map((t) => (
          <button key={t} type="button" className={`btn btn-sm ${tool === t ? 'btn-primary' : 'btn-outline-primary'}`} onClick={() => setTool(tool === t ? null : t)}>
            {TOOL_LABEL[t]}
          </button>
        ))}
        {running &&
          commands.map((c) => (
            <button key={c.name} type="button" className="btn btn-sm btn-outline-dark" onClick={() => pipeRef.current?.command(c.name)}>
              {c.label}
            </button>
          ))}
      </div>

      <div className="vcv-stage" style={{ aspectRatio: aspect }}>
        <video ref={videoRef} className="vcv-video" playsInline muted />
        <canvas ref={overlayRef} className="vcv-overlay" />
        {tool && <GeometryEditor tool={tool} geometry={camera.geometria} onSave={saveGeometry} onCancel={() => setTool(null)} />}
        {!running && !tool && <div className="vcv-stage-msg">Pulsa «Iniciar» para encender la cámara</div>}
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
