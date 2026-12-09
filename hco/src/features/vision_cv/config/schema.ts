/**
 * Configuración de Visión por Computadora (sitio + cámaras + zonas + reglas por módulo).
 * Se valida con zod: lo que venga de Supabase o de una versión anterior se completa con los
 * valores por defecto y nunca rompe la pantalla.
 */
import { z } from 'zod';
import { MODULE_IDS, type ModuleId } from '../core/types';

const pt = z.tuple([z.number().min(-0.5).max(1.5), z.number().min(-0.5).max(1.5)]);
const box = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const moduleId = z.enum(MODULE_IDS);
const zoneKind = z.enum(['acceso', 'pasillo', 'extintor', 'operativa', 'carga', 'restringida', 'conteo']);

export const imageZoneSchema = z.object({
  id: z.string().min(1),
  nombre: z.string().default('Zona'),
  tipo: zoneKind.default('pasillo'),
  puntos: z.array(pt).min(3),
});

export const cameraSchema = z.object({
  id: z.string().min(1).max(60),
  nombre: z.string().default(''),
  location_label: z.string().default(''),
  zona_id: z.string().nullable().default(null),
  modulos: z.array(moduleId).default([]),
  activa: z.boolean().default(true),
  posicion: z.object({ x: z.number(), y: z.number(), z: z.number() }).default({ x: 5, y: 3, z: 5 }),
  rumbo_deg: z.number().default(0),
  inclinacion_deg: z.number().min(0).max(90).default(35),
  fov_deg: z.number().min(10).max(170).default(70),
  alcance_m: z.number().min(1).max(100).default(12),
  geometria: z
    .object({
      linea: z.tuple([pt, pt]).nullable().optional(),
      invertir: z.boolean().optional(),
      zonas: z.array(imageZoneSchema).optional(),
      calibracion: z
        .object({
          puntos: z.tuple([pt, pt, pt, pt]),
          ancho_m: z.number().positive(),
          largo_m: z.number().positive(),
        })
        .nullable()
        .optional(),
      roi: box.nullable().optional(),
    })
    .default({}),
});

export const planZoneSchema = z.object({
  id: z.string().min(1),
  nombre: z.string().default('Zona'),
  tipo: zoneKind.default('operativa'),
  /** polígono en metros sobre el plano del CD (x, z) */
  poligono: z.array(z.tuple([z.number(), z.number()])).min(3),
  aforo_max: z.number().int().nonnegative().nullable().default(null),
  color: z.string().default('#2563eb'),
});

export const capturaSchema = z.object({
  motor: z.enum(['local', 'remoto']).default('local'),
  fps_objetivo: z.number().min(0.5).max(15).default(5),
  fps_min: z.number().min(0.2).max(5).default(1),
  /** con el equipo enchufado se limita el FPS para que no se caliente */
  fps_cargando: z.number().min(0.5).max(15).default(3),
  reducir_al_cargar: z.boolean().default(true),
  lado_analisis: z.number().int().min(320).max(1920).default(1280),
  lado_evidencia: z.number().int().min(480).max(1920).default(1280),
  formato: z.enum(['image/webp', 'image/jpeg']).default('image/webp'),
  calidad: z.number().min(0.4).max(0.95).default(0.78),
  umbral_deteccion: z.number().min(0.1).max(0.9).default(0.35),
  conservar_dias: z.number().int().min(1).max(90).default(14),
});

