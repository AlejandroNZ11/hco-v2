/**
 * Editor de geometría sobre la imagen de la cámara (coordenadas normalizadas 0–1):
 *  - línea de conteo/acceso (2 puntos + invertir sentido);
 *  - zonas poligonales con nombre y tipo (pasillo, extintor, operativa…);
 *  - calibración de piso: 4 puntos de un rectángulo conocido + medidas en metros;
 *  - zona de lectura (ROI) rectangular para OCR.
 */
import { useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DEFAULT_LINE, lineAnnotation } from '../modules/shared';
import AnnotationLayer from './AnnotationLayer';
import type { CameraGeometry, GeometryTool, ImageZone, NormBox, NormPoint, ZoneKind } from '../core/types';

const ZONE_KINDS: { v: ZoneKind; l: string }[] = [
  { v: 'pasillo', l: 'Pasillo / ruta' },
  { v: 'extintor', l: 'Extintor / emergencia' },
  { v: 'operativa', l: 'Zona operativa' },
  { v: 'restringida', l: 'Restringida' },
  { v: 'carga', l: 'Carga / descarga' },
  { v: 'acceso', l: 'Acceso' },
  { v: 'conteo', l: 'Conteo (faja)' },
];

const CAL_LABELS = ['1 sup-izq', '2 sup-der', '3 inf-der', '4 inf-izq'];

interface Props {
  tool: GeometryTool;
  geometry: CameraGeometry;
  onSave: (g: CameraGeometry) => void;
  onCancel: () => void;
  /** Dónde mostrar las instrucciones y botones (fuera del video para no taparlo). */
  panelHost?: HTMLElement | null;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export default function GeometryEditor({ tool, geometry, onSave, onCancel, panelHost }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  // Arranca con la línea guardada o la de por defecto; el primer toque empieza una nueva
  const [linea, setLinea] = useState<NormPoint[]>(() => [...(geometry.linea ?? DEFAULT_LINE)]);
  const [invertir, setInvertir] = useState(!!geometry.invertir);
  const [zonas, setZonas] = useState<ImageZone[]>(geometry.zonas ?? []);
  const [draft, setDraft] = useState<NormPoint[]>([]);
  const [draftName, setDraftName] = useState('');
  const [draftKind, setDraftKind] = useState<ZoneKind>('pasillo');
  const [cal, setCal] = useState<NormPoint[]>(geometry.calibracion?.puntos ? [...geometry.calibracion.puntos] : []);
  const [ancho, setAncho] = useState(geometry.calibracion?.ancho_m ?? 3);
  const [largo, setLargo] = useState(geometry.calibracion?.largo_m ?? 6);
  const [roi, setRoi] = useState<NormBox | null>(geometry.roi ?? null);
  const [roiStart, setRoiStart] = useState<NormPoint | null>(null);

  const point = (e: RPointerEvent<SVGSVGElement>): NormPoint => {
    const r = svgRef.current!.getBoundingClientRect();
    return [clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height)];
  };

  const onDown = (e: RPointerEvent<SVGSVGElement>) => {
    const p = point(e);
    if (tool === 'linea') setLinea((l) => (l.length >= 2 ? [p] : [...l, p]));
    else if (tool === 'zonas') setDraft((d) => [...d, p]);
    else if (tool === 'calibracion') setCal((c) => (c.length >= 4 ? [p] : [...c, p]));
    else if (tool === 'roi') {
      if (!roiStart) {
        setRoiStart(p);
        setRoi(null);
      } else {
        setRoi([Math.min(roiStart[0], p[0]), Math.min(roiStart[1], p[1]), Math.max(roiStart[0], p[0]), Math.max(roiStart[1], p[1])]);
        setRoiStart(null);
      }
    }
  };

  const closeZone = () => {
    if (draft.length < 3) return;
    setZonas((z) => [
      ...z,
      { id: `z${Date.now().toString(36)}`, nombre: draftName.trim() || `Zona ${z.length + 1}`, tipo: draftKind, puntos: draft },
    ]);
    setDraft([]);
    setDraftName('');
  };

  const valid = useMemo(() => {
    if (tool === 'linea') return linea.length === 2;
    if (tool === 'calibracion') return cal.length === 4 && ancho > 0 && largo > 0;
    if (tool === 'roi') return !!roi;
    return draft.length === 0;
  }, [tool, linea, cal, ancho, largo, roi, draft]);

  const save = () => {
    const g: CameraGeometry = { ...geometry };
    if (tool === 'linea') {
      g.linea = linea.length === 2 ? [linea[0], linea[1]] : null;
      g.invertir = invertir;
    } else if (tool === 'zonas') g.zonas = zonas;
    else if (tool === 'calibracion')
      g.calibracion = cal.length === 4 ? { puntos: [cal[0], cal[1], cal[2], cal[3]], ancho_m: ancho, largo_m: largo } : null;
    else if (tool === 'roi') g.roi = roi;
    onSave(g);
  };

  const lineaPreview = useMemo(
    () => (tool === 'linea' && linea.length === 2 ? lineAnnotation([linea[0], linea[1]], invertir) : []),
    [tool, linea, invertir],
  );

  const pts = (a: NormPoint[]) => a.map((p) => `${p[0]},${p[1]}`).join(' ');
  const sw = 0.004;

