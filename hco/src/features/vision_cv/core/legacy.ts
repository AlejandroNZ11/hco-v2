/**
 * Puente tipado hacia piezas JS existentes del proyecto que el nuevo motor reutiliza:
 * cliente de Supabase, servicio de Drive (Edge Function subir-drive), tracker ByteTrack y
 * cruce de línea del motor anterior. Así hay una sola implementación de cada cosa.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase as supabaseJs } from '../../../config/supabaseClient';
import { subirImagenDrive as subirJs } from '../../../services/driveService';
import { Tracker as TrackerJs } from '../../vision_ia/motor/tracker';
import {
  CruceLinea as CruceLineaJs,
  puntoEnPoligono as puntoEnPoligonoJs,
} from '../../vision_ia/motor/geometria';
import { iou as iouJs } from '../../vision_ia/motor/yolox';
import type { NormBox, NormPoint } from './types';

export const supabase = supabaseJs as unknown as SupabaseClient;

export const subirImagenDrive = subirJs as (
  dataUrlBase64: string,
  nombreArchivo: string,
  opciones?: { destino?: string; anterior?: 'renombrar' | 'borrar'; publico?: boolean },
) => Promise<string>;

export interface TrackInput {
  box: NormBox;
  score: number;
  clase: number;
}

export interface Tracker {
  actualizar<T extends TrackInput>(dets: T[], ahora: number): (T & { track_id: number })[];
  idsVivos(): Set<number>;
}

export const createTracker = (opts: {
  maxPerdidoMs?: number;
  iouMin?: number;
  scoreAlto?: number;
  minHits?: number;
}): Tracker => new (TrackerJs as unknown as new (o: typeof opts) => Tracker)(opts);

export interface LineCrossing {
  evaluar(trackId: number, punto: NormPoint, ahora: number): 'in' | 'out' | null;
  olvidar(vivos: Set<number>): void;
}

export const createLineCrossing = (
  linea: [NormPoint, NormPoint],
  opts: { invertir?: boolean; margen?: number; rebote?: number } = {},
): LineCrossing =>
  new (CruceLineaJs as unknown as new (l: [NormPoint, NormPoint], o: typeof opts) => LineCrossing)(linea, opts);

export const pointInPolygon = puntoEnPoligonoJs as (p: NormPoint, poly: NormPoint[]) => boolean;
export const iou = iouJs as (a: NormBox, b: NormBox) => number;
