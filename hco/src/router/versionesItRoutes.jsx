import { lazy } from "react";
import LazyRoute from "../components/LazyRoute";

// eslint-disable-next-line react-refresh/only-export-components -- archivo de rutas
const TrackingVersionesIt = lazy(() => import("../features/versiones_it/tracking_versiones_it.jsx"));

// /versiones_it/tracking → lista maestra de IT (versiones, historial y aging de revisión)
export const versionesItRoutes = [
  { path: "versiones_it/tracking", element: <LazyRoute><TrackingVersionesIt /></LazyRoute> },
];