  return (
    <>
      {lineaPreview.length > 0 && <AnnotationLayer annotations={lineaPreview} className="vcv-overlay vcv-geo-preview" />}
      <svg ref={svgRef} className="vcv-geo-svg" viewBox="0 0 1 1" preserveAspectRatio="none" onPointerDown={onDown}>
        {tool === 'linea' && linea.length >= 1 && (
          <>
            {linea.map((p, i) => (
              <circle key={i} cx={p[0]} cy={p[1]} r={0.01} fill="#facc15" stroke="#0f172a" strokeWidth={0.003} />
            ))}
          </>
        )}
        {tool === 'zonas' && (
          <>
            {zonas.map((z) => (
              <polygon key={z.id} points={pts(z.puntos)} fill="rgba(37,99,235,.2)" stroke="#2563eb" strokeWidth={sw} />
            ))}
            {draft.length > 0 && <polyline points={pts(draft)} fill="rgba(245,158,11,.15)" stroke="#f59e0b" strokeWidth={sw} />}
            {draft.map((p, i) => (
              <circle key={i} cx={p[0]} cy={p[1]} r={0.01} fill="#f59e0b" />
            ))}
          </>
        )}
        {tool === 'calibracion' && (
          <>
            {cal.length === 4 && <polygon points={pts(cal)} fill="rgba(22,163,74,.18)" stroke="#16a34a" strokeWidth={sw} />}
            {cal.map((p, i) => (
              <g key={i}>
                <circle cx={p[0]} cy={p[1]} r={0.012} fill="#16a34a" />
                <text x={p[0] + 0.015} y={p[1] - 0.015} fontSize={0.035} fill="#fff" stroke="#000" strokeWidth={0.002}>
                  {i + 1}
                </text>
              </g>
            ))}
          </>
        )}
        {tool === 'roi' && (
          <>
            {roi && <rect x={roi[0]} y={roi[1]} width={roi[2] - roi[0]} height={roi[3] - roi[1]} fill="rgba(37,99,235,.15)" stroke="#2563eb" strokeWidth={sw} />}
            {roiStart && <circle cx={roiStart[0]} cy={roiStart[1]} r={0.012} fill="#2563eb" />}
          </>
        )}
      </svg>

      {portal(panelHost,
      <div className="vcv-geo-panel">
        {tool === 'linea' && (
          <>
            <p>Toca 2 puntos para trazar la línea. La flecha verde apunta hacia <b>ENTRA</b>; usa «Invertir sentido» si es al revés.</p>
            <label className="vcv-check">
              <input type="checkbox" checked={invertir} onChange={(e) => setInvertir(e.target.checked)} /> Invertir sentido
            </label>
          </>
        )}
        {tool === 'zonas' && (
          <>
            <p>Toca los vértices de la zona y pulsa «Cerrar zona».</p>
            <div className="vcv-row">
              <input className="form-control form-control-sm" placeholder="Nombre (Pasillo 3)" value={draftName} onChange={(e) => setDraftName(e.target.value)} />
              <select className="form-select form-select-sm" value={draftKind} onChange={(e) => setDraftKind(e.target.value as ZoneKind)}>
                {ZONE_KINDS.map((k) => (
                  <option key={k.v} value={k.v}>
                    {k.l}
                  </option>
                ))}
              </select>
            </div>
            <div className="vcv-row">
              <button type="button" className="btn btn-sm btn-warning" disabled={draft.length < 3} onClick={closeZone}>
                Cerrar zona ({draft.length})
              </button>
              <button type="button" className="btn btn-sm btn-outline-secondary" disabled={!draft.length} onClick={() => setDraft((d) => d.slice(0, -1))}>
                Deshacer punto
              </button>
            </div>
            {zonas.length > 0 && (
              <ul className="vcv-zone-list">
                {zonas.map((z) => (
                  <li key={z.id}>
                    <span>
                      {z.nombre} <small>({z.tipo})</small>
                    </span>
                    <button type="button" className="btn btn-sm btn-link text-danger" onClick={() => setZonas((zs) => zs.filter((x) => x.id !== z.id))}>
                      Quitar
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {tool === 'calibracion' && (
          <>
            <p>
              Marca en el PISO las 4 esquinas de un rectángulo de medidas conocidas, en orden: {CAL_LABELS.join(' → ')}.
              {cal.length < 4 && <b> Falta: {CAL_LABELS[cal.length]}</b>}
            </p>
            <div className="vcv-row">
              <label>
                Ancho (1→2) m
                <input type="number" step="0.1" min="0.1" className="form-control form-control-sm" value={ancho} onChange={(e) => setAncho(Number(e.target.value))} />
              </label>
              <label>
                Largo (2→3) m
                <input type="number" step="0.1" min="0.1" className="form-control form-control-sm" value={largo} onChange={(e) => setLargo(Number(e.target.value))} />
              </label>
            </div>
          </>
        )}
        {tool === 'roi' && <p>Toca dos esquinas opuestas de la zona donde se colocan las etiquetas.</p>}
        <div className="vcv-row">
          <button type="button" className="btn btn-sm btn-primary" disabled={!valid} onClick={save}>
            Guardar
          </button>
          <button type="button" className="btn btn-sm btn-outline-secondary" onClick={onCancel}>
            Cancelar
          </button>
          {tool !== 'zonas' && (
            <button
              type="button"
              className="btn btn-sm btn-link text-danger"
              onClick={() => {
                setLinea([]);
                setCal([]);
                setRoi(null);
                setRoiStart(null);
              }}
            >
              Limpiar
            </button>
          )}
        </div>
      </div>)}
    </>
  );
}

/** Si hay contenedor externo, el panel va ahí (debajo del video); si no, encima como antes. */
function portal(host: HTMLElement | null | undefined, node: ReactNode) {
  return host ? createPortal(node, host) : node;
}
