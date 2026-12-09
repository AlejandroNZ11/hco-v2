/**
 * Base del plano: reutiliza la configuración y la distribución del módulo Almacén 3D (racks y
 * pasillos reales) para ubicar cámaras y zonas encima. Si no se puede leer, el plano es un
 * rectángulo de ancho × largo del sitio.
 */
import { useEffect, useState } from 'react';
import { distribucion as distribucionJs } from '../../../almacen_3d/almacenModelo';
import { cargarConfigAlmacen as cargarJs } from '../../../../services/almacenService';

export interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  label?: string;
}

export interface PlanBase {
  racks: Rect[];
  pasillos: Rect[];
  bounds: { xMin: number; xMax: number; zMin: number; zMax: number };
  source: 'almacen' | 'sitio';
}

interface Dist {
  racks: { rack: string | number; x0: number; x1: number; z0?: number; z1?: number }[];
  pasillos: { x0: number; x1: number; z0?: number; z1?: number }[];
  largo: number;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
}

const distribucion = distribucionJs as unknown as (cfg: unknown) => Dist;
const cargarConfigAlmacen = cargarJs as unknown as () => Promise<{ config: unknown }>;

export function siteRect(ancho: number, largo: number): PlanBase {
  return { racks: [], pasillos: [], bounds: { xMin: 0, xMax: ancho, zMin: 0, zMax: largo }, source: 'sitio' };
}

export function usePlanBase(useAlmacen: boolean, ancho: number, largo: number): PlanBase {
  const [base, setBase] = useState<PlanBase>(() => siteRect(ancho, largo));
  useEffect(() => {
    let alive = true;
    if (!useAlmacen) {
      setBase(siteRect(ancho, largo));
      return undefined;
    }
    cargarConfigAlmacen()
      .then(({ config }) => {
        if (!alive) return;
        const d = distribucion(config);
        const label = (r: string | number) => (typeof r === 'number' ? String(r).padStart(2, '0') : r);
        setBase({
          racks: d.racks.map((r) => ({ x0: r.x0, x1: r.x1, z0: r.z0 ?? 0, z1: r.z1 ?? d.largo, label: label(r.rack) })),
          pasillos: d.pasillos.map((p) => ({ x0: p.x0, x1: p.x1, z0: p.z0 ?? 0, z1: p.z1 ?? d.largo })),
          bounds: { xMin: d.xMin, xMax: d.xMax, zMin: d.zMin, zMax: d.zMax },
          source: 'almacen',
        });
      })
      .catch(() => alive && setBase(siteRect(ancho, largo)));
    return () => {
      alive = false;
    };
  }, [useAlmacen, ancho, largo]);
  return base;
}
