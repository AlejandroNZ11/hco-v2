/**
 * Eventos de un módulo:
 *  - "Este dispositivo": lo guardado en Dexie con su estado de sincronización (pending / syncing /
 *    synced / error), miniatura local, reintento y detalle del error.
 *  - "Todas las cámaras": lo que ya está en Supabase (en vivo), con la foto de Drive y revisión.
 */
import { useState } from 'react';
import { FaCloudUploadAlt, FaExternalLinkAlt, FaRedo, FaTrash } from 'react-icons/fa';
import { supabase } from '../core/legacy';
import type { EventModuleId, VisionEventRecord } from '../core/types';
import { EVENT_LABELS } from '../modules';
import { deleteLocalEvent } from '../sync/eventStore';
import { syncService } from '../sync/syncService';
import { driveImageUrl, startOfToday, useLocalEvents, useObjectUrl, useRemoteEvents, type RemoteEvent } from './hooks';

const SYNC_LABEL: Record<string, string> = { pending: 'Pendiente', syncing: 'Subiendo', synced: 'Sincronizado', error: 'Error' };
const SEV_LABEL: Record<string, string> = { info: 'Info', low: 'Baja', medium: 'Media', high: 'Alta', critical: 'Crítica' };

const hora = (iso: string) => new Date(iso).toLocaleString('es-PE', { hour: '2-digit', minute: '2-digit', second: '2-digit', day: '2-digit', month: '2-digit' });

function Meta({ m }: { m: Record<string, unknown> }) {
  const items = Object.entries(m).filter(([k, v]) => v !== null && v !== undefined && !['frame', 'box', 'persona_box', 'montacargas_box', 'pies', 'texto_ocr'].includes(k));
  if (!items.length) return null;
  return (
    <div className="vcv-meta">
      {items.slice(0, 10).map(([k, v]) => (
        <span key={k}>
          <b>{k.replace(/_/g, ' ')}:</b> {typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v)}
        </span>
      ))}
    </div>
  );
}

