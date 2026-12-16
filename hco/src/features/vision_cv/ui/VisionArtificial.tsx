/**
 * Visión Artificial — página rápida de pruebas: /vision/artificial?modulo=<id>
 *
 * A diferencia del Centro de Visión, NO pide registrar el equipo como cámara: usa una cámara
 * de prueba propia de este dispositivo (`prueba-<id>`), cuya línea/zonas se guardan solo en
 * este navegador. Los eventos sí se registran (Dexie → Drive → Supabase) con ese camera_id,
 * así se pueden revisar y luego filtrar como pruebas.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { IconType } from 'react-icons';
import {
  FaBarcode,
  FaBed,
  FaBoxOpen,
  FaHardHat,
  FaMobileAlt,
  FaRoad,
  FaSyncAlt,
  FaTruck,
  FaTruckLoading,
  FaUserCheck,
  FaUsers,
  FaWalking,
} from 'react-icons/fa';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useVisionConfig } from '../config/configService';
import { defaultSiteConfig, newCamera } from '../config/schema';
import { getDeviceId, requestPersistentStorage } from '../core/db';
import { isModuleId, MODULE_IDS, type CameraConfig, type CameraGeometry, type ModuleId } from '../core/types';
import { EVENT_LABELS, MODULES } from '../modules';
import { syncService } from '../sync/syncService';
import CameraRunner from './CameraRunner';
import { dayRange, driveImageUrl, useLocalEvents, useObjectUrl, useRemoteEvents, useToday } from './hooks';
import SyncBadge from './SyncBadge';
import '../vision_cv.css';

const ICONS: Record<ModuleId, IconType> = {
  epp: FaHardHat,
  conteo_objetos: FaBoxOpen,
  aforo: FaUsers,
  ergonomia: FaWalking,
  montacargas: FaTruckLoading,
  pasillos: FaRoad,
  ocr: FaBarcode,
  celular: FaMobileAlt,
  fatiga: FaBed,
};

const GEOM_KEY = 'vision-cv-prueba-geometria';

function readGeometry(): Partial<Record<ModuleId, CameraGeometry>> {
  try {
    return JSON.parse(localStorage.getItem(GEOM_KEY) || '{}');
  } catch {
    return {};
  }
}

const PHASE_LABEL: Record<string, string> = {
  idle: 'Detenido',
  loading: 'Cargando',
  running: 'Analizando',
  error: 'Error',
};

export default function VisionArtificial() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const raw = params.get('modulo');
  const moduleId: ModuleId = isModuleId(raw) ? raw : 'epp';
  const def = MODULES[moduleId];
  const { loaded } = useVisionConfig();
  const [geoms, setGeoms] = useState(readGeometry);
  const [phase, setPhase] = useState('idle');

  useEffect(() => {
    void requestPersistentStorage();
    void syncService.start();
  }, []);

  // Arranca al instante con los umbrales por defecto; cuando llega la configuración central
  // (Supabase o caché local) se aplica en caliente sin reiniciar la cámara.
  const fallback = useMemo(defaultSiteConfig, []);
  const site = loaded?.config ?? fallback;

  const camera: CameraConfig = useMemo(() => {
    const base = newCamera(`prueba-${getDeviceId().slice(0, 8)}`, [moduleId]);
    return { ...base, nombre: 'Equipo de prueba', location_label: 'Pruebas', geometria: geoms[moduleId] ?? base.geometria };
  }, [moduleId, geoms]);

  const onGeometry = useCallback(
    (g: CameraGeometry) => {
      const next = { ...geoms, [moduleId]: g };
      localStorage.setItem(GEOM_KEY, JSON.stringify(next));
      setGeoms(next);
    },
    [geoms, moduleId],
  );

  const onPhase = useCallback((running: boolean, p: string) => setPhase(running ? p : 'idle'), []);

  return (
    <div className="vcv-page vcv-va">
      <header className="vcv-va-head">
        <div>
          <h1>Visión Artificial</h1>
          <p>{def.description}</p>
        </div>
        <span className={`vcv-va-pill ${phase}`}>{PHASE_LABEL[phase] ?? phase}</span>
      </header>

      <nav className="vcv-va-tabs">
        {MODULE_IDS.map((m) => {
          const Icon = ICONS[m];
          return (
            <button key={m} type="button" className={m === moduleId ? 'active' : ''} onClick={() => setParams({ modulo: m }, { replace: true })}>
              <Icon />
              <span>{MODULES[m].short}</span>
            </button>
          );
        })}
        {/* Pantalla propia (a pantalla completa, con alarma): no es un módulo del motor */}
        <button type="button" onClick={() => navigate('/vision/conductor')}>
          <FaTruck />
          <span>Conductor</span>
        </button>
        {/* Reconocimiento facial contra la foto de cada empleado: también con pantalla propia */}
        <button type="button" onClick={() => navigate('/vision/personal')}>
          <FaUserCheck />
          <span>Personal</span>
        </button>
      </nav>

      <div className="vcv-va-body">
        <section className="vcv-va-cam">
          <CameraRunner key={moduleId} moduleId={moduleId} site={site} camera={camera} onGeometry={onGeometry} simple onPhase={onPhase} />
        </section>
        <LivePanel moduleId={moduleId} />
      </div>
    </div>
  );
}

