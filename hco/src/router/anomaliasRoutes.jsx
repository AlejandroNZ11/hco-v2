import { lazy } from "react";
import LazyRoute from "../components/LazyRoute";

const TrackingAnomalias = lazy(() => import("../features/tarjetas_anomalias/trackinganomalias.jsx"));
const RegistroAnomalia = lazy(() => import("../features/tarjetas_anomalias/registroanomalia.jsx"));
const ZonasAnomalias = lazy(() => import("../features/tarjetas_anomalias/zonasanomalias.jsx"));
const PizarraAnomalias = lazy(() => import("../features/tarjetas_anomalias/PizarraAnomalias.jsx"));

// /anomalias/registro            → nueva anomalía
// /anomalias/registro?id=...     → detalle + análisis + reprogramación
// /anomalias/registro?id=...&modo=cierre → abre directo en la sección de cierre
// /anomalias/pizarra             → pizarra TIPO × ÁREA × ESTADO (3M Lean)
// /anomalias/zonas               → responsables de zona (botón visible solo para BPE)
export const anomaliasRoutes = [
  { path: "anomalias/tracking", element: <LazyRoute><TrackingAnomalias /></LazyRoute> },
  { path: "anomalias/registro", element: <LazyRoute><RegistroAnomalia /></LazyRoute> },
  { path: "anomalias/pizarra", element: <LazyRoute><PizarraAnomalias /></LazyRoute> },
  { path: "anomalias/zonas", element: <LazyRoute><ZonasAnomalias /></LazyRoute> },  // solo BPE edita
];
