import React, { useEffect } from "react";
import { RouterProvider } from "react-router-dom";
import { router } from "./router"; // Importa el index.jsx por defecto de la carpeta router
import SesionExpiradaModal from "./components/SesionExpiradaModal";

function App() {
  // Visión IA: si quedaron evidencias sin subir (se cerró la app o no había señal), se sincronizan
  // en segundo plano aunque el usuario no vuelva a abrir Visión. Carga diferida: no pesa al inicio.
  useEffect(() => {
    const t = setTimeout(() => {
      import("./features/vision_cv/sync/syncService")
        .then((m) => m.startVisionSyncIfPending())
        .catch(() => {});
    }, 4000);
    return () => clearTimeout(t);
  }, []);

  return (
    <>
      <RouterProvider router={router} />
      <SesionExpiradaModal />
    </>
  );
}

export default App;
