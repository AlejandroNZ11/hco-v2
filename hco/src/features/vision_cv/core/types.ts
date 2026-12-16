/**
 * Contratos tipados de Visión por Computadora (HCO).
 *
 * Todos los módulos comparten el mismo flujo:
 *   cámara → FrameSampler → InferenceHub (local o remoto) → módulo.process()
 *     → candidatos → ConfirmationGate (persistencia) + Cooldown → evidencia (canvas anotado)
 *     → Dexie (offline-first) → SyncService → Google Drive (subir-drive) → Supabase (vision_eventos)
 *
 * Coordenadas: todo en NORMALIZADO 0–1 respecto al frame analizado (x a la derecha, y hacia abajo).
 * El backend futuro (Python/FastAPI) debe devolver exactamente estas mismas estructuras.
 */

// ---------------------------------------------------------------------------------- Módulos
export const MODULE_IDS = [
  'epp',
  'conteo_objetos',
  'aforo',
  'ergonomia',
  'montacargas',
  'pasillos',
  'ocr',
  'celular',
  'fatiga',
] as const;
export type ModuleId = (typeof MODULE_IDS)[number];

/** Módulos que guardan eventos. `personal` (Detectar personal) tiene pantalla propia, fuera del motor. */
export type EventModuleId = ModuleId | 'personal';

export const isModuleId = (v: unknown): v is ModuleId =>
  typeof v === 'string' && (MODULE_IDS as readonly string[]).includes(v);

// --------------------------------------------------------------------------------- Geometría
export type NormPoint = [number, number];
/** [x1, y1, x2, y2] normalizado. */
export type NormBox = [number, number, number, number];
export type Polygon = NormPoint[];

// --------------------------------------------------------------------------------- Inferencia
export interface Detection {
  box: NormBox;
  score: number;
  /** índice de clase en el modelo */
  classId: number;
  /** nombre de la clase (resuelto con las etiquetas del modelo) */
  label: string;
  /** clave del modelo que la produjo (general, epp, montacargas...) */
  model: string;
}

export interface TrackedDetection extends Detection {
  trackId: number;
}

/** Landmark normalizado (MediaPipe). z relativo; visibility 0–1 si el modelo lo entrega. */
export interface Landmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface PoseResult {
  landmarks: Landmark[]; // 33 puntos BlazePose
  box: NormBox;
  score: number;
}

export interface FaceResult {
  landmarks: Landmark[]; // 478 puntos
  /** categoría → score (eyeBlinkLeft, jawOpen, ...) */
  blendshapes: Record<string, number>;
  box: NormBox;
}

export interface HandResult {
  landmarks: Landmark[]; // 21 puntos
  handedness: 'Left' | 'Right' | 'Unknown';
  score: number;
  box: NormBox;
}

/** Lo que entrega el motor de inferencia para un frame (mismo JSON para local y FastAPI). */
export interface InferenceOutput {
  detections: Record<string, Detection[]>;
  poses?: PoseResult[];
  faces?: FaceResult[];
  hands?: HandResult[];
  /** ms totales de inferencia */
  ms: number;
}

export interface InferenceRequest {
  /** claves de modelos de detección (modelos.json) */
  detectors?: string[];
  pose?: boolean;
  face?: boolean;
  hands?: boolean;
  /** umbral mínimo de score */
  minScore?: number;
}

export interface InferenceBackend {
  readonly kind: 'local' | 'remote';
  prepare(req: InferenceRequest): Promise<InferenceCapabilities>;
  infer(frame: HTMLCanvasElement, timestampMs: number, req: InferenceRequest): Promise<InferenceOutput>;
  dispose(): void;
}

export interface InferenceCapabilities {
  /** modelos de detección disponibles con sus etiquetas */
  detectors: Record<string, { labels: string[]; inputSize: number } | null>;
  pose: boolean;
  face: boolean;
  hands: boolean;
  warnings: string[];
  threads: number;
}

