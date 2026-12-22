import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as XLSX from "xlsx-js-style";
import {
  FaBell,
  FaBellSlash,
  FaCalendarPlus,
  FaCheck,
  FaFileExcel,
  FaFilePdf,
  FaInfoCircle,
  FaPaperPlane,
  FaSave,
  FaSpinner,
  FaTimes,
  FaUserClock,
  FaUserEdit,
  FaUserPlus,
  FaUserShield,
  FaUtensils,
  FaWhatsapp,
} from "react-icons/fa";
import "./Admin.css";
import { useSupabaseRealtime } from "../../hooks/useSupabaseRealtime";
import {
  actualizarConfig,
  enviarRecordatoriosAhora,
  etiquetaPlato,
  fechaCorta,
  obtenerDashboard,
  obtenerPendientes,
  obtenerPersonas,
  PLATOS,
  puedeAdicionarAlmuerzo,
  registrarAdicional,
  registrarManual,
} from "../../services/almuerzosService";

const MAX_RESULTADOS_ADICIONAL = 30;
const WA_ENVIADOS_KEY = "almuerzo_wa_enviados:";
const LINK_PEDIDOS = "https://hco-v2.pages.dev/almuerzos/pedidos";

/** Normaliza el celular de `empleados` a formato internacional (Perú +51). Devuelve null si no es válido. */
function numeroWhatsApp(celular) {
  let d = String(celular || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 9 && d.startsWith("9")) return "51" + d;
  if (d.length === 11 && d.startsWith("519")) return d;
  if (d.length >= 10 && d.length <= 15 && !d.startsWith("0")) return d;
  return null;
}

// Descarga las fotos en segundo plano para que el modal "No enviaron" las muestre al instante
const fotosPrecargadas = new Set();
function precargarFotos(lista) {
  for (const p of lista || []) {
    const url = convertirUrlDrive(p.foto_url);
    if (/^https?:/i.test(url) && !fotosPrecargadas.has(url)) {
      fotosPrecargadas.add(url);
      const img = new Image();
      img.referrerPolicy = "no-referrer";
      img.src = url;
    }
  }
}

// El cron envía a las :00 y :30 (hora Lima) mientras el sistema está Activo
function proximoEnvioAuto() {
  const lima = new Date(Date.now() - 5 * 3600 * 1000); // Lima = UTC-5
  const min = lima.getUTCMinutes() < 30 ? 30 : 60;
  const prox = new Date(Date.UTC(lima.getUTCFullYear(), lima.getUTCMonth(), lima.getUTCDate(), lima.getUTCHours(), min));
  const h = prox.getUTCHours();
  return `${h % 12 || 12}:${String(prox.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "a.m." : "p.m."}`;
}

// Fecha y hora de Lima (UTC-5) como "YYYY-MM-DDTHH:MM", sin depender de la zona del dispositivo
const ahoraLima = (diasAtras = 0) =>
  new Date(Date.now() - (5 + 24 * diasAtras) * 3600 * 1000).toISOString().slice(0, 16);

const tituloNombre = (s) =>
  String(s || "").toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()).trim();

function leerWaEnviados(fecha) {
  try {
    return new Set(JSON.parse(localStorage.getItem(WA_ENVIADOS_KEY + fecha) || "[]"));
  } catch {
    return new Set();
  }
}
const ADMIN_CACHE_KEY = "almuerzo_admin_cache_v2";

function getAuthUser() {
  const raw = localStorage.getItem("authUser") || sessionStorage.getItem("authUser");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    localStorage.removeItem("authUser");
    sessionStorage.removeItem("authUser");
    return null;
  }
}

