import { createBrowserRouter, Navigate } from "react-router-dom";

import Login from "../features/auth/Login";
import MainLayout from "../layouts/MainLayout";
import PuertaModulos from "../components/PuertaModulos";
import Menu from "../features/dashboard/Menu";

import { almuerzosRoutes } from "./almuerzosRoutes";
import { usuariosRoutes } from "./usuariosRoutes";
import { mheRoutes } from "./mheRoutes";
import { cuadroQRoutes } from "./cuadroQRoutes"; 
import { prestamosRoutes } from './prestamosRoutes';
import { sugerenciasRoutes } from "./sugerenciasRoutes";
import { anomaliasRoutes } from "./anomaliasRoutes";
import { lupRoutes } from "./lupRoutes";
import { oficinaRoutes } from "./oficinaRoutes";
import { lotesRoutes } from "./lotesRoutes";
import { generar_rdrRoutes } from "./generar_rdrRoutes";
import { visionRoutes } from "./visionRoutes";
import { almacenRoutes } from "./almacenRoutes";
import { ciclicoRoutes } from "./ciclicoRoutes";
import { retailRoutes } from "./retailRoutes";
import { impresionPdfRoutes } from "./impresionPdfRoutes";
import { versionesItRoutes } from "./versionesItRoutes";
import { amigoSecretoRoutes } from "./amigoSecretoRoutes";
import { configuracionRoutes } from "./configuracionRoutes";
import { vasRoutes } from "./vasRoutes";

export const router = createBrowserRouter([
  {
    path: "/",
    element: <Login />,
  },
  {
    element: <MainLayout />,
    children: [
      { path: "menu", element: <Menu /> },
      {
        element: <PuertaModulos />,
        children: [
          ...almuerzosRoutes,
          ...usuariosRoutes,
          ...mheRoutes,
          ...cuadroQRoutes,
          ...prestamosRoutes,
          ...sugerenciasRoutes,
          ...anomaliasRoutes,
          ...lupRoutes,
          ...oficinaRoutes,
          ...lotesRoutes,
          ...generar_rdrRoutes,
          ...visionRoutes,
          ...almacenRoutes,
          ...ciclicoRoutes,
          ...retailRoutes,
          ...impresionPdfRoutes,
          ...versionesItRoutes,
          ...amigoSecretoRoutes,
          ...configuracionRoutes,
          ...vasRoutes,
        ],
      },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/menu" replace />,
  },
]);