function LivePanel({ moduleId }: { moduleId: ModuleId }) {
  const hoy = useToday();
  // null = hoy (en vivo); así el panel pasa solo al día siguiente a medianoche
  const [elegida, setElegida] = useState<string | null>(null);
  const fecha = elegida ?? hoy;
  const esHoy = fecha === hoy;
  const { since, until, sinceMs, untilMs } = useMemo(() => dayRange(fecha), [fecha]);
  const remote = useRemoteEvents(moduleId, since, 300, until);
  const local = useLocalEvents(moduleId, 200, { from: sinceMs, to: untilMs });
  const fechaTexto = new Date(sinceMs).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' });

  // Une lo local (aún sin subir) con lo remoto, sin duplicar por id
  const rows = useMemo(() => {
    const map = new Map<string, Row>();
    // Al cambiar de fecha, los datos anteriores siguen un instante en memoria: no se muestran
    const delDia = (ms: number) => ms >= sinceMs && ms < untilMs;
    for (const r of remote.rows) {
      if (!delDia(new Date(r.created_at).getTime())) continue;
      map.set(r.id, { id: r.id, event_type: r.event_type, message: r.message ?? '', created: new Date(r.created_at).getTime(), estado: r.estado, pendiente: false, foto: r.image_url ?? r.drive_url, blob: null });
    }
    for (const l of local ?? []) {
      if (!delDia(l.created_ms)) continue;
      const prev = map.get(l.id);
      if (prev) {
        // ya está en Supabase: si la foto aún no llegó, se muestra la de este equipo
        if (!prev.foto && l.image) prev.blob = l.image;
        continue;
      }
      map.set(l.id, { id: l.id, event_type: l.event_type, message: l.message, created: l.created_ms, estado: 'abierto', pendiente: l.sync_status !== 'synced', foto: l.drive_file_id ?? l.drive_url, blob: l.image });
    }
    return [...map.values()].sort((a, b) => b.created - a.created);
  }, [remote.rows, local, sinceMs, untilMs]);

  const porRevisar = rows.filter((r) => r.estado === 'abierto').length;
  const top = useMemo(() => {
    const c = new Map<string, number>();
    rows.forEach((r) => c.set(r.event_type, (c.get(r.event_type) ?? 0) + 1));
    const best = [...c.entries()].sort((a, b) => b[1] - a[1])[0];
    return best ? EVENT_LABELS[best[0]] ?? best[0] : '—';
  }, [rows]);

  return (
    <aside className="vcv-va-panel">
      <h2>Panel en vivo · {MODULES[moduleId].short}</h2>
      <div className="vcv-va-panel-bar">
        {esHoy ? (
          <span className="vcv-va-live">Tiempo real</span>
        ) : (
          <button type="button" className="btn btn-light border btn-sm" onClick={() => setElegida(null)}>
            Volver a hoy
          </button>
        )}
        <label className="vcv-va-fecha">
          Fecha
          <input
            type="date"
            className="form-control form-control-sm"
            value={fecha}
            max={hoy}
            onChange={(e) => {
              const v = e.target.value;
              setElegida(v && v < hoy ? v : null);
            }}
          />
        </label>
        <button type="button" className="btn btn-light border btn-sm" onClick={remote.reload}>
          <FaSyncAlt /> Recargar
        </button>
      </div>
      <div className="vcv-va-stats">
        <div>
          <strong className="text-danger">{rows.length}</strong>
          <span>{esHoy ? 'Eventos hoy' : 'Eventos del día'}</span>
        </div>
        <div>
          <strong>{porRevisar}</strong>
          <span>Por revisar</span>
        </div>
        <div>
          <strong className="small">{top}</strong>
          <span>Más frecuente</span>
        </div>
      </div>
      <SyncBadge />
      {remote.error && <div className="alert alert-warning py-1 small">Sin conexión con Supabase: se muestran solo los eventos de este equipo.</div>}
      {rows.length === 0 ? (
        <p className="vcv-va-empty">{remote.loading ? 'Cargando…' : esHoy ? 'Sin eventos hoy 👍' : `Sin eventos el ${fechaTexto}`}</p>
      ) : (
        <ul className="vcv-va-list">
          {rows.map((r) => (
            <li key={r.id}>
              <Thumb foto={r.foto} blob={r.blob} />
              <time>{new Date(r.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
              <div>
                <b>{EVENT_LABELS[r.event_type] ?? r.event_type}</b>
                <span>{r.message}</span>
              </div>
              {r.pendiente && <em title="Aún no se sube a Supabase">local</em>}
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

interface Row {
  id: string;
  event_type: string;
  message: string;
  created: number;
  estado: string;
  pendiente: boolean;
  foto: string | null;
  blob: Blob | null;
}

/** Miniatura: la foto local si aún está en el equipo; si no, la de Drive (lh3, como Anomalías). */
function Thumb({ foto, blob }: { foto: string | null; blob: Blob | null }) {
  const local = useObjectUrl(blob);
  const src = local ?? driveImageUrl(foto, 200);
  if (!src) return <div className="vcv-va-thumb empty" />;
  const full = local ?? driveImageUrl(foto, 1600) ?? src;
  return (
    <a href={full} target="_blank" rel="noreferrer">
      <img src={src} alt="" className="vcv-va-thumb" loading="lazy" referrerPolicy="no-referrer" />
    </a>
  );
}
