import { lazy } from "react";
import LazyRoute from "../components/LazyRoute";

const CiclicoLista = lazy(() => import("../features/conteo_ciclico/CiclicoLista.jsx"));
const CiclicoCarga = lazy(() => import("../features/conteo_ciclico/CiclicoCarga.jsx"));
const CiclicoConteo = lazy(() => import("../features/conteo_ciclico/CiclicoConteo.jsx"));
const CiclicoDetalle = lazy(() => import("../features/conteo_ciclico/CiclicoDetalle.jsx"));
const CiclicoMaestro = lazy(() => import("../features/conteo_ciclico/CiclicoMaestro.jsx"));
const CiclicoConciliacion = lazy(() => import("../features/conteo_ciclico/CiclicoConciliacion.jsx"));
const CiclicoDashboard = lazy(() => import("../features/conteo_ciclico/CiclicoDashboard.jsx"));

export const ciclicoRoutes = [
  { path: "ciclico", element: <LazyRoute><CiclicoLista /></LazyRoute> },
  { path: "ciclico/cargar", element: <LazyRoute><CiclicoCarga /></LazyRoute> },
  { path: "ciclico/conteo/:loadCode", element: <LazyRoute><CiclicoConteo /></LazyRoute> },
  { path: "ciclico/dashboard", element: <LazyRoute><CiclicoDashboard /></LazyRoute> },
  { path: "ciclico/conciliacion", element: <LazyRoute><CiclicoConciliacion /></LazyRoute> },
  { path: "ciclico/maestro", element: <LazyRoute><CiclicoMaestro /></LazyRoute> },
  { path: "ciclico/detalle/:loadCode", element: <LazyRoute><CiclicoDetalle /></LazyRoute> },
];