export const moduleConfigSchemas = {
  epp: z.object({
    requeridos: z.array(z.enum(['casco', 'chaleco', 'gafas', 'guantes'])).default(['casco', 'chaleco']),
    confirm_ms: z.number().min(300).max(30000).default(2000),
    confirm_frames: z.number().int().min(1).max(60).default(3),
    cooldown_persona_s: z.number().min(5).max(3600).default(300),
    cooldown_camara_s: z.number().min(0).max(600).default(20),
    solo_en_zonas: z.boolean().default(false),
  }),
  conteo_objetos: z.object({
    clases: z.array(z.string()).default(['caja']),
    modo: z.enum(['linea', 'zona']).default('linea'),
    sentido: z.enum(['in', 'out', 'ambos']).default('in'),
    lote_s: z.number().min(5).max(3600).default(60),
    foto_por_lote: z.boolean().default(false),
    distancia_duplicado: z.number().min(0).max(0.3).default(0.04),
    ventana_duplicado_ms: z.number().min(0).max(5000).default(700),
  }),
  aforo: z.object({
    rebote_ms: z.number().min(200).max(10000).default(1200),
    foto: z.enum(['crop', 'frame', 'none']).default('crop'),
    aforo_max: z.number().int().nonnegative().default(0),
  }),
  ergonomia: z.object({
    flexion_max_deg: z.number().min(15).max(90).default(45),
    flexion_critica_deg: z.number().min(30).max(110).default(70),
    rodilla_recta_deg: z.number().min(110).max(180).default(150),
    confirm_levantamiento_ms: z.number().min(300).max(10000).default(1200),
    tendido_segundos: z.number().min(2).max(120).default(8),
    tendido_angulo_deg: z.number().min(10).max(60).default(35),
    cooldown_s: z.number().min(10).max(3600).default(120),
  }),
  montacargas: z.object({
    distancia_m: z.number().min(0.5).max(20).default(3),
    distancia_critica_m: z.number().min(0.2).max(10).default(1.5),
    clases_vehiculo: z.array(z.string()).default(['forklift', 'montacargas', 'truck']),
    confirm_ms: z.number().min(0).max(5000).default(400),
    cooldown_par_s: z.number().min(1).max(600).default(30),
    cooldown_camara_s: z.number().min(0).max(600).default(10),
    altura_persona_m: z.number().min(1.2).max(2.2).default(1.7),
  }),
  pasillos: z.object({
    permanencia_s: z.number().min(5).max(3600).default(60),
    usar_detector: z.boolean().default(true),
    usar_referencia: z.boolean().default(true),
    umbral_ocupacion: z.number().min(0.02).max(0.9).default(0.15),
    clases_obstaculo: z
      .array(z.string())
      .default(['pallet', 'transpaleta', 'caja', 'box', 'suitcase', 'chair', 'bench', 'bicycle', 'motorcycle']),
    movimiento_max: z.number().min(0.001).max(0.2).default(0.02),
    cooldown_s: z.number().min(30).max(86400).default(600),
  }),
  ocr: z.object({
    modo: z.enum(['auto', 'manual']).default('auto'),
    intervalo_ms: z.number().min(500).max(30000).default(2500),
    idioma: z.enum(['eng', 'spa', 'spa+eng']).default('eng'),
    mejorar_imagen: z.boolean().default(true),
    confirmar_lecturas: z.number().int().min(1).max(5).default(2),
    cooldown_lectura_s: z.number().min(0).max(3600).default(30),
    estabilidad_max: z.number().min(0.001).max(0.2).default(0.03),
  }),
  celular: z.object({
    umbral: z.number().min(0.1).max(0.9).default(0.35),
    confirm_ms: z.number().min(500).max(30000).default(3000),
    requiere_mano_o_cabeza: z.boolean().default(true),
    solo_zonas_operativas: z.boolean().default(false),
    cooldown_persona_s: z.number().min(10).max(3600).default(180),
    cooldown_camara_s: z.number().min(0).max(600).default(30),
  }),
  fatiga: z.object({
    umbral_ojo: z.number().min(0.2).max(0.95).default(0.55),
    ojos_cerrados_ms: z.number().min(400).max(10000).default(1500),
    perclos_ventana_s: z.number().min(10).max(600).default(60),
    perclos_umbral: z.number().min(0.05).max(0.9).default(0.3),
    bostezo_umbral: z.number().min(0.2).max(0.95).default(0.55),
    bostezo_ms: z.number().min(500).max(10000).default(2000),
    bostezos_alerta: z.number().int().min(1).max(20).default(3),
    bostezos_ventana_min: z.number().min(1).max(120).default(10),
    cabeceo_umbral: z.number().min(0.03).max(0.5).default(0.12),
    cabeceo_ms: z.number().min(300).max(10000).default(1500),
    giro_umbral: z.number().min(0.05).max(1).default(0.25),
    giro_ms: z.number().min(500).max(30000).default(3000),
    ausencia_s: z.number().min(0).max(600).default(0),
    cooldown_s: z.number().min(5).max(3600).default(60),
  }),
} satisfies Record<ModuleId, z.ZodTypeAny>;

