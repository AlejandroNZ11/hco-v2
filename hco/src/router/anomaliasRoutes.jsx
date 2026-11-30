import { lazy } from "react";
import LazyRoute from "../components/LazyRoute";

const TrackingAnomalias = lazy(() => import("../features/tarjetas_anomalias/trackinganomalias.jsx"));
const RegistroAnomalia = lazy(() => import("../features/tarjetas_anomalias/registroanomalia.jsx"));

// /anomalias/registro            → nueva anomalía
// /anomalias/registro?id=...     → detalle + análisis + reprogramación
// /anomalias/registro?id=...&modo=cierre → abre directo en la sección de cierre
export const anomaliasRoutes = [
  { path: "anomalias/tracking", element: <LazyRoute><TrackingAnomalias /></LazyRoute> },
  { path: "anomalias/registro", element: <LazyRoute><RegistroAnomalia /></LazyRoute> },
];