function LocalItem({ e }: { e: VisionEventRecord }) {
  const local = useObjectUrl(e.image);
  // Foto en este equipo (Blob) o, si ya se liberó, la miniatura de Drive (como Anomalías)
  const drive = driveImageUrl(e.drive_file_id ?? e.drive_url, 400);
  const src = local ?? drive;
  const full = local ?? driveImageUrl(e.drive_file_id ?? e.drive_url, 1600);
  return (
    <li className={`vcv-event sev-${e.severity}`}>
      {src && full ? (
        <a href={full} target="_blank" rel="noreferrer">
          <img src={src} alt="" className="vcv-thumb" loading="lazy" referrerPolicy="no-referrer" />
        </a>
      ) : (
        <div className="vcv-thumb empty">sin foto</div>
      )}
      <div className="vcv-event-body">
        <div className="vcv-event-head">
          <strong>{EVENT_LABELS[e.event_type] ?? e.event_type}</strong>
          <span className={`vcv-chip sev-${e.severity}`}>{SEV_LABEL[e.severity]}</span>
          <span className={`vcv-chip sync-${e.sync_status}`}>{SYNC_LABEL[e.sync_status]}</span>
        </div>
        <div>{e.message}</div>
        <small>
          {hora(e.created_at)} · {e.camera_id}
          {e.location_label ? ` · ${e.location_label}` : ''} · conf. {Math.round(e.confidence * 100)}%
          {e.count_delta ? ` · Δ ${e.count_delta > 0 ? '+' : ''}${e.count_delta}` : ''}
        </small>
        <Meta m={e.metadata} />
        {e.last_error && e.sync_status !== 'synced' && (
          <small className="text-danger d-block">
            {e.last_error} (intento {e.retry_count})
          </small>
        )}
        <div className="vcv-event-actions">
          {e.drive_url && (
            <a href={e.drive_url} target="_blank" rel="noreferrer">
              <FaExternalLinkAlt /> Drive
            </a>
          )}
          {e.sync_status === 'error' && (
            <button type="button" className="btn btn-sm btn-link" onClick={() => syncService.retry(e.id)}>
              <FaRedo /> Reintentar
            </button>
          )}
          {e.sync_status === 'synced' && (
            <button
              type="button"
              className="btn btn-sm btn-link text-danger"
              onClick={() => {
                if (window.confirm('¿Quitar este evento de ESTE dispositivo? (ya está en Supabase)')) void deleteLocalEvent(e.id);
              }}
            >
              <FaTrash /> Quitar local
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

function RemoteItem({ e, onUpdate }: { e: RemoteEvent; onUpdate: (id: string, estado: string) => void }) {
  return (
    <li className={`vcv-event sev-${e.severity}`}>
      {e.image_url || e.drive_url ? (
        <a href={driveImageUrl(e.image_url ?? e.drive_url, 1600) ?? undefined} target="_blank" rel="noreferrer">
          <img src={driveImageUrl(e.image_url ?? e.drive_url, 400) ?? undefined} alt="" className="vcv-thumb" loading="lazy" referrerPolicy="no-referrer" />
        </a>
      ) : (
        <div className="vcv-thumb empty">{e.metadata?.image_pending ? 'foto en camino' : 'sin foto'}</div>
      )}
      <div className="vcv-event-body">
        <div className="vcv-event-head">
          <strong>{EVENT_LABELS[e.event_type] ?? e.event_type}</strong>
          <span className={`vcv-chip sev-${e.severity}`}>{SEV_LABEL[e.severity]}</span>
          <span className="vcv-chip">{e.estado.replace('_', ' ')}</span>
        </div>
        <div>{e.message}</div>
        <small>
          {hora(e.created_at)} · {e.camera_id}
          {e.location_label ? ` · ${e.location_label}` : ''}
          {e.count_delta ? ` · Δ ${e.count_delta > 0 ? '+' : ''}${e.count_delta}` : ''}
        </small>
        <Meta m={e.metadata ?? {}} />
        {e.estado === 'abierto' && e.severity !== 'info' && (
          <div className="vcv-event-actions">
            <button type="button" className="btn btn-sm btn-outline-success" onClick={() => onUpdate(e.id, 'cerrado')}>
              Atendido
            </button>
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => onUpdate(e.id, 'falso_positivo')}>
              Falso positivo
            </button>
          </div>
        )}
      </div>
    </li>
  );
}

export default function EventsPanel({ moduleId }: { moduleId: EventModuleId }) {
  const [tab, setTab] = useState<'local' | 'remote'>('local');
  const [since] = useState(startOfToday);
  const local = useLocalEvents(moduleId, 150);
  const remote = useRemoteEvents(moduleId, since, 300);
  const [msg, setMsg] = useState<string | null>(null);

  const review = async (id: string, estado: string) => {
    const { data: s } = await supabase.auth.getSession();
    const { error } = await supabase
      .from('vision_eventos')
      .update({ estado, revisado_por: s?.session?.user?.id ?? null, revisado_en: new Date().toISOString() })
      .eq('id', id);
    if (error) setMsg(`No se pudo actualizar: ${error.message}`);
    else remote.setRows((rows) => rows.map((r) => (r.id === id ? { ...r, estado } : r)));
  };

  const pendientes = local.filter((e) => e.sync_status !== 'synced').length;

  return (
    <div className="vcv-events">
      <div className="vcv-tabs">
        <button type="button" className={tab === 'local' ? 'active' : ''} onClick={() => setTab('local')}>
          Este dispositivo {pendientes ? <span className="vcv-badge">{pendientes}</span> : null}
        </button>
        <button type="button" className={tab === 'remote' ? 'active' : ''} onClick={() => setTab('remote')}>
          Todas las cámaras (hoy)
        </button>
        {tab === 'local' && (
          <button type="button" className="btn btn-sm btn-outline-primary ms-auto" onClick={() => syncService.retry()}>
            <FaCloudUploadAlt /> Sincronizar ahora
          </button>
        )}
        {tab === 'remote' && (
          <button type="button" className="btn btn-sm btn-outline-primary ms-auto" onClick={remote.reload}>
            <FaRedo /> Recargar
          </button>
        )}
      </div>
      {msg && <div className="alert alert-warning py-1">{msg}</div>}
      {tab === 'local' ? (
        local.length ? (
          <ul className="vcv-event-list">
            {local.map((e) => (
              <LocalItem key={e.id} e={e} />
            ))}
          </ul>
        ) : (
          <p className="vcv-empty">Aún no hay eventos en este dispositivo.</p>
        )
      ) : remote.error ? (
        <div className="alert alert-danger py-1">{remote.error}</div>
      ) : remote.loading ? (
        <p className="vcv-empty">Cargando…</p>
      ) : remote.rows.length ? (
        <ul className="vcv-event-list">
          {remote.rows.map((e) => (
            <RemoteItem key={e.id} e={e} onUpdate={review} />
          ))}
        </ul>
      ) : (
        <p className="vcv-empty">Sin eventos hoy.</p>
      )}
    </div>
  );
}