export type ModuleConfigs = { [K in ModuleId]: z.infer<(typeof moduleConfigSchemas)[K]> };

export const siteConfigSchema = z.object({
  version: z.literal(1).default(1),
  sitio: z
    .object({
      nombre: z.string().default('Centro de Distribución'),
      ancho_m: z.number().min(5).max(1000).default(60),
      largo_m: z.number().min(5).max(1000).default(80),
      alto_m: z.number().min(2).max(60).default(10),
      usar_almacen_3d: z.boolean().default(true),
    })
    .default({ nombre: 'Centro de Distribución', ancho_m: 60, largo_m: 80, alto_m: 10, usar_almacen_3d: true }),
  captura: capturaSchema.default(capturaSchema.parse({})),
  zonas: z.array(planZoneSchema).default([]),
  camaras: z.array(cameraSchema).default([]),
  modulos: z
    .object(moduleConfigSchemas)
    .default(Object.fromEntries(MODULE_IDS.map((m) => [m, moduleConfigSchemas[m].parse({})])) as ModuleConfigs),
});

export type SiteConfig = z.infer<typeof siteConfigSchema>;
export type CaptureConfig = z.infer<typeof capturaSchema>;
export type PlanZone = z.infer<typeof planZoneSchema>;

const esObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Completa lo guardado con los valores por defecto, campo por campo (no se pierde nada válido). */
export function normalizeSiteConfig(raw: unknown): { config: SiteConfig; warnings: string[] } {
  const warnings: string[] = [];
  const base = siteConfigSchema.parse({});
  if (!esObjeto(raw)) return { config: base, warnings };
  const full = siteConfigSchema.safeParse(raw);
  if (full.success) return { config: full.data, warnings };

  // Rescate por partes: lo que no valida vuelve a su valor por defecto
  const config: SiteConfig = { ...base };
  const tryPart = <T>(name: string, schema: z.ZodType<T>, value: unknown, fallback: T): T => {
    const r = schema.safeParse(value);
    if (r.success) return r.data;
    warnings.push(`Configuración "${name}" inválida: se usan valores por defecto.`);
    return fallback;
  };
  config.sitio = tryPart('sitio', siteConfigSchema.shape.sitio, raw.sitio, base.sitio);
  config.captura = tryPart('captura', siteConfigSchema.shape.captura, raw.captura, base.captura);
  config.zonas = Array.isArray(raw.zonas)
    ? raw.zonas.flatMap((z0, i) => {
        const r = planZoneSchema.safeParse(z0);
        if (!r.success) warnings.push(`Zona #${i + 1} inválida: se omitió.`);
        return r.success ? [r.data] : [];
      })
    : [];
  config.camaras = Array.isArray(raw.camaras)
    ? raw.camaras.flatMap((c, i) => {
        const r = cameraSchema.safeParse(c);
        if (!r.success) warnings.push(`Cámara #${i + 1} inválida: se omitió.`);
        return r.success ? [r.data] : [];
      })
    : [];
  const mods = esObjeto(raw.modulos) ? raw.modulos : {};
  config.modulos = Object.fromEntries(
    MODULE_IDS.map((m) => [m, tryPart(`modulos.${m}`, moduleConfigSchemas[m], mods[m] ?? {}, base.modulos[m])]),
  ) as ModuleConfigs;
  return { config, warnings };
}

export const defaultSiteConfig = (): SiteConfig => siteConfigSchema.parse({});

export function newCamera(id: string, modulos: ModuleId[] = []): z.infer<typeof cameraSchema> {
  return cameraSchema.parse({ id, nombre: id, modulos });
}
