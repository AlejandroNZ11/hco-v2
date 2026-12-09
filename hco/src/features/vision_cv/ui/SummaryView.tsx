/** Resumen en vivo del módulo (lo que devuelve process().summary), en tarjetas legibles. */
import type { ModuleId } from '../core/types';

const LABELS: Record<string, string> = {
  personas: 'Personas',
  no_conformes: 'Sin EPP',
  conformes: 'Con EPP',
  total: 'Total contado',
  en_lote: 'En lote actual',
  por_minuto: 'Unid./min',
  en_cuadro: 'En cuadro',
  ingresos: 'Ingresos',
  salidas: 'Salidas',
  neto_camara: 'Neto cámara',
  tendidos: 'Tendidos',
  levantamientos_correctos: 'Levant. correctos',
  montacargas: 'Montacargas',
  distancia_minima_m: 'Dist. mínima (m)',
  minima_sesion_m: 'Mín. sesión (m)',
  calibrada: 'Piso calibrado',
  zonas: 'Zonas',
  referencia: 'Referencia',
  estado: 'Estado',
  lecturas: 'Lecturas',
  celulares: 'Celulares',
  manos: 'Manos',
  rostros: 'Rostros',
  rostro: 'Rostro',
  calibracion: 'Calibración',
  parpadeos: 'Parpadeos',
  perclos: 'PERCLOS',
  bostezos_ventana: 'Bostezos (ventana)',
  aviso: 'Aviso',
};

const HIDDEN = new Set(['requeridos', 'linea_base', 'movimiento', 'ojos', 'boca', 'giro', 'cabeceo']);

function fmt(v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? 'Sí' : 'No';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(2);
  if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(v).toLocaleString('es-PE') : v;
  return '';
}

export function SummaryView({ moduleId, summary }: { moduleId: ModuleId; summary: Record<string, unknown> }) {
  const entries = Object.entries(summary).filter(([k]) => !HIDDEN.has(k));
  const simple = entries.filter(([, v]) => v === null || typeof v !== 'object');
  const nested = entries.filter(([, v]) => v && typeof v === 'object');
  if (!entries.length) return null;
  return (
    <div className={`vcv-summary mod-${moduleId}`}>
      {simple.map(([k, v]) => (
        <div key={k} className="vcv-kpi">
          <small>{LABELS[k] ?? k.replace(/_/g, ' ')}</small>
          <strong>{k === 'perclos' || k === 'calibracion' ? `${Math.round(Number(v) * 100)} %` : fmt(v)}</strong>
        </div>
      ))}
      {nested.map(([k, v]) => (
        <div key={k} className="vcv-kpi wide">
          <small>{k === 'totales' ? 'Por clase' : k === 'ocupacion' ? 'Ocupación por zona' : k === 'ultima' ? 'Última lectura' : k}</small>
          <div className="vcv-kv">
            {Object.entries(v as Record<string, unknown>).map(([a, b]) => (
              <span key={a}>
                <b>{a.replace(/_/g, ' ')}:</b> {Array.isArray(b) ? b.map((x) => (typeof x === 'object' ? (x as { text?: string }).text : String(x))).join(', ') || '—' : fmt(b)}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
