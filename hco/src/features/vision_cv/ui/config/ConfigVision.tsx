/**
 * Configuración de Visión por Computadora (estilo Almacén 3D): sitio, captura, cámaras, zonas
 * del plano y reglas de los 9 módulos, con plano 2D editable y vista 3D en vivo.
 * Se guarda en Supabase (vision_config + historial) y en Dexie; funciona sin internet.
 */
import { useEffect, useMemo, useState } from 'react';
import { FaArrowLeft, FaCube, FaMap, FaPlus, FaSave, FaTrash, FaUndo } from 'react-icons/fa';
import { Link } from 'react-router-dom';
import { saveVisionConfig, useVisionConfig } from '../../config/configService';
import { capturaSchema, moduleConfigSchemas, newCamera, siteConfigSchema, type SiteConfig } from '../../config/schema';
import { MODULE_IDS, type ModuleId } from '../../core/types';
import { REMOTE_URL } from '../../inference/backends';
import { MODULES } from '../../modules';
import { useCameraStatuses } from '../hooks';
import SyncBadge from '../SyncBadge';
import { usePlanBase } from './almacenLayout';
import Plano2D from './Plano2D';
import Plano3D from './Plano3D';
import SchemaForm from './SchemaForm';
import '../../vision_cv.css';

type Tab = 'plano' | 'camaras' | 'zonas' | 'reglas' | 'general';
const ZONE_COLORS: Record<string, string> = {
  pasillo: '#2563eb',
  extintor: '#dc2626',
  operativa: '#16a34a',
  restringida: '#7c3aed',
  carga: '#f59e0b',
  acceso: '#0891b2',
  conteo: '#db2777',
};
const LIVE_LABEL: Record<string, string> = { online: 'En línea', stale: 'Sin señal reciente', offline: 'Desconectada', paused: 'En pausa', error: 'Error' };

