import { lazy } from "react";
import LazyRoute from "../components/LazyRoute";

// eslint-disable-next-line react-refresh/only-export-components -- archivo de rutas
const ConsultaVencimientos = lazy(() => import("../features/vas_vencimientos/ConsultaVencimientos.jsx"));

// /vas/vencimientos → consulta de fecha de vencimiento (Perú) + carga diaria del Excel
export const vasRoutes = [
  { path: "vas/vencimientos", element: <LazyRoute><ConsultaVencimientos /></LazyRoute> },
];
