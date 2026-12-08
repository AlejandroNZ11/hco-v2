import { useEffect, useState } from "react";
import { FaBell, FaExclamationTriangle } from "react-icons/fa";
import {
  activarNotificaciones,
  estadoNotificaciones,
  explicarErrorPush,
  registrarPushAlmuerzo,
} from "../services/almuerzosService";

// Roles que piden almuerzo (mismos que cuenta el SQL: almuerzo_es_comensal)
const ROLES_COMENSALES = ["USUARIO", "ADMIN", "SUPERVISOR", "SUPERADMIN"];
const SESION_KEY = "almuerzo_aviso_notif_omitido";

const INSTRUCCIONES = {
  bloqueadas: {
    titulo: "Las notificaciones están bloqueadas",
    pasos: [
      "Toca el candado 🔒 (o los ⋮ ) junto a la dirección de la página.",
      "Entra a Permisos / Configuración del sitio → Notificaciones.",
      "Elige \"Permitir\" y vuelve a abrir HCO.",
    ],
  },
  "ios-instalar": {
    titulo: "En iPhone primero instala HCO",
    pasos: [
      "Abre HCO en Safari.",
      "Toca Compartir ( ⬆️ ) → \"Agregar a inicio\".",
      "Abre HCO desde ese ícono y activa las notificaciones.",
    ],
  },
  "no-compatible": {
    titulo: "Este navegador no admite notificaciones",
    pasos: ["Abre HCO en Chrome, Edge o Safari actualizado para recibir los recordatorios."],
  },
};

// Texto del aviso según el módulo donde se muestra
const TEXTO_MODULO = {
  almuerzos: {
    titulo: "Activa los recordatorios de almuerzo",
    detalle: "si aún no enviaste tu almuerzo (de 2:00 p.m. a 8:00 a.m.)",
  },
  anomalias: {
    titulo: "Activa los recordatorios de anomalías",
    detalle: "cada hora (8:00 a.m. a 6:00 p.m.) si tienes tarjetas de anomalías pendientes de cerrar",
  },
};

/**
 * Aviso obligatorio de notificaciones push. Se muestra al entrar a Almuerzos (solo a quien pide
 * almuerzo) o a Tarjetas de Anomalías (a todos). Con las notificaciones ya activas, en cualquier
 * pantalla solo registra/renueva el token en silencio: el mismo token sirve para ambos módulos.
 * Nunca bloquea la app: si el navegador no deja activarlas, puede seguir y se le vuelve a
 * mostrar en la próxima sesión.
 *   modulo: "almuerzos" | "anomalias" | null (null = no mostrar el aviso en esta pantalla)
 */
export default function AvisoNotificacionesAlmuerzo({ rol, modulo = null }) {
  const esComensal = ROLES_COMENSALES.includes(String(rol || "").trim().toUpperCase());
  const debeAvisar = modulo === "anomalias" || (modulo === "almuerzos" && esComensal);
  const texto = TEXTO_MODULO[modulo] || TEXTO_MODULO.almuerzos;
  const [estado, setEstado] = useState(() => estadoNotificaciones());
  const [omitido, setOmitido] = useState(() => sessionStorage.getItem(SESION_KEY) === "1");
  const [intentos, setIntentos] = useState(0);
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!rol || estado !== "activas") return;
    registrarPushAlmuerzo().catch((e) => console.warn("[push] token:", e));
  }, [rol, estado]);

  // Si lo desbloquea en la configuración del navegador y vuelve, el aviso se actualiza solo
  useEffect(() => {
    const alVolver = () => document.visibilityState === "visible" && setEstado(estadoNotificaciones());
    document.addEventListener("visibilitychange", alVolver);
    return () => document.removeEventListener("visibilitychange", alVolver);
  }, []);

  if (!debeAvisar || estado === "activas" || omitido) return null;

  const activar = async () => {
    setTrabajando(true);
    setError("");
    try {
      await activarNotificaciones();
    } catch (e) {
      console.warn(e);
      setError(explicarErrorPush(e));
    } finally {
      setIntentos((n) => n + 1);
      setEstado(estadoNotificaciones());
      setTrabajando(false);
    }
  };

  const omitir = () => {
    sessionStorage.setItem(SESION_KEY, "1");
    setOmitido(true);
  };

  const ayuda = INSTRUCCIONES[estado];

  return (
    <div
      style={{
        position: "fixed", inset: 0, zIndex: 30000, background: "rgba(0,0,0,.6)",
        display: "flex", alignItems: "center", justifyContent: "center", padding: 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        style={{
          width: "min(420px, 100%)", background: "#fff", borderRadius: 14, overflow: "hidden",
          boxShadow: "0 20px 50px rgba(0,0,0,.3)", textAlign: "center",
        }}
      >
        <div style={{ background: ayuda ? "#dc3545" : "#002060", color: "#fff", padding: "18px 16px" }}>
          {ayuda ? <FaExclamationTriangle size={34} /> : <FaBell size={34} />}
          <h5 style={{ margin: "10px 0 0", fontWeight: 800 }}>
            {ayuda ? ayuda.titulo : texto.titulo}
          </h5>
        </div>

        <div style={{ padding: "18px 20px", color: "#212529", fontSize: 15, lineHeight: 1.45 }}>
          {ayuda ? (
            <ol style={{ textAlign: "left", paddingLeft: 20, margin: 0 }}>
              {ayuda.pasos.map((p) => <li key={p} style={{ marginBottom: 6 }}>{p}</li>)}
            </ol>
          ) : (
            <p style={{ margin: 0 }}>
              Las notificaciones son <strong>obligatorias</strong>: te avisaremos en este celular o laptop{" "}
              {texto.detalle}. Al tocar el botón, elige <strong>"Permitir"</strong>.
            </p>
          )}
          {error && <div className="alert alert-danger mt-3 mb-0 py-2">{error}</div>}
        </div>

        <div style={{ padding: "0 20px 20px", display: "flex", flexDirection: "column", gap: 8 }}>
          {!ayuda && (
            <button type="button" className="btn btn-primary fw-bold py-2" disabled={trabajando} onClick={activar}>
              <FaBell className="me-2" />
              {trabajando ? "Activando..." : "Activar notificaciones"}
            </button>
          )}
          {(ayuda || intentos > 0) && (
            <button type="button" className="btn btn-link text-muted" onClick={omitir}>
              {ayuda ? "Entendido, continuar" : "Recordarme después"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