export default function ConfigVision() {
  const { loaded, error } = useVisionConfig();
  const [cfg, setCfg] = useState<SiteConfig | null>(null);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<Tab>('plano');
  const [view, setView] = useState<'2d' | '3d'>('2d');
  const [selected, setSelected] = useState<string | null>(null);
  const [modTab, setModTab] = useState<ModuleId>('epp');
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<[number, number][]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const statuses = useCameraStatuses();

  useEffect(() => {
    if (loaded && !dirty) setCfg(loaded.config);
  }, [loaded, dirty]);

  const base = usePlanBase(!!cfg?.sitio.usar_almacen_3d, cfg?.sitio.ancho_m ?? 60, cfg?.sitio.largo_m ?? 80);

  const update = (fn: (c: SiteConfig) => SiteConfig) => {
    setCfg((c) => (c ? fn(c) : c));
    setDirty(true);
  };

  const cam = useMemo(() => cfg?.camaras.find((c) => c.id === selected) ?? null, [cfg, selected]);
  const updateCam = (patch: Partial<SiteConfig['camaras'][number]>) =>
    update((c) => ({ ...c, camaras: c.camaras.map((x) => (x.id === selected ? { ...x, ...patch } : x)) }));

  const save = async () => {
    if (!cfg) return;
    const v = siteConfigSchema.safeParse(cfg);
    if (!v.success) {
      setMsg({ ok: false, text: `Revisa los datos: ${v.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join(' · ')}` });
      return;
    }
    setSaving(true);
    const r = await saveVisionConfig(v.data, 'editor de configuración');
    setSaving(false);
    setDirty(false);
    setMsg(r.ok ? { ok: true, text: 'Configuración guardada en Supabase.' } : { ok: false, text: r.aviso ?? 'Guardado solo en este equipo.' });
  };

  const addCamera = () => {
    if (!cfg) return;
    const id = window.prompt('ID de la cámara (sin espacios):', `camara-${cfg.camaras.length + 1}`)?.trim();
    if (!id || cfg.camaras.some((c) => c.id === id)) return;
    const c = newCamera(id, []);
    const bb = base.bounds;
    c.posicion = { x: Math.round((bb.xMin + bb.xMax) / 2), y: 3, z: Math.round((bb.zMin + bb.zMax) / 2) };
    update((s) => ({ ...s, camaras: [...s.camaras, c] }));
    setSelected(id);
    setTab('camaras');
  };

  const finishZone = () => {
    if (draft.length < 3) return;
    const nombre = window.prompt('Nombre de la zona:', `Zona ${(cfg?.zonas.length ?? 0) + 1}`)?.trim() || 'Zona';
    update((c) => ({
      ...c,
      zonas: [...c.zonas, { id: `pz${Date.now().toString(36)}`, nombre, tipo: 'pasillo', poligono: draft, aforo_max: null, color: ZONE_COLORS.pasillo }],
    }));
    setDraft([]);
    setDrawing(false);
    setTab('zonas');
  };

  if (!cfg) {
    return (
      <div className="vcv-page">
        <p className="vcv-empty">{error ?? 'Cargando configuración…'}</p>
      </div>
    );
  }

  return (
    <div className="vcv-page vcv-config">
      <header className="vcv-header">
        <Link to="/vision/centro" className="btn btn-link p-0" aria-label="Volver">
          <FaArrowLeft />
        </Link>
        <div>
          <h1>Configuración de Visión IA</h1>
          <p>
            {cfg.sitio.nombre} · {cfg.camaras.length} cámara(s) · {cfg.zonas.length} zona(s) ·{' '}
            {loaded?.origin === 'remote' ? 'desde Supabase' : loaded?.origin === 'local' ? 'copia local' : 'valores iniciales'}
          </p>
        </div>
        <div className="ms-auto vcv-row">
          {dirty && (
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setDirty(false)}>
              <FaUndo /> Descartar
            </button>
          )}
          <button type="button" className="btn btn-sm btn-primary" disabled={!dirty || saving} onClick={save}>
            <FaSave /> {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </header>
      <SyncBadge />
      {msg && <div className={`alert py-1 ${msg.ok ? 'alert-success' : 'alert-warning'}`}>{msg.text}</div>}
      {loaded?.warnings.map((w) => (
        <div key={w} className="alert alert-warning py-1">
          {w}
        </div>
      ))}

      <div className="vcv-tabs">
        {(
          [
            ['plano', 'Plano'],
            ['camaras', 'Cámaras'],
            ['zonas', 'Zonas'],
            ['reglas', 'Reglas por módulo'],
            ['general', 'Sitio y captura'],
          ] as [Tab, string][]
        ).map(([k, l]) => (
          <button key={k} type="button" className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>

      <div className="vcv-config-body">
        <section className="vcv-plan-wrap">
          <div className="vcv-row">
            <button type="button" className={`btn btn-sm ${view === '2d' ? 'btn-dark' : 'btn-outline-dark'}`} onClick={() => setView('2d')}>
              <FaMap /> 2D (editar)
            </button>
            <button type="button" className={`btn btn-sm ${view === '3d' ? 'btn-dark' : 'btn-outline-dark'}`} onClick={() => setView('3d')}>
              <FaCube /> 3D
            </button>
            <button type="button" className="btn btn-sm btn-outline-primary" onClick={addCamera}>
              <FaPlus /> Cámara
            </button>
            {!drawing ? (
              <button
                type="button"
                className="btn btn-sm btn-outline-warning"
                onClick={() => {
                  setView('2d');
                  setDrawing(true);
                  setDraft([]);
                }}
              >
                <FaPlus /> Zona en plano
              </button>
            ) : (
              <>
                <button type="button" className="btn btn-sm btn-warning" disabled={draft.length < 3} onClick={finishZone}>
                  Cerrar zona ({draft.length})
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  onClick={() => {
                    setDrawing(false);
                    setDraft([]);
                  }}
                >
                  Cancelar
                </button>
              </>
            )}
            <small className="text-muted">{base.source === 'almacen' ? 'Fondo: racks del Almacén 3D' : 'Fondo: rectángulo del sitio'}</small>
          </div>
          {view === '2d' ? (
            <Plano2D
              site={cfg}
              base={base}
              selected={selected}
              onSelect={setSelected}
              onMoveCamera={(id, x, z) =>
                update((c) => ({ ...c, camaras: c.camaras.map((k) => (k.id === id ? { ...k, posicion: { ...k.posicion, x, z } } : k)) }))
              }
              drawing={drawing}
              draft={draft}
              onDraftPoint={(p) => setDraft((d) => [...d, p])}
              statuses={statuses}
            />
          ) : (
            <Plano3D site={cfg} base={base} statuses={statuses} selected={selected} onSelect={setSelected} />
          )}
          <div className="vcv-legend">
            <span className="vcv-live online">En línea</span>
            <span className="vcv-live stale">Sin señal reciente</span>
            <span className="vcv-live offline">Desconectada</span>
            <span className="vcv-live error">Error</span>
          </div>
        </section>

        <section className="vcv-side">
          {tab === 'plano' && (
            <div className="vcv-card">
              <h6>Cómo usar</h6>
              <ul className="small">
                <li>Arrastra las cámaras sobre el plano 2D; el abanico es su campo de visión.</li>
                <li>«Zona en plano» dibuja áreas del CD (pasillos, extintores, accesos) para reportes y aforo por zona.</li>
                <li>Las líneas de conteo y zonas sobre la imagen se dibujan desde la pantalla de cada cámara.</li>
                <li>Cada celular elige qué cámara es en el Centro de Visión.</li>
              </ul>
              {cam && <p className="small mb-0">Seleccionada: <b>{cam.nombre || cam.id}</b> — edítala en «Cámaras».</p>}
            </div>
          )}

          {tab === 'camaras' && (
            <div className="vcv-card">
              <div className="vcv-cam-list">
                {cfg.camaras.map((c) => {
                  const st = statuses.get(c.id);
                  return (
                    <button key={c.id} type="button" className={c.id === selected ? 'active' : ''} onClick={() => setSelected(c.id)}>
                      <span className={`vcv-live ${st?.live ?? 'offline'}`}>{LIVE_LABEL[st?.live ?? 'offline']}</span>
                      <b>{c.nombre || c.id}</b>
                      <small>{c.modulos.map((m) => MODULES[m].short).join(', ') || 'sin módulos'}</small>
                    </button>
                  );
                })}
              </div>
              {cam ? (
                <div className="vcv-form-grid">
                  <label>
                    ID
                    <input className="form-control form-control-sm" value={cam.id} disabled />
                  </label>
                  <label>
                    Nombre
                    <input className="form-control form-control-sm" value={cam.nombre} onChange={(e) => updateCam({ nombre: e.target.value })} />
                  </label>
                  <label>
                    Ubicación
                    <input className="form-control form-control-sm" value={cam.location_label} onChange={(e) => updateCam({ location_label: e.target.value })} />
                  </label>
                  <label>
                    Zona del plano
                    <select className="form-select form-select-sm" value={cam.zona_id ?? ''} onChange={(e) => updateCam({ zona_id: e.target.value || null })}>
                      <option value="">(ninguna)</option>
                      {cfg.zonas.map((z) => (
                        <option key={z.id} value={z.id}>
                          {z.nombre}
                        </option>
                      ))}
                    </select>
                  </label>
                  <fieldset className="vcv-fieldset">
                    <legend>Módulos</legend>
                    {MODULE_IDS.map((m) => (
                      <label key={m} className="vcv-check">
                        <input
                          type="checkbox"
                          checked={cam.modulos.includes(m)}
                          onChange={(e) => updateCam({ modulos: e.target.checked ? [...cam.modulos, m] : cam.modulos.filter((x) => x !== m) })}
                        />{' '}
                        {MODULES[m].short}
                      </label>
                    ))}
                  </fieldset>
                  {(
                    [
                      ['x', 'X (m)'],
                      ['z', 'Z (m)'],
                      ['y', 'Altura (m)'],
                    ] as const
                  ).map(([k, l]) => (
                    <label key={k}>
                      {l}
                      <input
                        type="number"
                        step="0.1"
                        className="form-control form-control-sm"
                        value={cam.posicion[k]}
                        onChange={(e) => updateCam({ posicion: { ...cam.posicion, [k]: Number(e.target.value) } })}
                      />
                    </label>
                  ))}
                  <label>
                    Rumbo ({Math.round(cam.rumbo_deg)}°)
                    <input type="range" min={-180} max={180} value={cam.rumbo_deg} onChange={(e) => updateCam({ rumbo_deg: Number(e.target.value) })} />
                  </label>
                  <label>
                    Inclinación ({cam.inclinacion_deg}°)
                    <input type="range" min={0} max={90} value={cam.inclinacion_deg} onChange={(e) => updateCam({ inclinacion_deg: Number(e.target.value) })} />
                  </label>
                  <label>
                    Campo de visión ({cam.fov_deg}°)
                    <input type="range" min={20} max={160} value={cam.fov_deg} onChange={(e) => updateCam({ fov_deg: Number(e.target.value) })} />
                  </label>
                  <label>
                    Alcance (m)
                    <input type="number" min={1} max={100} className="form-control form-control-sm" value={cam.alcance_m} onChange={(e) => updateCam({ alcance_m: Number(e.target.value) })} />
                  </label>
                  <label className="vcv-check">
                    <input type="checkbox" checked={cam.activa} onChange={(e) => updateCam({ activa: e.target.checked })} /> Activa
                  </label>
                  <div className="small text-muted">
                    Geometría en imagen: {cam.geometria.linea ? 'línea ✓' : 'sin línea'} · {cam.geometria.zonas?.length ?? 0} zona(s) ·{' '}
                    {cam.geometria.calibracion ? 'piso calibrado ✓' : 'sin calibrar'} · {cam.geometria.roi ? 'ROI ✓' : 'sin ROI'}
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-danger"
                    onClick={() => {
                      if (!window.confirm(`¿Quitar la cámara ${cam.id} de la configuración? Sus eventos se conservan.`)) return;
                      update((c) => ({ ...c, camaras: c.camaras.filter((x) => x.id !== cam.id) }));
                      setSelected(null);
                    }}
                  >
                    <FaTrash /> Quitar cámara
                  </button>
                </div>
              ) : (
                <p className="small">Selecciona una cámara en la lista o en el plano.</p>
              )}
            </div>
          )}

          {tab === 'zonas' && (
            <div className="vcv-card">
              {!cfg.zonas.length && <p className="small">Sin zonas. Usa «Zona en plano» y haz clic en los vértices.</p>}
              {cfg.zonas.map((z) => (
                <div key={z.id} className="vcv-zone-row">
                  <input
                    className="form-control form-control-sm"
                    value={z.nombre}
                    onChange={(e) => update((c) => ({ ...c, zonas: c.zonas.map((x) => (x.id === z.id ? { ...x, nombre: e.target.value } : x)) }))}
                  />
                  <select
                    className="form-select form-select-sm"
                    value={z.tipo}
                    onChange={(e) =>
                      update((c) => ({
                        ...c,
                        zonas: c.zonas.map((x) => (x.id === z.id ? { ...x, tipo: e.target.value as typeof z.tipo, color: ZONE_COLORS[e.target.value] ?? x.color } : x)),
                      }))
                    }
                  >
                    {Object.keys(ZONE_COLORS).map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={0}
                    className="form-control form-control-sm vcv-num"
                    title="Aforo máximo"
                    placeholder="aforo"
                    value={z.aforo_max ?? ''}
                    onChange={(e) =>
                      update((c) => ({ ...c, zonas: c.zonas.map((x) => (x.id === z.id ? { ...x, aforo_max: e.target.value === '' ? null : Number(e.target.value) } : x)) }))
                    }
                  />
                  <button type="button" className="btn btn-sm btn-link text-danger" onClick={() => update((c) => ({ ...c, zonas: c.zonas.filter((x) => x.id !== z.id) }))}>
                    <FaTrash />
                  </button>
                </div>
              ))}
            </div>
          )}

          {tab === 'reglas' && (
            <div className="vcv-card">
              <div className="vcv-modules small">
                {MODULE_IDS.map((m) => (
                  <button key={m} type="button" className={m === modTab ? 'active' : ''} onClick={() => setModTab(m)}>
                    {MODULES[m].short}
                  </button>
                ))}
              </div>
              <p className="small text-muted">{MODULES[modTab].description}</p>
              <SchemaForm
                schema={moduleConfigSchemas[modTab] as never}
                value={cfg.modulos[modTab] as Record<string, unknown>}
                onChange={(v) => update((c) => ({ ...c, modulos: { ...c.modulos, [modTab]: v } }))}
              />
              <button
                type="button"
                className="btn btn-sm btn-link"
                onClick={() => update((c) => ({ ...c, modulos: { ...c.modulos, [modTab]: moduleConfigSchemas[modTab].parse({}) } }))}
              >
                Restablecer valores por defecto
              </button>
            </div>
          )}

          {tab === 'general' && (
            <div className="vcv-card">
              <h6>Sitio</h6>
              <div className="vcv-form-grid">
                <label>
                  Nombre
                  <input className="form-control form-control-sm" value={cfg.sitio.nombre} onChange={(e) => update((c) => ({ ...c, sitio: { ...c.sitio, nombre: e.target.value } }))} />
                </label>
                {(['ancho_m', 'largo_m', 'alto_m'] as const).map((k) => (
                  <label key={k}>
                    {k.replace('_m', '')} (m)
                    <input
                      type="number"
                      className="form-control form-control-sm"
                      value={cfg.sitio[k]}
                      onChange={(e) => update((c) => ({ ...c, sitio: { ...c.sitio, [k]: Number(e.target.value) } }))}
                    />
                  </label>
                ))}
                <label className="vcv-check">
                  <input
                    type="checkbox"
                    checked={cfg.sitio.usar_almacen_3d}
                    onChange={(e) => update((c) => ({ ...c, sitio: { ...c.sitio, usar_almacen_3d: e.target.checked } }))}
                  />{' '}
                  Usar el plano del Almacén 3D como fondo
                </label>
              </div>
              <h6 className="mt-3">Captura y motor</h6>
              {!REMOTE_URL && <p className="small text-muted">Motor «remoto» requiere VITE_VISION_API_URL (backend FastAPI). Sin eso se usa el dispositivo.</p>}
              <SchemaForm schema={capturaSchema as never} value={cfg.captura as Record<string, unknown>} onChange={(v) => update((c) => ({ ...c, captura: v as SiteConfig['captura'] }))} />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