// ----------------------------------------------------------------------------- Anotaciones
export type Tone = 'ok' | 'warn' | 'alert' | 'info' | 'neutral' | 'count';

export type Annotation =
  | { kind: 'box'; box: NormBox; tone: Tone; label?: string; thick?: boolean }
  | { kind: 'line'; a: NormPoint; b: NormPoint; tone: Tone; label?: string; dashed?: boolean; arrow?: boolean }
  /** Línea de cruce (conteo/aforo): punteada amarilla + flecha y etiquetas de entrada/salida. */
  | { kind: 'crossing'; a: NormPoint; b: NormPoint; tone: Tone; invertir?: boolean; labels?: [string, string] }
  | { kind: 'polygon'; points: Polygon; tone: Tone; label?: string; fill?: boolean }
  | { kind: 'points'; points: NormPoint[]; tone: Tone; radius?: number }
  | { kind: 'skeleton'; points: (NormPoint | null)[]; edges: [number, number][]; tone: Tone }
  | { kind: 'text'; at: NormPoint; text: string; tone: Tone };

// --------------------------------------------------------------------------------- Eventos
export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';
export type EvidenceMode = 'frame' | 'crop' | 'none';

export interface ConfirmSpec {
  /** tiempo mínimo que la condición debe mantenerse */
  minMs: number;
  /** frames mínimos consecutivos (con tolerancia graceMs) */
  minFrames: number;
  /** huecos tolerados sin que se reinicie la cuenta (pestañeo del detector) */
  graceMs?: number;
}

export interface CooldownSpec {
  /** no repetir el mismo event_type del mismo sujeto antes de X ms */
  subjectMs?: number;
  /** no repetir el mismo event_type en la misma cámara antes de X ms */
  cameraMs?: number;
}

/**
 * Lo que un módulo propone en cada frame. El motor decide si se confirma (persistencia)
 * y si puede emitirse (cooldown); el módulo NO guarda nada.
 */
export interface EventCandidate {
  eventType: string;
  /** identifica al sujeto (track, par persona-montacargas, hash de lectura...) */
  subject: string;
  severity: Severity;
  confidence: number;
  message: string;
  metadata: Record<string, unknown>;
  trackId?: number | null;
  zoneId?: string | null;
  countDelta?: number;
  /** anotaciones extra para resaltar en la evidencia */
  highlight?: Annotation[];
  evidence?: EvidenceMode;
  cropBox?: NormBox;
  /** canvas propio para la evidencia (p. ej. el frame sobre el que corrió el OCR) */
  evidenceSource?: HTMLCanvasElement;
  /** sin confirm = evento instantáneo (cruce de línea, lectura manual) */
  confirm?: ConfirmSpec;
  cooldown?: CooldownSpec;
}

export interface ModuleFrameResult {
  annotations: Annotation[];
  candidates: EventCandidate[];
  /** datos para el panel en vivo del módulo */
  summary: Record<string, unknown>;
}

// ------------------------------------------------------------------------------- Módulos
export interface FrameContext {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  /** performance.now() del frame */
  now: number;
  /** Date.now() del frame */
  wallClock: number;
  inference: InferenceOutput;
  camera: CameraConfig;
}

export interface ModuleRuntime {
  /** qué inferencia necesita este frame (puede variar: p. ej. manos solo si hay celular) */
  request(now: number): InferenceRequest;
  process(frame: FrameContext): ModuleFrameResult | Promise<ModuleFrameResult>;
  /** eventos pendientes al detener (p. ej. el último lote del conteo) */
  flush?(camera: CameraConfig): EventCandidate[];
  /** comandos desde la UI (recalibrar, actualizar referencia, leer ahora...) */
  command?(name: string, payload?: unknown): void | Promise<void>;
  dispose(): void;
  readonly warnings: string[];
}

export interface ModuleContext<C> {
  config: C;
  camera: CameraConfig;
  capabilities: InferenceCapabilities;
}

