import { lazy } from "react";
import LazyRoute from "../components/LazyRoute";

const BuscadorPdfLocal = lazy(() => import("../features/impresion_pdf/BuscadorPdfLocal.jsx"));

// /impresion_pdf → botón que activa el buscador local en Python (hcoprint://)
export const impresionPdfRoutes = [
  { path: "impresion_pdf", element: <LazyRoute><BuscadorPdfLocal /></LazyRoute> },
];
