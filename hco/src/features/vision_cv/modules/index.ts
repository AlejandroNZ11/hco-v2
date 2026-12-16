/** Registro de los 9 módulos de Visión por Computadora (mismo contrato VisionModuleDef). */
import type { ModuleId, VisionModuleDef } from '../core/types';
import { aforoModule } from './aforo';
import { celularModule } from './celular';
import { conteoObjetosModule } from './conteoObjetos';
import { eppModule } from './epp';
import { ergonomiaModule } from './ergonomia';
import { fatigaModule } from './fatiga';
import { montacargasModule } from './montacargas';
import { ocrModule } from './ocr';
import { pasillosModule } from './pasillos';

export const MODULES: Record<ModuleId, VisionModuleDef<never>> = {
  epp: eppModule,
  conteo_objetos: conteoObjetosModule,
  aforo: aforoModule,
  ergonomia: ergonomiaModule,
  montacargas: montacargasModule,
  pasillos: pasillosModule,
  ocr: ocrModule,
  celular: celularModule,
  fatiga: fatigaModule,
} as unknown as Record<ModuleId, VisionModuleDef<never>>;

/** Comandos que cada módulo acepta desde la UI. */
export const MODULE_COMMANDS: Partial<Record<ModuleId, { name: string; label: string }[]>> = {
  conteo_objetos: [{ name: 'reiniciar', label: 'Reiniciar totales' }],
  pasillos: [
    { name: 'guardar_referencia', label: 'Guardar referencia (zona limpia)' },
    { name: 'borrar_referencia', label: 'Borrar referencia' },
  ],
  ocr: [{ name: 'leer_ahora', label: 'Leer ahora' }],
  fatiga: [{ name: 'recalibrar', label: 'Recalibrar postura' }],
};

export const EVENT_LABELS: Record<string, string> = {
  epp_faltante: 'EPP faltante',
  conteo_lote: 'Lote contado',
  ingreso: 'Ingreso',
  salida: 'Salida',
  ajuste_manual: 'Ajuste manual',
  reconciliacion: 'Reconciliación',
  evacuacion_inicio: 'Inicio de evacuación',
  evacuacion_fin: 'Fin de evacuación',
  levantamiento_riesgo: 'Levantamiento de riesgo',
  persona_tendida: 'Persona tendida',
  proximidad_montacargas: 'Proximidad montacargas',
  obstruccion_pasillo: 'Pasillo obstruido',
  obstruccion_extintor: 'Extintor obstruido',
  obstruccion_zona: 'Zona obstruida',
  lectura_etiqueta: 'Lectura de etiqueta',
  uso_celular: 'Uso de celular',
  microsueno: 'Microsueño',
  somnolencia: 'Somnolencia',
  bostezo: 'Bostezo',
  fatiga_bostezos: 'Fatiga (bostezos)',
  cabeceo: 'Cabeceo',
  mirada_desviada: 'Mirada desviada',
  operador_ausente: 'Operador ausente',
  personal_no_reconocido: 'Personal no reconocido',
};
