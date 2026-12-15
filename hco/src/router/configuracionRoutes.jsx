/* eslint-disable react-refresh/only-export-components -- archivo de rutas */
import { lazy } from "react";
import LazyRoute from "../components/LazyRoute";
import SoloSuperadmin from "../components/SoloSuperadmin";

const Configuracion = lazy(() => import("../features/configuracion/Configuracion.jsx"));
const EditarModulos = lazy(() => import("../features/configuracion/EditarModulos.jsx"));

// /configuracion → portada · /configuracion/modulos → activar módulos y horarios
export const configuracionRoutes = [
  { path: "configuracion", element: <SoloSuperadmin><LazyRoute><Configuracion /></LazyRoute></SoloSuperadmin> },
  { path: "configuracion/modulos", element: <SoloSuperadmin><LazyRoute><EditarModulos /></LazyRoute></SoloSuperadmin> },
];
