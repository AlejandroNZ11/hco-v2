/**
 * Panel de aforo y evacuación (módulo 3).
 * Saldo neto = Σ count_delta del día (ingresos +1, salidas −1, ajustes y reconciliaciones ±n).
 * Fuente: Supabase (todas las cámaras, en vivo) + eventos de este dispositivo aún no subidos
 * (así el panel es correcto también sin internet).
 * Evacuación: se marca inicio/fin como eventos; durante la evacuación el saldo esperado es 0 y
 * cualquier +N se muestra como personas pendientes dentro del CD.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { FaExclamationTriangle, FaRunning } from 'react-icons/fa';
import type { SiteConfig } from '../config/schema';
import { visionDb } from '../core/db';
import { recordManualEvent } from '../sync/eventStore';
import { startOfToday, useCameraStatuses, useRemoteEvents, type RemoteEvent } from './hooks';

interface Row {
  id: string;
  event_type: string;
  camera_id: string;
  zone_id: string | null;
  location_label: string | null;
  count_delta: number;
  created_at: string;
  metadata: Record<string, unknown>;
}

const LIVE_LABEL: Record<string, string> = { online: 'En línea', stale: 'Sin señal reciente', offline: 'Desconectada', paused: 'En pausa', error: 'Error' };

export default function AforoPanel({ site }: { site: SiteConfig }) {
  const [since] = useState(startOfToday);
  const remote = useRemoteEvents('aforo', since, 10000);
  const sinceMs = new Date(since).getTime();
  const localPending = useLiveQuery(
    () =>
      visionDb.eventos
        .where('[module+created_ms]')
        .between(['aforo', sinceMs], ['aforo', Number.MAX_SAFE_INTEGER])
        .filter((e) => !e.remote_inserted)
        .toArray(),
    [sinceMs],
    [],
  );
  const cams = useCameraStatuses();
  const [delta, setDelta] = useState(1);
  const [motivo, setMotivo] = useState('');
  const [camAdj, setCamAdj] = useState('manual');
  const [real, setReal] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const rows: Row[] = useMemo(() => {
    const map = new Map<string, Row>();
    (remote.rows as RemoteEvent[]).forEach((r) => map.set(r.id, r));
    localPending.forEach((r) => map.set(r.id, r));
    return [...map.values()].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  }, [remote.rows, localPending]);

  const calc = useMemo(() => {
    let saldo = 0;
    const porCam = new Map<string, { ingresos: number; salidas: number; ajustes: number; saldo: number; ultimo: string; ubic: string | null }>();
    const porZona = new Map<string, number>();
    let evac: { inicio: string; saldoInicio: number; salidas: number } | null = null;
    rows.forEach((r) => {
      saldo += r.count_delta || 0;
      if (r.event_type === 'evacuacion_inicio') evac = { inicio: r.created_at, saldoInicio: saldo, salidas: 0 };
      if (r.event_type === 'evacuacion_fin') evac = null;
      if (evac && r.event_type === 'salida') (evac as { salidas: number }).salidas += 1;
      if (r.count_delta) {
        const c = porCam.get(r.camera_id) ?? { ingresos: 0, salidas: 0, ajustes: 0, saldo: 0, ultimo: r.created_at, ubic: r.location_label };
        if (r.event_type === 'ingreso') c.ingresos += 1;
        else if (r.event_type === 'salida') c.salidas += 1;
        else c.ajustes += r.count_delta;
        c.saldo += r.count_delta;
        c.ultimo = r.created_at;
        porCam.set(r.camera_id, c);
        const z = r.zone_id ?? 'sin zona';
        porZona.set(z, (porZona.get(z) ?? 0) + r.count_delta);
      }
    });
    return { saldo, porCam, porZona, evac: evac as { inicio: string; saldoInicio: number; salidas: number } | null };
  }, [rows]);

  const aforoCams = site.camaras.filter((c) => c.modulos.includes('aforo'));
  const camIds = [...new Set([...aforoCams.map((c) => c.id), ...calc.porCam.keys()])].filter((id) => id !== 'manual');
  const zoneName = (id: string) => site.zonas.find((z) => z.id === id)?.nombre ?? id;
  const max = site.modulos.aforo.aforo_max;
  const lastEvent = rows[rows.length - 1];

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMsg(ok);
    } catch (e) {
      setMsg(`Error: ${(e as Error).message}`);
    }
  };

  const ajustar = () => {
    if (!motivo.trim()) return setMsg('Escribe el motivo del ajuste.');
    if (!delta) return;
    const cam = site.camaras.find((c) => c.id === camAdj);
    void run(
      () =>
        recordManualEvent({
          module: 'aforo',
          eventType: 'ajuste_manual',
          cameraId: camAdj,
          locationLabel: cam?.location_label ?? 'Supervisión',
          zoneId: cam?.zona_id ?? null,
          countDelta: delta,
          message: `Ajuste manual ${delta > 0 ? '+' : ''}${delta}: ${motivo.trim()}`,
          metadata: { motivo: motivo.trim(), saldo_antes: calc.saldo },
        }),
      'Ajuste registrado (se sincroniza solo).',
    );
    setMotivo('');
  };

  const reconciliar = () => {
    const n = Number(real);
    if (!Number.isInteger(n) || n < 0) return setMsg('Ingresa el conteo físico real (número entero).');
    const d = n - calc.saldo;
    void run(
      () =>
        recordManualEvent({
          module: 'aforo',
          eventType: 'reconciliacion',
          cameraId: 'manual',
          locationLabel: 'Supervisión',
          countDelta: d,
          message: `Reconciliación: sistema ${calc.saldo} → real ${n} (${d >= 0 ? '+' : ''}${d})`,
          metadata: { saldo_sistema: calc.saldo, saldo_real: n },
        }),
      'Reconciliación registrada.',
    );
    setReal('');
  };

  const evacuar = (inicio: boolean) => {
    if (!inicio && calc.saldo > 0 && !window.confirm(`Quedan ${calc.saldo} persona(s) sin registrar salida. ¿Finalizar igual?`)) return;
    void run(
      () =>
        recordManualEvent({
          module: 'aforo',
          eventType: inicio ? 'evacuacion_inicio' : 'evacuacion_fin',
          cameraId: 'manual',
          locationLabel: 'Supervisión',
          severity: inicio ? 'high' : calc.saldo > 0 ? 'critical' : 'info',
          message: inicio
            ? `Inicio de evacuación con ${calc.saldo} persona(s) dentro`
            : calc.saldo > 0
              ? `Fin de evacuación con ${calc.saldo} PERSONA(S) PENDIENTE(S) dentro del CD`
              : 'Fin de evacuación: saldo 0, todos fuera',
          metadata: { saldo: calc.saldo, salidas_en_evacuacion: calc.evac?.salidas ?? 0 },
        }),
      inicio ? 'Evacuación iniciada.' : 'Evacuación finalizada.',
    );
  };

  return (
    <div className="vcv-aforo">
      {calc.evac && (
        <div className={`vcv-evac ${calc.saldo > 0 ? 'danger' : 'ok'}`}>
          <FaRunning />
          <div>
            <strong>EVACUACIÓN EN CURSO</strong> desde {new Date(calc.evac.inicio).toLocaleTimeString('es-PE')}
            <div>
              {calc.saldo > 0 ? (
                <>
                  <FaExclamationTriangle /> <b>{calc.saldo}</b> persona(s) pendiente(s) dentro del CD
                </>
              ) : (
                'Saldo 0: todas las personas registradas fuera'
              )}{' '}
              · salidas desde el inicio: {calc.evac.salidas} de {calc.evac.saldoInicio}
            </div>
          </div>
        </div>
      )}
      <div className="vcv-aforo-top">
        <div className={`vcv-big ${max && calc.saldo > max ? 'over' : ''}`}>
          <small>Personas dentro (saldo neto)</small>
          <strong>{calc.saldo}</strong>
          {max ? <small>Aforo máx. {max}</small> : null}
        </div>
        <div className="vcv-aforo-actions">
          {!calc.evac ? (
            <button type="button" className="btn btn-danger" onClick={() => evacuar(true)}>
              <FaRunning /> Iniciar evacuación (sismo)
            </button>
          ) : (
            <button type="button" className="btn btn-outline-danger" onClick={() => evacuar(false)}>
              Finalizar evacuación
            </button>
          )}
          {lastEvent && (
            <small>
              Último movimiento: {lastEvent.event_type} · {lastEvent.camera_id} · {new Date(lastEvent.created_at).toLocaleTimeString('es-PE')}
            </small>
          )}
          {localPending.length > 0 && <small className="text-warning">{localPending.length} movimiento(s) de este equipo aún sin subir (incluidos en el saldo)</small>}
          {remote.error && <small className="text-danger">{remote.error}</small>}
        </div>
      </div>

      <h6>Cámaras / accesos</h6>
      <table className="table table-sm vcv-table">
        <thead>
          <tr>
            <th>Cámara</th>
            <th>Estado</th>
            <th>+ Ingresos</th>
            <th>− Salidas</th>
            <th>Ajustes</th>
            <th>Neto</th>
            <th>Último</th>
          </tr>
        </thead>
        <tbody>
          {camIds.map((id) => {
            const c = calc.porCam.get(id);
            const live = cams.get(id);
            const conf = site.camaras.find((x) => x.id === id);
            return (
              <tr key={id}>
                <td>
                  <b>{conf?.nombre || id}</b>
                  <br />
                  <small>{conf?.location_label || c?.ubic || ''}</small>
                </td>
                <td>
                  <span className={`vcv-live ${live?.live ?? 'offline'}`}>{LIVE_LABEL[live?.live ?? 'offline']}</span>
                  {live?.pendientes ? <small className="d-block">{live.pendientes} sin subir</small> : null}
                </td>
                <td>{c?.ingresos ?? 0}</td>
                <td>{c?.salidas ?? 0}</td>
                <td>{c?.ajustes ?? 0}</td>
                <td>
                  <b>{c?.saldo ?? 0}</b>
                </td>
                <td>{c ? new Date(c.ultimo).toLocaleTimeString('es-PE') : '—'}</td>
              </tr>
            );
          })}
          {!camIds.length && (
            <tr>
              <td colSpan={7}>No hay cámaras de conteo de personal configuradas ni movimientos hoy.</td>
            </tr>
          )}
        </tbody>
      </table>

      {calc.porZona.size > 1 && (
        <>
          <h6>Por zona</h6>
          <div className="vcv-summary">
            {[...calc.porZona.entries()].map(([z, v]) => (
              <div key={z} className="vcv-kpi">
                <small>{zoneName(z)}</small>
                <strong>{v}</strong>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="vcv-aforo-forms">
        <div className="vcv-card">
          <h6>Ajuste manual (supervisión)</h6>
          <div className="vcv-row">
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setDelta((d) => d - 1)}>
              −
            </button>
            <input type="number" className="form-control form-control-sm vcv-num" value={delta} onChange={(e) => setDelta(Math.trunc(Number(e.target.value)))} />
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setDelta((d) => d + 1)}>
              +
            </button>
            <select className="form-select form-select-sm" value={camAdj} onChange={(e) => setCamAdj(e.target.value)}>
              <option value="manual">Sin cámara</option>
              {aforoCams.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nombre || c.id}
                </option>
              ))}
            </select>
          </div>
          <input className="form-control form-control-sm" placeholder="Motivo (p. ej. ingresó por puerta sin cámara)" value={motivo} onChange={(e) => setMotivo(e.target.value)} />
          <button type="button" className="btn btn-sm btn-primary" onClick={ajustar}>
            Registrar ajuste
          </button>
        </div>
        <div className="vcv-card">
          <h6>Reconciliación con conteo físico</h6>
          <p className="small mb-1">El saldo pasa a ser el conteo real; la diferencia queda registrada.</p>
          <div className="vcv-row">
            <input type="number" min="0" className="form-control form-control-sm" placeholder={`Real (sistema: ${calc.saldo})`} value={real} onChange={(e) => setReal(e.target.value)} />
            <button type="button" className="btn btn-sm btn-primary" onClick={reconciliar}>
              Reconciliar
            </button>
          </div>
        </div>
      </div>
      {msg && <div className="alert alert-info py-1 mt-2">{msg}</div>}
    </div>
  );
}