function normalizarTextoCliente(valor) {
  return String(valor || "")
    .toLowerCase()
    .trim()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

function extraerDriveId(url) {
  const value = String(url || "").trim();
  if (!value) return "";
  let match = value.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (match?.[1]) return match[1];
  match = value.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (match?.[1]) return match[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(value)) return value;
  return "";
}

function getAvatarFallback() {
  return (
    "data:image/svg+xml;utf8," +
    encodeURIComponent(`
      <svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80">
        <rect width="80" height="80" rx="8" fill="#E9ECEF"/>
        <circle cx="40" cy="28" r="14" fill="#ADB5BD"/>
        <path d="M16 68c4-12 14-18 24-18s20 6 24 18" fill="#ADB5BD"/>
      </svg>
    `)
  );
}

// foto_url de empleados (Drive o URL directa) → imagen liviana
function convertirUrlDrive(url) {
  const value = String(url || "").trim();
  if (!value) return getAvatarFallback();
  if (/^data:image\//i.test(value)) return value;
  const fileId = extraerDriveId(value);
  if (fileId) return `https://lh3.googleusercontent.com/d/${fileId}=w120`;
  if (/^https?:\/\//i.test(value)) return value;
  return getAvatarFallback();
}

function Avatar({ src, size }) {
  return (
    <img
      src={convertirUrlDrive(src)}
      alt="Foto"
      loading="lazy"
      referrerPolicy="no-referrer"
      style={size ? { width: size, height: size, borderRadius: "50%", objectFit: "cover" } : undefined}
      onError={(e) => {
        e.currentTarget.onerror = null;
        e.currentTarget.src = getAvatarFallback();
      }}
    />
  );
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

const RESUMEN_VACIO = { totalEnviados: 0, pendientes: 0, fondo1: 0, fondo2: 0, dieta: 0, adicional: 0 };

/** Solo SUPERADMIN: registra el almuerzo de quien no envió, eligiendo plato, fecha y hora de registro. */
function ModalAlmuerzoManual({ fechaActiva, diaTexto, pedidos, pendientes, onCerrar, onGuardado, mostrarToast }) {
  const [personas, setPersonas] = useState(null); // null = cargando
  const [busqueda, setBusqueda] = useState("");
  const [seleccionados, setSeleccionados] = useState([]);
  const [plato, setPlato] = useState("");
  const [fecha, setFecha] = useState(() => ahoraLima().slice(0, 10));
  const [hora, setHora] = useState(() => ahoraLima().slice(11));
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    let vigente = true;
    obtenerPersonas()
      .then((lista) => {
        if (!vigente) return;
        setPersonas(lista.map((u) => ({ ...u, _search: normalizarTextoCliente(`${u.nombre || ""} ${u.dni || ""} ${u.usuario || ""}`) })));
      })
      .catch((error) => {
        if (!vigente) return;
        setPersonas([]);
        mostrarToast(error.message || "No se pudo cargar la lista de personas.", "danger");
      });
    return () => { vigente = false; };
  }, [mostrarToast]);

  // Sin búsqueda: los que faltan enviar. Al buscar: cualquier persona activa que aún no tenga pedido.
  const resultados = useMemo(() => {
    const excluidos = new Set([...pedidos.map((p) => p.empleadoId), ...seleccionados.map((p) => p.empleado_id)]);
    const palabras = normalizarTextoCliente(busqueda).split(/\s+/).filter(Boolean);
    if (!palabras.length) return pendientes.filter((p) => !excluidos.has(p.empleado_id));
    return (personas || [])
      .filter((p) => !excluidos.has(p.empleado_id) && palabras.every((palabra) => p._search.includes(palabra)))
      .slice(0, MAX_RESULTADOS_ADICIONAL);
  }, [busqueda, personas, pendientes, pedidos, seleccionados]);

  async function guardar() {
    const registro = `${fecha}T${hora}`;
    if (registro > ahoraLima()) {
      mostrarToast("La fecha y hora no pueden ser futuras.", "danger");
      return;
    }
    setGuardando(true);
    try {
      const result = await registrarManual({
        empleadoIds: seleccionados.map((p) => p.empleado_id),
        plato,
        fecha: fechaActiva,
        registro,
      });
      mostrarToast(result.message || "Almuerzo registrado.", result.omitidos?.length ? "danger" : "success");
      onGuardado();
    } catch (error) {
      console.error(error);
      mostrarToast(error.message || "Error al registrar el almuerzo.", "danger");
      setGuardando(false);
    }
  }

  const buscando = Boolean(busqueda.trim());

  return (
    <div className="admin-modal-backdrop">
      <div className="admin-modal" style={{ maxHeight: "92vh", display: "flex", flexDirection: "column" }}>
        <div className="admin-modal-header" style={{ background: "#0dcaf0", color: "#212529" }}>
          <h5>
            <FaCalendarPlus /> Almuerzo con fecha y hora · {diaTexto}
          </h5>
          <button onClick={onCerrar} aria-label="Cerrar">
            <FaTimes />
          </button>
        </div>

        <div className="admin-modal-body text-start" style={{ overflowY: "auto" }}>
          <label htmlFor="manual-buscar" className="form-label fw-bold mb-1">Persona que falta</label>
          <input
            id="manual-buscar"
            type="text"
            className="form-control shadow-none"
            placeholder="Elige de la lista o busca por nombre, DNI o usuario"
            autoComplete="off"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
          />

          <div className="list-group mt-2 shadow-sm adicional-resultados" style={{ maxHeight: 200 }}>
            {buscando && !personas ? (
              <div className="list-group-item text-muted small text-center">Cargando personas...</div>
            ) : resultados.length === 0 ? (
              <div className="list-group-item text-muted small text-center">
                {buscando ? "No se encontraron personas sin almuerzo." : "No hay más personas pendientes."}
              </div>
            ) : (
              resultados.map((persona) => (
                <button
                  key={persona.empleado_id}
                  type="button"
                  className="list-group-item list-group-item-action"
                  onClick={() => {
                    setSeleccionados((prev) => [...prev, persona]);
                    setBusqueda("");
                  }}
                >
                  <div className="fw-bold" style={{ fontSize: 14 }}>{persona.nombre || "Sin nombre"}</div>
                  <div className="text-muted" style={{ fontSize: 12 }}>{persona.dni || persona.usuario || ""}</div>
                </button>
              ))
            )}
          </div>

          {seleccionados.length > 0 && (
            <div className="adicional-preview mt-3">
              <div className="mb-2 fw-bold" style={{ color: "#198754", fontSize: 14 }}>
                Seleccionados ({seleccionados.length}):
              </div>
              {seleccionados.map((persona) => (
                <div key={persona.empleado_id} className="d-flex align-items-center justify-content-between border rounded p-2 mb-2 bg-light">
                  <div className="d-flex align-items-center gap-3">
                    <Avatar src={persona.foto_url} size={40} />
                    <div style={{ lineHeight: 1.2 }}>
                      <div className="fw-bold" style={{ fontSize: 14 }}>{persona.nombre || ""}</div>
                      <div className="text-muted" style={{ fontSize: 12 }}>DNI: {persona.dni || "-"}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-link text-danger p-2"
                    aria-label={`Quitar a ${persona.nombre || "la persona"}`}
                    onClick={() => setSeleccionados((prev) => prev.filter((p) => p.empleado_id !== persona.empleado_id))}
                  >
                    <FaTimes />
                  </button>
                </div>
              ))}
            </div>
          )}

          <label htmlFor="manual-plato" className="form-label fw-bold mt-3 mb-1">Plato</label>
          <select id="manual-plato" className="form-select shadow-none" value={plato} onChange={(e) => setPlato(e.target.value)}>
            <option value="" disabled>Selecciona el plato</option>
            {PLATOS.map((p) => (
              <option key={p.codigo} value={p.codigo}>{p.etiqueta}</option>
            ))}
          </select>

          <div className="d-flex flex-wrap gap-2 mt-3">
            <div style={{ flex: "1 1 160px" }}>
              <label htmlFor="manual-fecha" className="form-label fw-bold mb-1">Fecha de registro</label>
              <input
                id="manual-fecha"
                type="date"
                className="form-control shadow-none"
                min={ahoraLima(7).slice(0, 10)}
                max={ahoraLima().slice(0, 10)}
                value={fecha}
                onChange={(e) => setFecha(e.target.value)}
              />
            </div>
            <div style={{ flex: "1 1 120px" }}>
              <label htmlFor="manual-hora" className="form-label fw-bold mb-1">Hora</label>
              <input
                id="manual-hora"
                type="time"
                className="form-control shadow-none"
                value={hora}
                onChange={(e) => setHora(e.target.value)}
              />
            </div>
          </div>
          <div className="d-flex gap-2 mt-2">
            {[["Hoy", 0], ["Ayer", 1]].map(([texto, dias]) => {
              const dia = ahoraLima(dias).slice(0, 10);
              return (
                <button
                  key={texto}
                  type="button"
                  className={`btn btn-sm ${fecha === dia ? "btn-primary" : "btn-outline-primary"}`}
                  onClick={() => setFecha(dia)}
                >
                  {texto} {fechaCorta(dia)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="admin-modal-footer">
          <button className="btn btn-secondary fw-bold" onClick={onCerrar}>Cancelar</button>
          <button
            className="btn btn-info fw-bold"
            disabled={!seleccionados.length || !plato || !fecha || !hora || guardando || !fechaActiva}
            onClick={guardar}
          >
            <FaSave className="me-1" />
            {guardando ? "Guardando..." : "Guardar almuerzo"}
          </button>
        </div>
      </div>
    </div>
  );
}

function AdminContenido() {
  const navigate = useNavigate();
  const [usuario] = useState(() => getAuthUser());

  const cacheInicial = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem(ADMIN_CACHE_KEY) || "null");
    } catch {
      return null;
    }
  }, []);

  const [loading, setLoading] = useState(!cacheInicial);
  const [savingConfig, setSavingConfig] = useState(false);
  const [totalUsuariosEmpresa, setTotalUsuariosEmpresa] = useState(cacheInicial?.totalUsuarios || 0);
  const [pedidos, setPedidos] = useState(cacheInicial?.pedidos || []);
  const [resumen, setResumen] = useState(cacheInicial?.resumen || RESUMEN_VACIO);
  const [config, setConfig] = useState(cacheInicial?.config || { estado: "", diaActivo: "", fechaActiva: "", actualizador: "" });
  const [toast, setToast] = useState(null);

  const [showPendientes, setShowPendientes] = useState(false);
  // La lista "No enviaron" llega junto con el panel (y queda en caché): el modal abre al instante
  const [pendientes, setPendientes] = useState(() =>
    Array.isArray(cacheInicial?.pendientesLista) ? cacheInicial.pendientesLista : []);
  const [pendientesListos, setPendientesListos] = useState(() => Array.isArray(cacheInicial?.pendientesLista));
  const [loadingPendientes, setLoadingPendientes] = useState(false);
  const [enviandoRecordatorio, setEnviandoRecordatorio] = useState(false);
  const [waEnviados, setWaEnviados] = useState(() => new Set());

  const [showManual, setShowManual] = useState(false);
  const [showAdicional, setShowAdicional] = useState(false);
  const [usuariosPlanilla, setUsuariosPlanilla] = useState([]);
  const [busquedaAdicional, setBusquedaAdicional] = useState("");
  const [resultadosAdicional, setResultadosAdicional] = useState([]);
  const [seleccionadosAdicional, setSeleccionadosAdicional] = useState([]);
  const [loadingPersonas, setLoadingPersonas] = useState(false);
  const [registrandoAdicional, setRegistrandoAdicional] = useState(false);

  const rolActual = String(usuario?.rol || "").toUpperCase();
  const esSuperAdmin = rolActual === "SUPERADMIN";
  const puedeAdministrar = esSuperAdmin || rolActual === "SUPERVISOR";
  // "Adicionar almuerzo": SUPERADMIN y SUPERVISOR de RR.HH. (el área la valida el servidor)
  const [supervisorRrhh, setSupervisorRrhh] = useState(false);
  const puedeAdicionar = esSuperAdmin || supervisorRrhh;

  useEffect(() => {
    if (rolActual !== "SUPERVISOR") return undefined;
    let vigente = true;
    puedeAdicionarAlmuerzo()
      .then((puede) => vigente && setSupervisorRrhh(puede))
      .catch((error) => console.error(error));
    return () => { vigente = false; };
  }, [rolActual]);
  const diaTexto = config.diaActivo ? `${config.diaActivo} ${fechaCorta(config.fechaActiva)}` : "sin día activo";

  const mostrarToast = useCallback((mensaje, tipo = "success") => {
    setToast({ mensaje, tipo });
    setTimeout(() => setToast(null), 3200);
  }, []);

  const cargarDashboard = useCallback(async () => {
    try {
      const result = await obtenerDashboard();
      setTotalUsuariosEmpresa(result.totalUsuarios || 0);
      setPedidos(result.pedidos || []);
      setConfig(result.config || {});
      setResumen({ ...RESUMEN_VACIO, ...(result.resumen || {}) });
      if (Array.isArray(result.pendientesLista)) {
        setPendientes(result.pendientesLista);
        setPendientesListos(true);
        precargarFotos(result.pendientesLista);
      }
      try {
        localStorage.setItem(ADMIN_CACHE_KEY, JSON.stringify(result));
      } catch { /* almacenamiento lleno */ }
    } catch (error) {
      console.error(error);
      mostrarToast(error.message || "No se pudo cargar la información del panel.", "danger");
    } finally {
      setLoading(false);
    }
  }, [mostrarToast]);

  const cargarPendientes = useCallback(async () => {
    setLoadingPendientes(true);
    try {
      setPendientes(await obtenerPendientes());
      setPendientesListos(true);
    } catch (error) {
      mostrarToast(error.message || "No se pudo cargar la lista.", "danger");
    } finally {
      setLoadingPendientes(false);
    }
  }, [mostrarToast]);

  // Cada pedido nuevo, cambio de estado o de menú se refleja al instante
  useSupabaseRealtime(
    ["almuerzo_pedidos", "almuerzo_config"],
    () => cargarDashboard(),
    { enabled: puedeAdministrar, onReconectar: () => cargarDashboard() }
  );

  useEffect(() => {
    if (!usuario) {
      navigate("/", { replace: true });
      return;
    }
    if (!puedeAdministrar) {
      alert("Acceso denegado. No tienes permisos.");
      navigate("/almuerzos/pedidos", { replace: true });
      return;
    }
    cargarDashboard();
  }, [usuario, puedeAdministrar, cargarDashboard, navigate]);

  async function actualizarConfiguracion(nextConfig) {
    setSavingConfig(true);
    try {
      const nueva = await actualizarConfig(nextConfig.estado, nextConfig.diaActivo);
      setConfig(nueva);
      mostrarToast(`Configuración actualizada: ${nueva.estado} / ${nueva.diaActivo} ${fechaCorta(nueva.fechaActiva)}`);
      await cargarDashboard();
    } catch (error) {
      console.error(error);
      mostrarToast(error.message || "Error al guardar la configuración.", "danger");
      await cargarDashboard();
    } finally {
      setSavingConfig(false);
    }
  }

  async function abrirPendientes() {
    setWaEnviados(leerWaEnviados(config.fechaActiva || "sin-fecha"));
    setShowPendientes(true);
    // Ya viene con el panel; solo se consulta aparte si el servidor aún no envía la lista
    if (!pendientesListos) await cargarPendientes();
  }

  // ---------- WhatsApp (click-to-chat: abre tu WhatsApp con el mensaje listo, sin costo) ----------
  function mensajeWhatsApp(p) {
    const nombre = tituloNombre(p.nombre);
    return (
      `Hola ${nombre} 👋, aún no registras tu almuerzo${config.diaActivo ? ` para el *${diaTexto}*` : ""}.\n` +
      `Regístralo aquí: ${LINK_PEDIDOS}\n` +
      `Gracias 🍽️`
    );
  }

  function abrirWhatsApp(p) {
    const numero = numeroWhatsApp(p.celular);
    if (!numero) return;
    window.open(`https://wa.me/${numero}?text=${encodeURIComponent(mensajeWhatsApp(p))}`, "_blank", "noopener");
    setWaEnviados((prev) => {
      const next = new Set(prev).add(p.empleado_id);
      try {
        localStorage.setItem(WA_ENVIADOS_KEY + (config.fechaActiva || "sin-fecha"), JSON.stringify([...next]));
      } catch { /* almacenamiento lleno */ }
      return next;
    });
  }

  const conWhatsApp = pendientes.filter((p) => numeroWhatsApp(p.celular));
  const siguienteWhatsApp = conWhatsApp.find((p) => !waEnviados.has(p.empleado_id));
  const waHechos = conWhatsApp.filter((p) => waEnviados.has(p.empleado_id)).length;

  async function enviarRecordatorio() {
    setEnviandoRecordatorio(true);
    try {
      const r = await enviarRecordatoriosAhora();
      mostrarToast(r.message || "Recordatorio enviado.");
    } catch (error) {
      mostrarToast(error.message || "No se pudo enviar el recordatorio.", "danger");
    } finally {
      setEnviandoRecordatorio(false);
    }
  }

  function exportarPendientesExcel() {
    if (!pendientes.length) return;
    const datos = [
      [`No enviaron almuerzo - ${diaTexto}`, "", "", "", "", "", ""],
      ["N°", "Nombre", "DNI", "Área", "Cargo", "Celular", "Notificaciones"],
      ...pendientes.map((p, i) => [i + 1, p.nombre || "", p.dni || "", p.area || "", p.cargo || "", p.celular || "", p.notificaciones ? "Sí" : "No"]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(datos);
    ws["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 6 } }];
    ws["!cols"] = [{ wch: 6 }, { wch: 42 }, { wch: 12 }, { wch: 22 }, { wch: 26 }, { wch: 14 }, { wch: 14 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "No enviaron");
    XLSX.writeFile(wb, `No_enviaron_${String(config.fechaActiva || "").replace(/-/g, "")}.xlsx`, { compression: true });
  }

  // ------------------------------ Adicionales ------------------------------
  async function cargarPersonasAdicional() {
    setLoadingPersonas(true);
    try {
      const lista = await obtenerPersonas();
      setUsuariosPlanilla(
        lista.map((u) => ({ ...u, _search: normalizarTextoCliente(`${u.nombre || ""} ${u.dni || ""} ${u.usuario || ""}`) }))
      );
    } catch (error) {
      console.error(error);
      mostrarToast(error.message || "No se pudo cargar la lista de personas.", "danger");
    } finally {
      setLoadingPersonas(false);
    }
  }

  async function abrirModalAdicionalAlmuerzo() {
    setShowAdicional(true);
    setBusquedaAdicional("");
    setResultadosAdicional([]);
    setSeleccionadosAdicional([]);
    if (!usuariosPlanilla.length) await cargarPersonasAdicional();
  }

  useEffect(() => {
    if (!showAdicional) return undefined;
    const timer = setTimeout(() => {
      const texto = normalizarTextoCliente(busquedaAdicional);
      if (texto.length < 2) {
        setResultadosAdicional([]);
        return;
      }
      const palabras = texto.split(/\s+/).filter(Boolean);
      const resultados = [];
      for (const persona of usuariosPlanilla) {
        if (palabras.every((palabra) => persona._search.includes(palabra))) {
          resultados.push(persona);
          if (resultados.length >= MAX_RESULTADOS_ADICIONAL) break;
        }
      }
      setResultadosAdicional(resultados);
    }, 120);
    return () => clearTimeout(timer);
  }, [busquedaAdicional, usuariosPlanilla, showAdicional]);

  function seleccionarPersonaAdicional(persona) {
    if (!seleccionadosAdicional.some((p) => p.empleado_id === persona.empleado_id)) {
      setSeleccionadosAdicional((prev) => [...prev, persona]);
    }
    setBusquedaAdicional("");
    setResultadosAdicional([]);
  }

  function removerPersonaAdicional(empleadoId) {
    setSeleccionadosAdicional((prev) => prev.filter((p) => p.empleado_id !== empleadoId));
  }

  async function registrarAlmuerzoAdicional() {
    if (!seleccionadosAdicional.length) {
      mostrarToast("Seleccione al menos una persona.", "danger");
      return;
    }
    setRegistrandoAdicional(true);
    try {
      const result = await registrarAdicional(seleccionadosAdicional.map((p) => p.empleado_id));
      setShowAdicional(false);
      mostrarToast(result.message || "Adicionales registrados.", result.omitidos?.length ? "danger" : "success");
      await cargarDashboard();
    } catch (error) {
      console.error(error);
      mostrarToast(error.message || "Error al registrar los adicionales.", "danger");
    } finally {
      setRegistrandoAdicional(false);
    }
  }

  function exportarExcel() {
    const dataPedidos = Array.isArray(pedidos) ? pedidos.slice() : [];

    if (!dataPedidos.length) {
      mostrarToast("No hay datos para exportar.", "danger");
      return;
    }

    dataPedidos.sort((a, b) => String(a.nombre || "").localeCompare(String(b.nombre || "")));

    const hoy = new Date();
    const fechaStr = `${String(hoy.getDate()).padStart(2, "0")}/${String(
      hoy.getMonth() + 1
    ).padStart(2, "0")}/${hoy.getFullYear()}`;
    const titulo = `Menu del dia ${config.fechaActiva ? fechaCorta(config.fechaActiva) + "/" + String(config.fechaActiva).slice(0, 4) : fechaStr}`;

    const datos = [[titulo, "", "", ""], ["N°", "Nombre", "Menú", "VB"]];

    dataPedidos.forEach((pedido, index) => {
      datos.push([index + 1, String(pedido.nombre || "").trim(), etiquetaPlato(pedido.plato), ""]);
    });

    const ws = XLSX.utils.aoa_to_sheet(datos);

    ws["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }];
    ws["!cols"] = [{ wch: 6 }, { wch: 45 }, { wch: 28 }, { wch: 14 }];
    ws["!rows"] = [{ hpt: 24 }, { hpt: 20 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Pedidos");

    const nombreArchivo = `Reporte_Pedidos_${fechaStr.replace(/\//g, "-")}.xlsx`;

    XLSX.writeFile(wb, nombreArchivo, {
      bookType: "xlsx",
      compression: true,
    });
  }

  function previsualizarPDF() {
    const dataPedidos = Array.isArray(pedidos) ? pedidos.slice() : [];

    if (!dataPedidos.length) {
      mostrarToast("No hay datos para previsualizar.", "danger");
      return;
    }

    dataPedidos.sort((a, b) => String(a.nombre || "").localeCompare(String(b.nombre || "")));

    const hoy = new Date();
    const fechaStr = `${String(hoy.getDate()).padStart(2, "0")}/${String(
      hoy.getMonth() + 1
    ).padStart(2, "0")}/${hoy.getFullYear()}`;
    const titulo = `Menu del dia ${config.fechaActiva ? fechaCorta(config.fechaActiva) + "/" + String(config.fechaActiva).slice(0, 4) : fechaStr}`;

    const filasHtml = dataPedidos
      .map(
        (pedido, index) => `
          <tr>
            <td class="td-num">${index + 1}</td>
            <td class="td-nombre">${escapeHtml(pedido.nombre || "")}</td>
            <td class="td-menu">${escapeHtml(etiquetaPlato(pedido.plato))}</td>
            <td class="td-vb"></td>
          </tr>
        `
      )
      .join("");

    const html = `
      <!DOCTYPE html>
      <html lang="es">
      <head>
        <meta charset="UTF-8">
        <title>${escapeHtml(titulo)}</title>
        <style>
          @page { size: A4 portrait; margin: 10mm; }
          * { box-sizing: border-box; }
          body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; }
          .pdf-toolbar { position: sticky; top: 0; z-index: 10; display: flex; justify-content: center; gap: 10px; padding: 12px; background: #f1f3f5; border-bottom: 1px solid #ccc; }
          .pdf-toolbar button { border: none; border-radius: 6px; padding: 9px 16px; font-size: 14px; font-weight: 700; cursor: pointer; }
          .btn-print { background: #198754; color: #fff; }
          .btn-close { background: #6c757d; color: #fff; }
          .sheet { width: 100%; max-width: 190mm; margin: 12px auto; }
          table { width: 100%; border-collapse: collapse; table-layout: fixed; }
          th, td { border: 1px solid #000; padding: 3px 5px; font-size: 12px; line-height: 1.15; vertical-align: middle; }
          .title-row th { background: #d9d9d9; font-size: 20px; font-weight: 800; text-align: center; padding: 6px 5px; }
          .header-row th { background: #d9d9d9; font-size: 13px; font-weight: 800; text-align: center; padding: 4px 5px; }
          .td-num { text-align: center; white-space: nowrap; }
          .td-nombre { text-align: left; overflow-wrap: break-word; }
          .td-menu { text-align: left; white-space: normal; }
          .td-vb { text-align: center; }
          tbody tr { height: 22px; }
          @media print {
            .pdf-toolbar { display: none !important; }
            th, td { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          }
        </style>
      </head>
      <body>
        <div class="pdf-toolbar">
          <button class="btn-print" onclick="window.print()">Imprimir / Guardar PDF</button>
          <button class="btn-close" onclick="window.close()">Cerrar</button>
        </div>
        <div class="sheet">
          <table>
            <colgroup>
              <col style="width: 6%;">
              <col style="width: 56%;">
              <col style="width: 28%;">
              <col style="width: 10%;">
            </colgroup>
            <thead>
              <tr class="title-row"><th colspan="4">${escapeHtml(titulo)}</th></tr>
              <tr class="header-row"><th>N°</th><th>Nombre</th><th>Menú</th><th>VB</th></tr>
            </thead>
            <tbody>${filasHtml}</tbody>
          </table>
        </div>
        <script>
          window.addEventListener("load", function () {
            setTimeout(function () { window.print(); }, 300);
          });
        </script>
      </body>
      </html>
    `;

    const win = window.open("", "_blank");

    if (!win) {
      mostrarToast("El navegador bloqueó la ventana emergente. Permite pop-ups para previsualizar PDF.", "danger");
      return;
    }

    win.document.open();
    win.document.write(html);
    win.document.close();
  }

  if (!usuario || !puedeAdministrar) return null;

  return (
    <div className="admin-page">
      <main className="admin-main">
        <div className="admin-header-title">
          <h2>
            <FaUserShield /> Administración de Almuerzos
          </h2>
        </div>

        <div className="dashboard-grid">
          <div className="dash-card">
            <label>Estado</label>
            <div className="estado-toggle">
              <select
                className="admin-select"
                value={config.estado || ""}
                disabled={loading || savingConfig}
                onChange={(e) => actualizarConfiguracion({ ...config, estado: e.target.value, diaActivo: config.diaActivo || "Lunes" })}
              >
                <option value="" disabled>⏳ Cargando...</option>
                <option value="Activo">Activo</option>
                <option value="Inactivo">Inactivo</option>
              </select>
            </div>
          </div>

          <div className="dash-card card-green">
            <label>Día {config.fechaActiva ? `(${fechaCorta(config.fechaActiva)})` : ""}</label>
            <select
              className="admin-select"
              value={config.diaActivo || ""}
              disabled={loading || savingConfig}
              onChange={(e) => actualizarConfiguracion({ ...config, diaActivo: e.target.value })}
            >
              <option value="" disabled>{loading ? "⏳ Cargando..." : "Sin día activo"}</option>
              <option value="Lunes">Lunes</option>
              <option value="Martes">Martes</option>
              <option value="Miercoles">Miercoles</option>
              <option value="Jueves">Jueves</option>
              <option value="Viernes">Viernes</option>
            </select>
          </div>

          <div className="dash-card">
            <label>Total</label>
            <div className="dash-value">{resumen.totalEnviados}</div>
          </div>

          <div className="dash-card card-yellow" role="button" style={{ cursor: "pointer" }} onClick={abrirPendientes} title="Ver quiénes no enviaron">
            <label>Pendientes</label>
            <div className="dash-value">{resumen.pendientes}<small style={{ fontSize: "45%" }}> / {totalUsuariosEmpresa}</small></div>
          </div>

          <div className="dash-card">
            <label>PLATO DE FONDO 01</label>
            <div className="dash-value">{resumen.fondo1}</div>
          </div>

          <div className="dash-card">
            <label>PLATO DE FONDO 02</label>
            <div className="dash-value">{resumen.fondo2}</div>
          </div>

          <div className="dash-card">
            <label>DIETA{resumen.adicional ? ` · ADIC. ${resumen.adicional}` : ""}</label>
            <div className="dash-value">{resumen.dieta}</div>
          </div>

          <div className="lbl-ultima-actualizacion">
            {config.actualizador ? (
              <>
                <FaUserEdit className="act-icon" />
                <span>Act. por: {config.actualizador}</span>
              </>
            ) : null}
          </div>
        </div>

        <div className="admin-actions-bar">
          <button className="btn btn-danger shadow-sm" onClick={abrirPendientes}>
            <FaUserClock className="me-2" /> No enviaron ({resumen.pendientes})
          </button>

          {puedeAdicionar && (
            <button className="btn btn-warning shadow-sm" onClick={abrirModalAdicionalAlmuerzo}>
              <FaUserPlus className="me-2" /> Adicionar almuerzo
            </button>
          )}

          {esSuperAdmin && (
            <button className="btn btn-info shadow-sm" onClick={() => setShowManual(true)}>
              <FaCalendarPlus className="me-2" /> Almuerzo con fecha y hora
            </button>
          )}

          {esSuperAdmin && (
            <button className="btn btn-primary shadow-sm" onClick={() => navigate("/almuerzos/lista_platillo")}>
              <FaUtensils className="me-2" /> Editar menú semanal
            </button>
          )}

          <button className="btn btn-success shadow-sm" onClick={exportarExcel}>
            <FaFileExcel className="me-2" /> Descargar Excel
          </button>

          <button className="btn btn-dark shadow-sm" onClick={previsualizarPDF}>
            <FaFilePdf className="me-2" /> Previsualizar PDF
          </button>
        </div>

        <div className="table-container mt-3">
          <table className="admin-table table table-hover mb-0">
            <thead>
              <tr>
                <th className="text-center">N°</th>
                <th className="text-center">Foto</th>
                <th>Nombre</th>
                <th className="text-center">Menú</th>
                <th className="text-center">Fecha</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="5" className="text-center p-4">
                    <FaSpinner className="admin-spin" /> Cargando pedidos...
                  </td>
                </tr>
              ) : pedidos.length === 0 ? (
                <tr>
                  <td colSpan="5" className="text-center">
                    {config.fechaActiva ? `No hay pedidos registrados para el ${diaTexto}.` : "No hay día activo (la semana se limpió o falta publicar el menú)."}
                  </td>
                </tr>
              ) : (
                pedidos.map((pedido, index) => (
                  <tr key={pedido.id}>
                    <td className="text-center">{index + 1}</td>
                    <td className="text-center"><Avatar src={pedido.foto} /></td>
                    <td>
                      {pedido.nombre || ""}
                      {pedido.esAdicional && <span className="badge bg-warning text-dark ms-2">Adicional</span>}
                    </td>
                    <td style={{ fontStyle: "italic" }}>{etiquetaPlato(pedido.plato)}</td>
                    <td>{pedido.fecha || ""}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </main>

      {showPendientes && (
        <div className="admin-modal-backdrop" onClick={(e) => e.target === e.currentTarget && setShowPendientes(false)}>
          <div className="admin-modal" style={{ width: "min(720px, 100%)", maxHeight: "92vh", display: "flex", flexDirection: "column" }}>
            <div className="admin-modal-header danger">
              <h5>
                <FaUserClock /> No enviaron · {diaTexto} ({pendientes.length})
              </h5>
              <button onClick={() => setShowPendientes(false)} aria-label="Cerrar">
                <FaTimes />
              </button>
            </div>

            <div className="admin-modal-body" style={{ overflowY: "auto", padding: 12 }}>
              {!pendientesListos && (loadingPendientes || !pendientes.length) ? (
                <div className="text-center p-4"><FaSpinner className="admin-spin" /> Cargando...</div>
              ) : pendientes.length === 0 ? (
                <div className="text-center p-4 fw-bold text-success">¡Todos enviaron su almuerzo! 🎉</div>
              ) : (
                pendientes.map((p) => (
                  <div key={p.empleado_id} className="d-flex align-items-center gap-3 border rounded p-2 mb-2 bg-light">
                    <Avatar src={p.foto_url} size={48} />
                    <div style={{ flex: 1, minWidth: 0, lineHeight: 1.25, textAlign: "left" }}>
                      <div className="fw-bold" style={{ fontSize: 14 }}>{p.nombre}</div>
                      <div className="text-muted" style={{ fontSize: 12 }}>
                        {[p.area, p.cargo].filter(Boolean).join(" · ") || p.rol}
                      </div>
                    </div>
                    <span
                      title={p.notificaciones ? "Tiene notificaciones activas" : "No activó notificaciones"}
                      style={{ color: p.notificaciones ? "#198754" : "#adb5bd", fontSize: 18 }}
                    >
                      {p.notificaciones ? <FaBell /> : <FaBellSlash />}
                    </span>
                    {numeroWhatsApp(p.celular) ? (
                      <button
                        type="button"
                        className={`btn-wa ${waEnviados.has(p.empleado_id) ? "enviado" : ""}`}
                        title={`${waEnviados.has(p.empleado_id) ? "Ya se le escribió hoy · " : ""}WhatsApp ${p.celular}`}
                        onClick={() => abrirWhatsApp(p)}
                      >
                        <FaWhatsapp />
                        {waEnviados.has(p.empleado_id) && <FaCheck className="wa-check" />}
                      </button>
                    ) : (
                      <span className="btn-wa sin-numero" title="Sin celular válido en empleados">
                        <FaWhatsapp />
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="admin-modal-footer" style={{ flexWrap: "wrap" }}>
              <small className="text-muted me-auto align-self-center">
                <FaBell style={{ color: "#198754" }} /> con notificaciones · <FaBellSlash /> sin notificaciones
                <br />
                {config.estado === "Activo"
                  ? <>Próximo recordatorio automático: <b>{proximoEnvioAuto()}</b> (cada 30 min)</>
                  : "Recordatorios automáticos en pausa (sistema Inactivo)"}
              </small>
              <button
                className="btn fw-bold btn-wa-siguiente"
                disabled={!siguienteWhatsApp}
                title={siguienteWhatsApp ? `Escribir a ${siguienteWhatsApp.nombre}` : "Ya se escribió a todos los que tienen celular"}
                onClick={() => siguienteWhatsApp && abrirWhatsApp(siguienteWhatsApp)}
              >
                <FaWhatsapp className="me-1" />
                {siguienteWhatsApp ? "WhatsApp siguiente" : "WhatsApp listo"} ({waHechos}/{conWhatsApp.length})
              </button>
              <button className="btn btn-success fw-bold" disabled={!pendientes.length} onClick={exportarPendientesExcel}>
                <FaFileExcel className="me-1" /> Excel
              </button>
              <button
                className="btn btn-primary fw-bold"
                disabled={!pendientes.length || enviandoRecordatorio || config.estado !== "Activo"}
                title={config.estado !== "Activo" ? "Solo con el sistema Activo" : ""}
                onClick={enviarRecordatorio}
              >
                {enviandoRecordatorio ? <FaSpinner className="admin-spin me-1" /> : <FaPaperPlane className="me-1" />}
                Enviarles recordatorio
              </button>
            </div>
          </div>
        </div>
      )}

      {showAdicional && (
        <div className="admin-modal-backdrop">
          <div className="admin-modal">
            <div className="admin-modal-header warning">
              <h5>
                <FaUserPlus /> Adicionar almuerzo · {diaTexto}
              </h5>
              <button onClick={() => setShowAdicional(false)} aria-label="Cerrar">
                <FaTimes />
              </button>
            </div>

            <div className="admin-modal-body text-start">
              <label className="form-label fw-bold d-block text-center mb-2">Buscar persona</label>
              <input
                type="text"
                className="form-control text-center shadow-none"
                placeholder="Escribe nombre, DNI o usuario"
                autoComplete="off"
                value={busquedaAdicional}
                onChange={(e) => setBusquedaAdicional(e.target.value)}
              />

              <div className="list-group mt-2 shadow-sm adicional-resultados" style={{ maxHeight: 200 }}>
                {loadingPersonas ? (
                  <div className="list-group-item text-muted small text-center">Cargando personas...</div>
                ) : busquedaAdicional.trim().length < 2 ? (
                  seleccionadosAdicional.length === 0 ? (
                    <div className="list-group-item text-muted small text-center">Escribe al menos 2 caracteres para buscar.</div>
                  ) : null
                ) : resultadosAdicional.length === 0 ? (
                  <div className="list-group-item text-muted small text-center">No se encontraron personas.</div>
                ) : (
                  resultadosAdicional.map((persona) => (
                    <div
                      key={persona.empleado_id}
                      className="list-group-item list-group-item-action"
                      style={{ cursor: "pointer" }}
                      onClick={() => seleccionarPersonaAdicional(persona)}
                    >
                      <div className="fw-bold" style={{ fontSize: 14 }}>{persona.nombre || "Sin nombre"}</div>
                      <div className="text-muted" style={{ fontSize: 12 }}>{persona.dni || persona.usuario || ""}</div>
                    </div>
                  ))
                )}
              </div>

              {seleccionadosAdicional.length > 0 && (
                <div className="adicional-preview mt-3">
                  <div className="mb-2 fw-bold" style={{ color: "#198754", fontSize: 14 }}>
                    Seleccionados ({seleccionadosAdicional.length}):
                  </div>
                  {seleccionadosAdicional.map((persona) => (
                    <div key={persona.empleado_id} className="d-flex align-items-center justify-content-between border rounded p-2 mb-2 bg-light">
                      <div className="d-flex align-items-center gap-3">
                        <Avatar src={persona.foto_url} size={40} />
                        <div style={{ lineHeight: 1.2 }}>
                          <div className="fw-bold" style={{ fontSize: 14 }}>{persona.nombre || ""}</div>
                          <div className="text-muted" style={{ fontSize: 12 }}>DNI: {persona.dni || "-"}</div>
                        </div>
                      </div>
                      <button type="button" className="btn btn-link text-danger p-2" onClick={() => removerPersonaAdicional(persona.empleado_id)}>
                        <FaTimes />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="alert alert-info mt-3 mb-0">
                Menú: <strong>ADICIONAL</strong>. Quien ya tenga pedido ese día se omite.
              </div>
            </div>

            <div className="admin-modal-footer">
              <button className="btn btn-secondary fw-bold" onClick={() => setShowAdicional(false)}>
                Cancelar
              </button>
              <button
                className="btn btn-warning fw-bold"
                disabled={!seleccionadosAdicional.length || registrandoAdicional || !config.fechaActiva}
                onClick={registrarAlmuerzoAdicional}
              >
                <FaSave className="me-1" />
                {registrandoAdicional ? "Registrando..." : "Registrar adicional"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showManual && esSuperAdmin && (
        <ModalAlmuerzoManual
          fechaActiva={config.fechaActiva}
          diaTexto={diaTexto}
          pedidos={pedidos}
          pendientes={pendientes}
          mostrarToast={mostrarToast}
          onCerrar={() => setShowManual(false)}
          onGuardado={() => {
            setShowManual(false);
            cargarDashboard();
          }}
        />
      )}

      {toast && (
        <div className={`admin-toast ${toast.tipo === "danger" ? "danger" : "success"}`}>
          <FaInfoCircle />
          <span>{toast.mensaje}</span>
        </div>
      )}
    </div>
  );
}

// Envoltorio: los estilos de este módulo solo aplican dentro de este div
export default function Admin(props) {
  return (
    <div className="hco-scope hco-almuerzos-admin">
      <AdminContenido {...props} />
    </div>
  );
}
