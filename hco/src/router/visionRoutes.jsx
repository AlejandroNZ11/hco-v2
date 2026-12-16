import { lazy } from "react";
import LazyRoute from "../components/LazyRoute";

// Visión Artificial (motor anterior): un componente con 3 módulos (?modulo=epp|conteo|aforo).
// Se mantiene para comparar y como respaldo; el menú ya apunta al Centro de Visión (vision_cv).
// eslint-disable-next-line react-refresh/only-export-components -- archivo de rutas, no se recarga en caliente
const VisionIA = lazy(() => import("../features/vision_ia/vision_ia.jsx"));
// Visión por Computadora v2: 9 módulos, offline-first (Dexie → Drive → Supabase)
// eslint-disable-next-line react-refresh/only-export-components -- archivo de rutas
const VisionCentro = lazy(() => import("../features/vision_cv/ui/VisionCentro.tsx"));
// Página rápida de pruebas: pestañas por módulo + «Iniciar cámara», sin registrar el equipo
// eslint-disable-next-line react-refresh/only-export-components -- archivo de rutas
const VisionArtificial = lazy(() => import("../features/vision_cv/ui/VisionArtificial.tsx"));
// eslint-disable-next-line react-refresh/only-export-components -- archivo de rutas
const ConfigVision = lazy(() => import("../features/vision_cv/ui/config/ConfigVision.tsx"));
// Monitor de conductor (camión/tráiler): sueño y distracción con alarma, a pantalla completa
// eslint-disable-next-line react-refresh/only-export-components -- archivo de rutas
const MonitorConductor = lazy(() => import("../features/vision_cv/conductor/MonitorConductor.tsx"));

// Detectar personal: reconocimiento facial contra empleados.foto_url, con foto de quien no se reconoce
// eslint-disable-next-line react-refresh/only-export-components -- archivo de rutas
const DetectarPersonal = lazy(() => import("../features/vision_cv/personal/DetectarPersonal.tsx"));

export const visionRoutes = [
  { path: "vision/ia", element: <LazyRoute><VisionIA /></LazyRoute> },
  { path: "vision/artificial", element: <LazyRoute><VisionArtificial /></LazyRoute> },
  { path: "vision/centro", element: <LazyRoute><VisionCentro /></LazyRoute> },
  { path: "vision/config", element: <LazyRoute><ConfigVision /></LazyRoute> },
  { path: "vision/conductor", element: <LazyRoute><MonitorConductor /></LazyRoute> },
  { path: "vision/personal", element: <LazyRoute><DetectarPersonal /></LazyRoute> },
];
