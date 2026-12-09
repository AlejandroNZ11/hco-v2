/**
 * Plano 2D editable (vista superior, metros): racks del Almacén 3D de fondo, zonas del CD y
 * cámaras con su campo de visión. Arrastrar una cámara la mueve; en modo "zona" cada clic
 * agrega un vértice.
 */
import { useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { PlanZone, SiteConfig } from '../../config/schema';
import type { CameraLive } from '../hooks';
import type { PlanBase } from './almacenLayout';

const LIVE_COLOR: Record<string, string> = { online: '#16a34a', stale: '#f59e0b', offline: '#94a3b8', paused: '#64748b', error: '#dc2626' };

interface Props {
  site: SiteConfig;
  base: PlanBase;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onMoveCamera: (id: string, x: number, z: number) => void;
  drawing: boolean;
  draft: [number, number][];
  onDraftPoint: (p: [number, number]) => void;
  statuses: Map<string, CameraLive>;
}

export function fovPath(x: number, z: number, heading: number, fov: number, range: number) {
  const a0 = ((heading - fov / 2) * Math.PI) / 180;
  const a1 = ((heading + fov / 2) * Math.PI) / 180;
  // rumbo 0° = hacia +z (fondo del almacén), 90° = hacia +x
  const p0 = [x + Math.sin(a0) * range, z + Math.cos(a0) * range];
  const p1 = [x + Math.sin(a1) * range, z + Math.cos(a1) * range];
  return `M ${x} ${z} L ${p0[0]} ${p0[1]} A ${range} ${range} 0 0 0 ${p1[0]} ${p1[1]} Z`;
}

export default function Plano2D({ site, base, selected, onSelect, onMoveCamera, drawing, draft, onDraftPoint, statuses }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const b = base.source === 'almacen' ? base.bounds : { xMin: 0, xMax: site.sitio.ancho_m, zMin: 0, zMax: site.sitio.largo_m };
  const pad = 2;
  const vb = [b.xMin - pad, b.zMin - pad, b.xMax - b.xMin + pad * 2, b.zMax - b.zMin + pad * 2];
  const s = Math.max(vb[2], vb[3]) / 100; // escala de trazos/textos

  const toPlan = (e: RPointerEvent): [number, number] => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const m = svg.getScreenCTM();
    const p = m ? pt.matrixTransform(m.inverse()) : pt;
    return [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10];
  };

  const zonePoints = (z: PlanZone) => z.poligono.map((p) => p.join(',')).join(' ');

  return (
    <svg
      ref={svgRef}
      className="vcv-plan"
      viewBox={vb.join(' ')}
      onPointerDown={(e) => {
        if (drawing) onDraftPoint(toPlan(e));
        else if (e.target === svgRef.current) onSelect(null);
      }}
      onPointerMove={(e) => {
        if (drag) {
          const [x, z] = toPlan(e);
          onMoveCamera(drag, x, z);
        }
      }}
      onPointerUp={() => setDrag(null)}
      onPointerLeave={() => setDrag(null)}
    >
      <rect x={b.xMin} y={b.zMin} width={b.xMax - b.xMin} height={b.zMax - b.zMin} fill="#f8fafc" stroke="#cbd5e1" strokeWidth={s * 0.3} />
      {base.pasillos.map((p, i) => (
        <rect key={`p${i}`} x={p.x0} y={p.z0} width={p.x1 - p.x0} height={p.z1 - p.z0} fill="#e2e8f0" />
      ))}
      {base.racks.map((r, i) => (
        <g key={`r${i}`}>
          <rect x={r.x0} y={r.z0} width={r.x1 - r.x0} height={r.z1 - r.z0} fill="#94a3b8" opacity={0.55} />
          {r.label && (
            <text x={(r.x0 + r.x1) / 2} y={r.z0 - s * 0.6} fontSize={s * 1.6} textAnchor="middle" fill="#475569">
              {r.label}
            </text>
          )}
        </g>
      ))}
      {site.zonas.map((z) => (
        <g key={z.id}>
          <polygon points={zonePoints(z)} fill={z.color} fillOpacity={0.18} stroke={z.color} strokeWidth={s * 0.25} />
          <text x={z.poligono[0][0]} y={z.poligono[0][1] - s * 0.5} fontSize={s * 1.8} fill={z.color} fontWeight={600}>
            {z.nombre}
          </text>
        </g>
      ))}
      {draft.length > 0 && (
        <>
          <polyline points={draft.map((p) => p.join(',')).join(' ')} fill="rgba(245,158,11,.2)" stroke="#f59e0b" strokeWidth={s * 0.3} />
          {draft.map((p, i) => (
            <circle key={i} cx={p[0]} cy={p[1]} r={s * 0.6} fill="#f59e0b" />
          ))}
        </>
      )}
      {site.camaras.map((c) => {
        const live = statuses.get(c.id)?.live ?? 'offline';
        const color = LIVE_COLOR[live];
        const sel = c.id === selected;
        return (
          <g
            key={c.id}
            style={{ cursor: drawing ? 'crosshair' : 'grab' }}
            onPointerDown={(e) => {
              if (drawing) return;
              e.stopPropagation();
              onSelect(c.id);
              setDrag(c.id);
            }}
          >
            <path d={fovPath(c.posicion.x, c.posicion.z, c.rumbo_deg, c.fov_deg, c.alcance_m)} fill={color} fillOpacity={sel ? 0.28 : 0.14} stroke={color} strokeWidth={s * 0.15} />
            <circle cx={c.posicion.x} cy={c.posicion.z} r={s * (sel ? 1.3 : 1)} fill={color} stroke={sel ? '#0f172a' : '#fff'} strokeWidth={s * 0.3} />
            <text x={c.posicion.x + s * 1.5} y={c.posicion.z + s * 0.6} fontSize={s * 1.8} fill="#0f172a" fontWeight={sel ? 700 : 500}>
              {c.nombre || c.id}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
