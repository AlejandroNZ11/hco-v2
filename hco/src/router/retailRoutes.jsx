import { lazy } from "react";
import LazyRoute from "../components/LazyRoute";

const RetailClientes = lazy(() => import("../features/auditoria_retail/RetailClientes.jsx"));
const RetailAuditoria = lazy(() => import("../features/auditoria_retail/RetailAuditoria.jsx"));
const RetailConteo = lazy(() => import("../features/auditoria_retail/RetailConteo.jsx"));
const RetailMaestra = lazy(() => import("../features/auditoria_retail/RetailMaestra.jsx"));

export const retailRoutes = [
  { path: "retail", element: <LazyRoute><RetailClientes /></LazyRoute> },
  { path: "retail/maestra", element: <LazyRoute><RetailMaestra /></LazyRoute> },
  { path: "retail/:codigo", element: <LazyRoute><RetailAuditoria /></LazyRoute> },
  { path: "retail/:codigo/conteo", element: <LazyRoute><RetailConteo /></LazyRoute> },
];
