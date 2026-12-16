# Visión CV — Arquitectura

Sistema modular de visión por computadora en navegador, offline-first, preparado para delegar inferencia a un backend Python/FastAPI sin cambiar UI ni datos.

## Capas

```
CameraManager ──► FrameSampler ──► InferenceBackend ──► ModuleRuntime.process()
 (getUserMedia,     (fps adaptativo,   (Local | Remote |     (lógica de negocio,
  reconexión,        carga, batería,    Fallback)             anotaciones,
  wakeLock)          presión CPU)                             candidatos)
                                                                   │
                  ConfirmationGate (ms + frames + gracia) ◄────────┘
                           │
                  CooldownRegistry (camera_id + event_type [+ track_id])
                           │
                  recordEvent ──► Dexie `HCO_VisionCV.eventos` (sync_status=pending)
                                          │
                  syncService (Web Lock, backoff+jitter)
                     1. subir-drive (destino `vision_ia` → carpeta 1prGpFBapnidl163DAIH5RXNLKhvDCGAR)
                     2. upsert `vision_eventos` (UUID del cliente, idempotente)
                     3. tras 3 fallos de Drive: inserta sin foto y la adjunta luego con RPC
```

## Carpetas

| Carpeta | Contenido |
|---|---|
| `core/` | `types.ts` (contratos), `db.ts` (Dexie), `legacy.ts` (puente tipado al JS existente) |
| `config/` | Esquemas zod de sitio/cámaras/zonas/módulos, servicio de configuración con caché offline |
| `engine/` | Cámara, muestreo, confirmación/cooldown, dibujo, evidencia, heartbeat, pipeline |
| `inference/` | ONNX (worker YOLOX existente), MediaPipe, OpenCV.js, backends Local/Remote/Fallback |
| `geometry/` | Cajas, ángulos articulares, homografía, distancias |
| `modules/` | Los 9 módulos (`VisionModuleDef`) |
| `sync/` | Store de eventos y worker de sincronización |
| `ui/` | Centro de visión (`/vision/centro`), configuración 2D/3D (`/vision/config`) |

## Módulos

| id | Motor | Eventos |
|---|---|---|
| `epp` | ONNX + tracker | `epp_faltante` |
| `conteo_objetos` | ONNX + tracker + cruce de línea | `conteo_lote` (count_delta) |
| `aforo` | ONNX + cruce de línea (pies) | `ingreso` / `salida` (±1), `evacuacion_inicio` / `evacuacion_fin`, `ajuste_manual`, `reconciliacion` |
| `ergonomia` | MediaPipe Pose | `levantamiento_riesgo`, `persona_tendida` (crítico) |
| `montacargas` | ONNX + homografía | `proximidad_montacargas` (< 3 m) |
| `pasillos` | ONNX + OpenCV absdiff vs referencia | `obstruccion_pasillo`, `obstruccion_extintor`, `obstruccion_zona` (con permanencia) |
| `ocr` | ZXing + Tesseract + OpenCV (CLAHE) | `lectura_etiqueta` (GS1, lote, vencimiento). **Independiente de "toma de lotes"** |
| `celular` | ONNX + MediaPipe Hands/Face | `uso_celular` |
| `fatiga` | MediaPipe Face | `microsueno`, `somnolencia` (PERCLOS), `bostezo`, `fatiga_bostezos`, `cabeceo`, `mirada_desviada`, `operador_ausente` |

**Monitor de conductor** (`conductor/`, ruta `/vision/conductor`): pantalla aparte, no es un módulo del motor. FaceLandmarker con matriz de transformación + blendshapes → `MonitorConductor` (distracción: yaw/pitch + iris; sueño: ojos cerrados, cabeceo, PERCLOS, bostezos) → alarma Web Audio (`alarma.ts`). Umbrales en `localStorage` (`vision-conductor-config`); no registra eventos.

**Detectar personal** (`personal/`, ruta `/vision/personal`): pantalla aparte, no es un módulo del motor. face-api (modelos en `public/models/rostros`) → `motorRostro.ts` (detección en dos etapas, calidad, rostro enderezado, vector de 128) → `identificador.ts` (seguimiento, promedio y confirmación) contra `galeria.ts` (vectores de `empleados.foto_url` del personal activo, guardados solo en Dexie `rostros`). El límite de parecido se calcula con las fotos del propio personal. A quien no reconoce lo registra con foto como `personal_no_reconocido` (`module = 'personal'`, requiere `supabase/sql/vision_personal.sql`).

Para agregar un módulo: crear `modules/<id>.ts` que exporte un `VisionModuleDef`, su esquema en `config/schema.ts` y registrarlo en `modules/index.ts`.

## Contrato FastAPI (futuro)

Activado con `VITE_VISION_API_URL`. Autenticación: `Authorization: Bearer <JWT de Supabase>`.

- `GET /v1/capabilities` → `{ detector: bool, pose: bool, face: bool, hands: bool, labels: string[] }`
- `POST /v1/infer` (multipart): `image` (JPEG), `request` (JSON `InferenceRequest`) → `InferenceOutput` (mismas formas que `core/types.ts`).

`FallbackBackend` usa el remoto y cae al local si falla, así los módulos no cambian.

## Fases

1. **Hecho** — Contratos, Dexie, SQL, motor común, sync, 9 módulos, UI y configuración 2D/3D.
2. **Modelos** — Entrenar/exportar ONNX para `epp`, `montacargas` (no existe en COCO) y `obstaculos`; colocar URLs en `public/models/modelos.json`.
3. **Calibración en sitio** — Marcar líneas, zonas y 4 puntos de perspectiva por cámara en `/vision/config`; ajustar umbrales en "Reglas".
4. **Backend** — Implementar el contrato FastAPI y apuntar `VITE_VISION_API_URL`.

## Puesta en marcha

1. Ejecutar `supabase/sql/vision_cv.sql` en el SQL editor de Supabase.
2. Redesplegar la Edge Function: `npx supabase functions deploy subir-drive` (opcional: secreto `DRIVE_FOLDER_VISION_IA`).
3. Abrir `/vision/config`, crear cámaras y zonas, guardar.
4. En cada dispositivo, abrir `/vision/centro`, elegir la cámara local y el módulo.
