import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FaBell,
  FaCheck,
  FaCheckCircle,
  FaExclamationTriangle,
  FaFire,
  FaSpinner,
  FaUtensils,
} from "react-icons/fa";
import "./Pedidos.css";
import { useSupabaseRealtime } from "../../hooks/useSupabaseRealtime";
import {
  PLATOS,
  activarNotificaciones,
  estadoNotificaciones,
  etiquetaPlato,
  fechaCorta,
  guardarPedido,
  obtenerEstadoUsuario,
  registrarPushAlmuerzo,
} from "../../services/almuerzosService";

const CACHE_PREFIX = "almuerzo_cache_v2:";

const DIAS = [
  { label: "Lun", value: "Lunes" },
  { label: "Mar", value: "Martes" },
  { label: "Mie", value: "Miercoles" },
  { label: "Jue", value: "Jueves" },
  { label: "Vie", value: "Viernes" },
];

const TEXTO_NOTIF = {
  activas: "Recordatorios activados",
  pendiente: "Activar recordatorios",
  bloqueadas: "Notificaciones bloqueadas",
  "ios-instalar": "Instala HCO para recibir avisos",
  "no-compatible": "No compatible",
};

function getAuthUser() {
  const raw = localStorage.getItem("authUser") || sessionStorage.getItem("authUser");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function claveCache(user) {
  return CACHE_PREFIX + String(user?.id || user?.dni || "anon");
}

function leerCache(user) {
  try {
    return JSON.parse(localStorage.getItem(claveCache(user)) || "null");
  } catch {
    return null;
  }
}

function PedidosContenido() {
  const [usuario] = useState(() => getAuthUser());
  const cacheInicial = useMemo(() => leerCache(getAuthUser()), []);

  const [info, setInfo] = useState(cacheInicial);
  const [diaVisible, setDiaVisible] = useState(cacheInicial?.diaActivo || "Lunes");
  const [platoSeleccionado, setPlatoSeleccionado] = useState(cacheInicial?.pedido?.plato || "");
  const [loading, setLoading] = useState(!cacheInicial);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [submitting, setSubmitting] = useState(false);
  const [overlay, setOverlay] = useState(null);
  const [notif, setNotif] = useState(() => estadoNotificaciones());
  const diaInicialFijado = useRef(Boolean(cacheInicial?.diaActivo));

  const menuGlobal = info?.menu || null;
  const diaActivo = info?.diaActivo || "";
  const fechaActiva = info?.fechaActiva || "";
  const pedido = info?.pedido || null;
  const sistemaActivo = info?.estado === "Activo";
  const menuDia = menuGlobal?.[diaVisible] || {};
  const esDiaActivo = Boolean(diaActivo) && diaVisible === diaActivo;
  const hayPedidoEsteDia = Boolean(pedido && pedido.dia === diaVisible);
  const diaTexto = diaActivo ? `${diaActivo} ${fechaCorta(fechaActiva)}` : "";

  const disableSelect = offline || !sistemaActivo || !esDiaActivo || pedido?.esAdicional;
  const puedeConfirmar = Boolean(
    !offline &&
      sistemaActivo &&
      esDiaActivo &&
      platoSeleccionado &&
      !pedido?.esAdicional &&
      (!pedido || platoSeleccionado !== pedido.plato)
  );

  const mostrarOverlay = useCallback((tipo, mensaje) => {
    setOverlay({ tipo, mensaje });
    setTimeout(() => setOverlay(null), tipo === "success" ? 1800 : 2600);
  }, []);

  const refrescarTodo = useCallback(async () => {
    if (!usuario) return;
    if (!navigator.onLine) {
      setOffline(true);
      setLoading(false);
      return;
    }
    try {
      const data = await obtenerEstadoUsuario();
      setInfo(data);
      setOffline(false);
      if (!diaInicialFijado.current && data.diaActivo) {
        setDiaVisible(data.diaActivo);
        diaInicialFijado.current = true;
      }
      try {
        localStorage.setItem(claveCache(usuario), JSON.stringify(data));
      } catch { /* almacenamiento lleno */ }
    } catch (error) {
      console.error("Error al refrescar almuerzo:", error);
    } finally {
      setLoading(false);
    }
  }, [usuario]);

  // Cambios del admin (estado, día, menú) o del propio pedido llegan en tiempo real
  useSupabaseRealtime(["almuerzo_config", "almuerzo_menu", "almuerzo_pedidos"], () => refrescarTodo(), {
    enabled: Boolean(usuario),
    onReconectar: () => refrescarTodo(),
  });

  useEffect(() => {
    if (!usuario) {
      window.location.href = "/";
      return undefined;
    }

    refrescarTodo();
    if (estadoNotificaciones() === "activas") {
      registrarPushAlmuerzo().catch((e) => console.warn("[almuerzo] token push:", e));
    }

    const alVolver = () => {
      if (document.visibilityState === "visible") {
        setNotif(estadoNotificaciones());
        refrescarTodo();
      }
    };
    const enLinea = () => {
      setOffline(false);
      refrescarTodo();
    };
    const sinLinea = () => setOffline(true);

    document.addEventListener("visibilitychange", alVolver);
    window.addEventListener("online", enLinea);
    window.addEventListener("offline", sinLinea);
    return () => {
      document.removeEventListener("visibilitychange", alVolver);
      window.removeEventListener("online", enLinea);
      window.removeEventListener("offline", sinLinea);
    };
  }, [usuario, refrescarTodo]);

  // El select refleja el pedido guardado al cambiar de día
  useEffect(() => {
    setPlatoSeleccionado(hayPedidoEsteDia ? pedido.plato : "");
  }, [hayPedidoEsteDia, pedido?.plato, diaVisible]);

  async function solicitarNotificaciones() {
    const estado = estadoNotificaciones();
    if (estado === "ios-instalar") {
      mostrarOverlay("warning", "En iPhone: abre HCO en Safari → Compartir → \"Agregar a inicio\", y entra desde ese ícono.");
      return;
    }
    if (estado === "no-compatible") {
      mostrarOverlay("warning", "Este navegador no soporta notificaciones. Usa Chrome, Edge o Safari actualizado.");
      return;
    }
    if (estado === "bloqueadas") {
      mostrarOverlay("warning", "Bloqueaste las notificaciones. Toca el candado junto a la dirección → Notificaciones → Permitir.");
      return;
    }
    try {
      const r = await activarNotificaciones();
      setNotif(estadoNotificaciones());
      if (r.ok) mostrarOverlay("success", "Recordatorios activados en este dispositivo.");
      else if (estado === "activas") mostrarOverlay("success", "Recordatorios ya activos.");
      else mostrarOverlay("warning", "No se activaron las notificaciones.");
    } catch (error) {
      console.warn(error);
      setNotif(estadoNotificaciones());
      mostrarOverlay("warning", "No se pudo registrar este dispositivo. Intenta de nuevo.");
    }
  }

  async function confirmarPedido() {
    if (!puedeConfirmar) return;
    setSubmitting(true);
    try {
      const result = await guardarPedido(platoSeleccionado);
      setInfo((prev) => {
        const next = { ...prev, pedido: result.pedido };
        try {
          localStorage.setItem(claveCache(usuario), JSON.stringify(next));
        } catch { /* almacenamiento lleno */ }
        return next;
      });
      mostrarOverlay("success", result.mode === "updated" ? "Almuerzo actualizado correctamente." : "Almuerzo registrado correctamente.");
    } catch (error) {
      mostrarOverlay("warning", error.message || "Error al registrar.");
      refrescarTodo();
    } finally {
      setSubmitting(false);
    }
  }

  function renderPlato(label, texto, calorias, ultimo = false) {
    const cargando = loading && !texto;
    return (
      <div className={`row g-0 py-2 align-items-center px-2 ${ultimo ? "" : "border-bottom border-dark"}`}>
        <div className="col-12 col-md-2 text-start">{label} :</div>
        <div className={`col-12 col-md-8 text-center fst-italic text-uppercase ${cargando ? "loading-dots" : ""}`}>
          {cargando ? "CARGANDO" : texto || "-"}
        </div>
        <div className="col-12 col-md-2 text-md-end text-center">
          (<FaFire className="text-danger" /> {calorias ?? "0"}.00 Cal)
        </div>
      </div>
    );
  }

  function renderMensajesEstado() {
    const mensajes = [];
    const btnNotifMobile = (
      <button key="btn-notif-mob" type="button" className="btn-notificaciones mobile-only-notif" onClick={solicitarNotificaciones}>
        <FaBell /> <span>{TEXTO_NOTIF[notif]}</span>
      </button>
    );
    const registrado = hayPedidoEsteDia && (
      <div key="ok" className="pedido-status pedido-status-success">
        Tu almuerzo registrado para {diaVisible}: {etiquetaPlato(pedido.plato)}.
      </div>
    );

    if (offline) {
      mensajes.push(
        <div key="off" className="pedido-status pedido-status-secondary">
          {pedido
            ? `Sin conexión. Último almuerzo registrado para ${pedido.dia}: ${etiquetaPlato(pedido.plato)}.`
            : "Sin conexión. No se puede enviar pedido."}
        </div>,
        btnNotifMobile
      );
      return <div className="mensajes-container">{mensajes}</div>;
    }

    if (!diaActivo) {
      mensajes.push(
        btnNotifMobile,
        <div key="sinmenu" className="pedido-status pedido-status-warning">
          El menú de la próxima semana aún no se publica. Te avisaremos cuando se abran los pedidos.
        </div>
      );
    } else if (!sistemaActivo) {
      if (registrado) mensajes.push(registrado);
      mensajes.push(
        btnNotifMobile,
        <div key="warn" className="pedido-status pedido-status-warning">
          Pedidos cerrados. Se abren a las 2:00 p.m. y se cierran a las 8:00 a.m.
        </div>
      );
    } else if (!esDiaActivo) {
      if (registrado) mensajes.push(registrado);
      mensajes.push(
        btnNotifMobile,
        <div key="warn" className="pedido-status pedido-status-warning">
          Estás viendo el menú del {diaVisible}. Solo se reciben pedidos para el {diaTexto}.
        </div>
      );
    } else {
      if (pedido) {
        mensajes.push(
          <div key="ok" className="pedido-status pedido-status-success">
            {pedido.esAdicional
              ? `Tu almuerzo del ${diaTexto} fue registrado como ADICIONAL por el administrador.`
              : `Ya enviaste tu almuerzo para el ${diaTexto}: ${etiquetaPlato(pedido.plato)}. Puedes cambiarlo hasta las 8:00 a.m.`}
          </div>
        );
      } else {
        mensajes.push(
          <div key="info" className="pedido-status pedido-status-info">
            Selecciona tu almuerzo para el {diaTexto} y confirma (hasta las 8:00 a.m.).
          </div>
        );
      }
      mensajes.push(btnNotifMobile);
    }

    return <div className="mensajes-container">{mensajes}</div>;
  }

  if (!usuario) return null;

  return (
    <div className="pedidos-page">
      <main className="pedidos-container">
        <div className={`card shadow-sm border-dark ${!sistemaActivo || !esDiaActivo ? "menu-inactivo" : ""}`}>
          <div className="card-header text-center fw-bold fs-5 menu-title">
            <FaUtensils className="me-2" /> Menú del Día
          </div>

          <div className="row g-0 text-center border-bottom border-dark days-header">
            {DIAS.map((dia, index) => (
              <div
                key={dia.value}
                className={`col py-2 tab-dia ${index < DIAS.length - 1 ? "border-end border-dark" : ""} ${
                  diaVisible === dia.value ? "day-active text-white" : ""
                }`}
                onClick={() => setDiaVisible(dia.value)}
              >
                {dia.label}
              </div>
            ))}
          </div>

          <div className="card-body p-0 menu-body fw-bold">
            {renderPlato("ENTRADA 1", menuDia.entrada, menuDia.calEntrada)}
            {renderPlato("FONDO 1", menuDia.fondo1, menuDia.calFondo1)}
            {renderPlato("FONDO 2", menuDia.fondo2, menuDia.calFondo2)}
            {renderPlato("DIETA", menuDia.dieta, menuDia.calDieta, true)}
          </div>
        </div>

        <div id="seccionPedido" className="pedidos-actions">
          <button type="button" className="btn-notificaciones desktop-only-notif" onClick={solicitarNotificaciones}>
            <FaBell /> {TEXTO_NOTIF[notif]}
          </button>

          <label className="pedidos-label">
            Selecciona tu almuerzo del <span className="text-danger">{diaTexto || diaVisible}</span>:
          </label>

          <select
            className="form-select select-custom"
            value={platoSeleccionado}
            disabled={disableSelect}
            onChange={(e) => setPlatoSeleccionado(e.target.value)}
          >
            <option value="">-- Selecciona una opción --</option>
            {PLATOS.map((p) => (
              <option key={p.codigo} value={p.codigo}>{p.etiqueta}</option>
            ))}
            {platoSeleccionado === "ADICIONAL" && <option value="ADICIONAL">ADICIONAL</option>}
          </select>

          <button type="button" className="btn-confirmar-pedido" disabled={!puedeConfirmar || submitting} onClick={confirmarPedido}>
            {submitting ? <FaSpinner className="spin" /> : <FaCheck />}
          </button>
        </div>

        {renderMensajesEstado()}
      </main>

      {overlay && (
        <div className="overlay-custom">
          {overlay.tipo === "success" ? (
            <FaCheckCircle className="icon-size check-animado" />
          ) : (
            <FaExclamationTriangle className="icon-size alerta-animada" />
          )}
          <h1 className="fw-bold mt-3 title-size">{overlay.tipo === "success" ? "¡Éxito!" : "¡Atención!"}</h1>
          <p className="text-muted text-size">{overlay.mensaje}</p>
        </div>
      )}
    </div>
  );
}

// Envoltorio: los estilos de este módulo solo aplican dentro de este div
export default function Pedidos(props) {
  return (
    <div className="hco-scope hco-almuerzos-pedidos">
      <PedidosContenido {...props} />
    </div>
  );
}
