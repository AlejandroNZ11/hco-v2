/** Indicador de sincronización: en línea/sin red, pendientes, errores y pausa por sesión. */
import { FaCheckCircle, FaCloudUploadAlt, FaExclamationTriangle, FaWifi } from 'react-icons/fa';
import { syncService } from '../sync/syncService';
import { useOnline, useSyncCounts, useSyncState } from './hooks';

export default function SyncBadge() {
  const online = useOnline();
  const counts = useSyncCounts();
  const s = useSyncState();
  const pend = counts.pending + counts.syncing;
  return (
    <div className="vcv-sync" title={s.lastError ?? ''}>
      <span className={online ? 'ok' : 'off'}>
        <FaWifi /> {online ? 'En línea' : 'Sin internet'}
      </span>
      {pend > 0 ? (
        <span className="pend">
          <FaCloudUploadAlt /> {pend} por subir{s.running ? '…' : ''}
        </span>
      ) : (
        <span className="ok">
          <FaCheckCircle /> Todo sincronizado
        </span>
      )}
      {counts.error > 0 && (
        <button type="button" className="err" onClick={() => syncService.retry()}>
          <FaExclamationTriangle /> {counts.error} con error · reintentar
        </button>
      )}
      {s.paused === 'auth' && <span className="err">Sesión vencida: vuelve a iniciar sesión para subir</span>}
      {s.lastError && pend > 0 && s.paused !== 'auth' && <span className="muted">{s.lastError.slice(0, 90)}</span>}
    </div>
  );
}
