import { Navigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";

/**
 * Solo deja abrir la pantalla al SUPERADMIN; a los demás los devuelve al menú.
 * Es una comodidad de la interfaz: cada guardado debe validar el rol en el servidor.
 */
export default function SoloSuperadmin({ children }) {
  const { authUser } = useAuth();
  const rol = String(authUser?.rol || "").trim().toUpperCase();
  return rol === "SUPERADMIN" ? children : <Navigate to="/menu" replace />;
}
