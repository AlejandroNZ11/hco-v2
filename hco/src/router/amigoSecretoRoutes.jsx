import { lazy } from "react";
import LazyRoute from "../components/LazyRoute";

// eslint-disable-next-line react-refresh/only-export-components -- archivo de rutas
const AmigoSecreto = lazy(() => import("../features/amigo_secreto/AmigoSecreto.jsx"));

// /amigo_secreto → sala en vivo del sorteo
export const amigoSecretoRoutes = [
  { path: "amigo_secreto", element: <LazyRoute><AmigoSecreto /></LazyRoute> },
];