export interface ModuleRequirements {
  detectors?: string[];
  pose?: boolean;
  face?: boolean;
  hands?: boolean;
  opencv?: boolean;
  ocr?: boolean;
}

/** Herramientas de geometría que la UI ofrece para configurar este módulo sobre la imagen. */
export type GeometryTool = 'linea' | 'zonas' | 'calibracion' | 'roi';

export interface VisionModuleDef<C = Record<string, unknown>> {
  id: ModuleId;
  title: string;
  short: string;
  description: string;
  /** requisitos base para precargar modelos */
  requirements: ModuleRequirements;
  geometry: GeometryTool[];
  create(ctx: ModuleContext<C>): Promise<ModuleRuntime> | ModuleRuntime;
}

// ----------------------------------------------------------------------- Configuración
export type ZoneKind = 'acceso' | 'pasillo' | 'extintor' | 'operativa' | 'carga' | 'restringida' | 'conteo';

export interface ImageZone {
  id: string;
  nombre: string;
  tipo: ZoneKind;
  puntos: Polygon;
}

export interface Calibration {
  /** 4 puntos del piso en la imagen, en orden: sup-izq, sup-der, inf-der, inf-izq */
  puntos: [NormPoint, NormPoint, NormPoint, NormPoint];
  ancho_m: number;
  largo_m: number;
}

export interface CameraGeometry {
  linea?: [NormPoint, NormPoint] | null;
  invertir?: boolean;
  zonas?: ImageZone[];
  calibracion?: Calibration | null;
  roi?: NormBox | null;
}

export interface CameraConfig {
  id: string;
  nombre: string;
  location_label: string;
  zona_id: string | null;
  modulos: ModuleId[];
  activa: boolean;
  /** posición en el CD (metros): x, z sobre el piso del plano; y = altura de montaje */
  posicion: { x: number; y: number; z: number };
  rumbo_deg: number;
  inclinacion_deg: number;
  fov_deg: number;
  alcance_m: number;
  geometria: CameraGeometry;
}

// ------------------------------------------------------------------------- Registro Dexie
export type SyncStatus = 'pending' | 'syncing' | 'synced' | 'error';

export interface VisionEventRecord {
  id: string; // uuid generado en el dispositivo → idempotente en Supabase
  module: EventModuleId;
  event_type: string;
  severity: Severity;
  camera_id: string;
  location_label: string | null;
  zone_id: string | null;
  track_id: number | null;
  confidence: number;
  count_delta: number;
  message: string;
  metadata: Record<string, unknown>;
  created_at: string; // ISO (momento de captura)
  created_ms: number; // epoch ms (índice)
  // evidencia
  image: Blob | null;
  image_mime: string | null;
  image_name: string | null;
  image_purged: boolean;
  drive_file_id: string | null;
  drive_url: string | null;
  // sincronización
  sync_status: SyncStatus;
  retry_count: number;
  next_attempt_at: number;
  last_error: string | null;
  error_permanent: boolean;
  /** la fila ya existe en Supabase (aunque falte adjuntar la foto) */
  remote_inserted: boolean;
  /** la foto ya quedó asociada a la fila remota */
  remote_image_linked: boolean;
  synced_at: string | null;
  // origen
  device_id: string;
  engine: 'local' | 'remote';
  schema_version: 1;
}

export interface CameraStatusRecord {
  camera_id: string;
  module: ModuleId | null;
  estado: 'online' | 'paused' | 'offline' | 'error';
  fps: number;
  ms_inferencia: number;
  pendientes: number;
  bateria: number | null;
  cargando: boolean | null;
  throttle: string | null;
  ultima_senal: string;
  device_id: string;
  mensaje: string | null;
}

export interface CooldownRecord {
  key: string;
  until: number; // epoch ms
}

export interface ReferenceImageRecord {
  camera_id: string;
  image: Blob;
  width: number;
  height: number;
  created_at: string;
}
