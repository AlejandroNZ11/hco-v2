/**
 * Centro de Visión por Computadora: /vision/centro?modulo=<id>&vista=camara|eventos|aforo
 * Cada dispositivo actúa como UNA cámara (elegida de la configuración) y ejecuta un módulo.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FaArrowLeft, FaCog, FaPlus } from 'react-icons/fa';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { readLocalCameraId, saveVisionConfig, useVisionConfig, writeLocalCameraId } from '../config/configService';
import { newCamera, type SiteConfig } from '../config/schema';
import { requestPersistentStorage } from '../core/db';
import { isModuleId, MODULE_IDS, type CameraConfig, type CameraGeometry, type ModuleId } from '../core/types';
import { MODULES } from '../modules';
import { syncService } from '../sync/syncService';
import AforoPanel from './AforoPanel';
import CameraRunner from './CameraRunner';
import EventsPanel from './EventsPanel';
import SyncBadge from './SyncBadge';
import '../vision_cv.css';

type Vista = 'camara' | 'eventos' | 'aforo';

export default function VisionCentro() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const raw = params.get('modulo');
  // compatibilidad con los enlaces anteriores (?modulo=conteo)
  const moduleId: ModuleId = raw === 'conteo' ? 'conteo_objetos' : isModuleId(raw) ? raw : 'epp';
  const vista = (params.get('vista') as Vista) || 'camara';
  const { loaded, error } = useVisionConfig();
  const [site, setSite] = useState<SiteConfig | null>(null);
  const [cameraId, setCameraId] = useState<string | null>(readLocalCameraId);
  const [aviso, setAviso] = useState<string | null>(null);

  useEffect(() => {
    if (loaded) setSite(loaded.config);
  }, [loaded]);

  useEffect(() => {
    void requestPersistentStorage();
    void syncService.start();
  }, []);

  const go = (p: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(p).forEach(([k, v]) => next.set(k, v));
    setParams(next, { replace: true });
  };

  // Cámaras que tienen este módulo; si la elegida no lo tiene, igual se permite (se avisa)
  const camaras = site?.camaras ?? [];
  const delModulo = camaras.filter((c) => c.modulos.includes(moduleId));
  const camera: CameraConfig | null = useMemo(() => {
    if (!site) return null;
    const found = site.camaras.find((c) => c.id === cameraId) ?? delModulo[0] ?? site.camaras[0];
    return found ?? null;
  }, [site, cameraId, delModulo]);

  const persist = useCallback(
    async (next: SiteConfig, nota: string) => {
      setSite(next);
      const r = await saveVisionConfig(next, nota);
      setAviso(r.ok ? null : (r.aviso ?? null));
    },
    [],
  );

  const addCamera = async () => {
    if (!site) return;
    const id = window.prompt('ID de la cámara (ej. puerta-principal, faja-1):', `camara-${site.camaras.length + 1}`)?.trim();
    if (!id) return;
    if (site.camaras.some((c) => c.id === id)) {
      setCameraId(id);
      writeLocalCameraId(id);
      return;
    }
    const cam = newCamera(id, [moduleId]);
    cam.location_label = window.prompt('Ubicación (ej. Puerta 1 – Almacén):', '')?.trim() ?? '';
    await persist({ ...site, camaras: [...site.camaras, cam] }, `nueva cámara ${id}`);
    setCameraId(id);
    writeLocalCameraId(id);
  };

  const onGeometry = async (g: CameraGeometry) => {
    if (!site || !camera) return;
    const camaras2 = site.camaras.map((c) =>
      c.id === camera.id ? { ...c, geometria: g, modulos: c.modulos.includes(moduleId) ? c.modulos : [...c.modulos, moduleId] } : c,
    );
    await persist({ ...site, camaras: camaras2 }, `geometría ${camera.id}`);
  };

  const def = MODULES[moduleId];

  return (
    <div className="vcv-page">
      <header className="vcv-header">
        <button type="button" className="btn btn-link p-0" onClick={() => navigate(-1)} aria-label="Volver">
          <FaArrowLeft />
        </button>
        <div>
          <h1>{def.title}</h1>
          <p>{def.description}</p>
        </div>
        <Link to="/vision/config" className="btn btn-sm btn-outline-primary ms-auto">
          <FaCog /> Configuración
        </Link>
      </header>

      <nav className="vcv-modules">
        {MODULE_IDS.map((m) => (
          <button key={m} type="button" className={m === moduleId ? 'active' : ''} onClick={() => go({ modulo: m, vista: m === 'aforo' && vista === 'aforo' ? 'aforo' : 'camara' })}>
            {MODULES[m].short}
          </button>
        ))}
      </nav>

      <SyncBadge />

      {error && <div className="alert alert-danger py-1">{error}</div>}
      {loaded?.warnings.map((w) => (
        <div key={w} className="alert alert-warning py-1">
          {w}
        </div>
      ))}
      {aviso && <div className="alert alert-warning py-1">{aviso}</div>}

      <div className="vcv-camera-pick">
        <label>
          Este equipo es la cámara:
          <select
            className="form-select form-select-sm"
            value={camera?.id ?? ''}
            onChange={(e) => {
              setCameraId(e.target.value);
              writeLocalCameraId(e.target.value);
            }}
          >
            {!camaras.length && <option value="">(sin cámaras)</option>}
            {camaras.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nombre || c.id}
                {c.location_label ? ` — ${c.location_label}` : ''}
                {c.modulos.includes(moduleId) ? '' : ' (otro módulo)'}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={addCamera}>
          <FaPlus /> Cámara
        </button>
      </div>

      <div className="vcv-tabs">
        <button type="button" className={vista === 'camara' ? 'active' : ''} onClick={() => go({ vista: 'camara' })}>
          Cámara
        </button>
        <button type="button" className={vista === 'eventos' ? 'active' : ''} onClick={() => go({ vista: 'eventos' })}>
          Eventos
        </button>
        {moduleId === 'aforo' && (
          <button type="button" className={vista === 'aforo' ? 'active' : ''} onClick={() => go({ vista: 'aforo' })}>
            Aforo y evacuación
          </button>
        )}
      </div>

      {!site ? (
        <p className="vcv-empty">Cargando configuración…</p>
      ) : vista === 'eventos' ? (
        <EventsPanel moduleId={moduleId} />
      ) : vista === 'aforo' && moduleId === 'aforo' ? (
        <AforoPanel site={site} />
      ) : camera ? (
        <CameraRunner key={`${moduleId}-${camera.id}`} moduleId={moduleId} site={site} camera={camera} onGeometry={onGeometry} />
      ) : (
        <div className="vcv-empty">
          <p>Aún no hay cámaras configuradas.</p>
          <button type="button" className="btn btn-primary" onClick={addCamera}>
            <FaPlus /> Registrar este equipo como cámara
          </button>
        </div>
      )}
    </div>
  );
}
