import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { FaArrowRight, FaLock, FaSignOutAlt, FaTools } from "react-icons/fa";

import "./Menu.css";
import { AREAS_MENU } from "./modulosCatalogo";
import { useModulosConfig } from "../../hooks/useModulosConfig";
import { estaVisible, minutosEnLima } from "../../utils/horarioModulos";
import {
  faltaPedir,
  guardarCacheAlmuerzo,
  leerCacheAlmuerzo,
  obtenerEstadoUsuario,
} from "../../services/almuerzosService";

// La imagen del recordatorio se descarga apenas carga la app: el popup aparece sin esperar.
if (typeof Image !== "undefined") new Image().src = "/img/recordatorio-almuerzo.png";
const CACHE_POPUP_MAX_MS = 6 * 60 * 60 * 1000;
import DecoracionFestiva, { GuirnaldaFestiva, EscenaFestiva, EmojiFestivo } from "./DecoracionFestiva";
import { obtenerTemaMenu, fechaDesdeUrl } from "./fechasCelebres";

const LOGIN_URL = "/";

const PEDIDOS_URL_MENU = "/almuerzos/pedidos";

const CERRAR_SESION = {
  id: "cerrar_sesion",
  title: "Cerrar Sesión",
  description: "Salir de forma segura del sistema.",
  Icon: FaSignOutAlt,
  accent: "accent-red",
  buttonText: "Salir",
  image: "",
  action: "logout",
  estado: "Activo",
};

function getStoredAuthUser() {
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

function syncSession(user) {
  const text = JSON.stringify(user);
  localStorage.setItem("authUser", text);
  sessionStorage.setItem("authUser", text);
}

function formatDisplayName(fullName) {
  const text = String(fullName || "").trim();
  if (!text) return "Usuario";

  if (text.includes(",")) {
    const parts = text.split(",");
    const apellidos = String(parts[0] || "").trim().split(/\s+/).filter(Boolean);
    const nombres = String(parts[1] || "").trim().split(/\s+/).filter(Boolean);
    return toTitleCase(`${nombres[0] || ""} ${apellidos[0] || ""}`.trim());
  }

  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 1) return toTitleCase(tokens[0]);

  return toTitleCase(`${tokens[0]} ${tokens[1] || ""}`.trim());
}

/** ¿El rol puede ver el ícono? permisos = "ADMIN, SUPERVISOR" (vacío = todos). */
function tienePermiso(rol, permisos) {
  if (!permisos) return true;
  const lista = String(permisos)
    .split(",")
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);
  return lista.length === 0 || lista.includes(rol);
}

function getRoleLabel(role) {
  const roles = {
    SUPERADMIN: "Superadministrador",
    ADMIN: "Administrador",
    SUPERVISOR: "Supervisor",
    USUARIO: "Usuario",
    EXTERNO: "Externo",
  };

  return roles[role] || "Usuario";
}

function toTitleCase(value) {
  return String(value || "")
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function capitalizeWords(value) {
  return toTitleCase(value);
}

function getTimeTheme(date) {
  const hour = date.getHours();

  if (hour >= 5 && hour < 12) {
    return {
      className: "theme-dia",
      label: "Buenos días",
      icon: "☀️",
      message: "Le deseamos una excelente jornada.",
      description: "Empiece su día accediendo rápidamente a sus módulos.",
    };
  }

  if (hour >= 12 && hour < 19) {
    return {
      className: "theme-tarde",
      label: "Buenas tardes",
      icon: "🌇",
      message: "Continúe con sus operaciones.",
      description: "Continúe su jornada accediendo rápidamente a sus módulos.",
    };
  }

  return {
    className: "theme-noche",
    label: "Buenas noches",
    icon: "✨",
    message: "Gracias por continuar con el sistema.",
    description: "Acceda a sus herramientas y mantenga el control de sus procesos.",
  };
}

function buildFallbackSvg(title, accent) {
  const themes = {
    "accent-blue": ["#0f4c81", "#1a73e8"],
    "accent-cyan": ["#38bdf8", "#0284c7"],
    "accent-slate": ["#64748b", "#475569"],
    "accent-violet": ["#7c3aed", "#5b21b6"],
    "accent-red": ["#f87171", "#dc2626"],
  };

  const colors = themes[accent] || ["#0f4c81", "#1a73e8"];

  return (
    "data:image/svg+xml;charset=UTF-8," +
    encodeURIComponent(`
      <svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">
        <defs>
          <linearGradient id="bg" x1="0" x2="1" y1="0" y2="1">
            <stop offset="0%" stop-color="${colors[0]}"/>
            <stop offset="100%" stop-color="${colors[1]}"/>
          </linearGradient>
        </defs>
        <rect width="800" height="800" rx="40" fill="url(#bg)"/>
        <circle cx="650" cy="140" r="110" fill="rgba(255,255,255,0.10)"/>
        <circle cx="130" cy="670" r="140" fill="rgba(255,255,255,0.08)"/>
        <text x="50%" y="52%" text-anchor="middle" fill="#ffffff"
          font-family="Arial, sans-serif" font-size="40" font-weight="700">
          ${title}
        </text>
      </svg>
    `)
  );
}

// Popup instantáneo: se decide con la caché local (la misma de Pedidos) en el primer render
function popupDesdeCache(user) {
  const cache = leerCacheAlmuerzo(user);
  if (!cache || Date.now() - Number(cache._ts || 0) > CACHE_POPUP_MAX_MS) return null;
  return faltaPedir(cache) ? cache.diaActivo : null;
}

function MenuContenido() {
  const navigate = useNavigate();
  const location = useLocation();
  const [authUser] = useState(() => getStoredAuthUser());
  const [now, setNow] = useState(() => new Date());

  // Sale en CADA visita al menú (Menu se vuelve a montar al entrar), al instante desde la caché
  const [recordatorioDia, setRecordatorioDia] = useState(() => popupDesdeCache(getStoredAuthUser()) || "...");
  const [showRecordatorio, setShowRecordatorio] = useState(() => Boolean(popupDesdeCache(getStoredAuthUser())));
  const [activeTab, setActiveTab] = useState("excelencia");

  useEffect(() => {
    if (!authUser) {
      navigate(LOGIN_URL, { replace: true });
      return;
    }

    syncSession(authUser);
  }, [authUser, navigate]);

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  const nombreMostrar = useMemo(
    () => formatDisplayName(authUser?.nombre || "Usuario"),
    [authUser]
  );

  const rol = String(authUser?.rol || "USUARIO").trim().toUpperCase();
  const esSuperAdmin = rol === "SUPERADMIN";

  const { config } = useModulosConfig();
  const minutoLima = minutosEnLima(now);

  const menuTabs = useMemo(() => {
    const tabs = AREAS_MENU.map((tab) => ({
      ...tab,
      items: tab.items.filter(
        (app) =>
          tienePermiso(rol, app.permisos) &&
          (rol !== "EXTERNO" || app.id === "prestamos_pallet") &&
          estaVisible(app, config[app.id], minutoLima)
      ),
    }));

    // Quien no tiene nada que ver en Sistema encuentra ahí el cierre de sesión
    const sistema = tabs.find((tab) => tab.key === "sistema");
    if (!sistema.items.length) sistema.items = [CERRAR_SESION];

    return tabs.filter((tab) => tab.items.length > 0);
  }, [rol, config, minutoLima]);

  const apps = useMemo(() => {
    return menuTabs.flatMap((tab) => tab.items);
  }, [menuTabs]);

  const currentTab = useMemo(() => {
    return menuTabs.find((tab) => tab.key === activeTab) || menuTabs[0];
  }, [menuTabs, activeTab]);

  const visibleApps = currentTab?.items || [];

  useEffect(() => {
    if (!authUser) return;
    let cancelado = false;

    // Confirma con el servidor en segundo plano: muestra u oculta el popup según la realidad
    // y deja la caché lista para que Pedidos abra al instante.
    async function validarRecordatorioAlmuerzoMenu() {
      try {
        const info = await obtenerEstadoUsuario();
        if (cancelado) return;
        guardarCacheAlmuerzo(authUser, info);
        if (faltaPedir(info)) {
          setRecordatorioDia(info.diaActivo);
          setShowRecordatorio(true);
        } else {
          setShowRecordatorio(false);
        }
      } catch (error) {
        console.error("Error validando popup de almuerzo:", error);
      }
    }

    validarRecordatorioAlmuerzoMenu();

    return () => {
      cancelado = true;
    };
  }, [authUser]);

  if (!authUser) return null;

  const theme = getTimeTheme(now);
  // Tema por fecha célebre (para probar: /menu?fecha=2026-07-28)
  // Si hoy no hay fecha propia pero mañana sí, muestra la víspera ("Mañana se celebra…")
  const festivo = obtenerTemaMenu(fechaDesdeUrl(location.search) || now);

  const fechaCorta = new Intl.DateTimeFormat("es-PE", {
    weekday: "long",
  }).format(now);

  const fechaLarga = new Intl.DateTimeFormat("es-PE", {
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(now);

  const horaTexto = new Intl.DateTimeFormat("es-PE", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(now);

  const hours = now.getHours() % 12;
  const minutes = now.getMinutes();
  const seconds = now.getSeconds();

  const hourDeg = hours * 30 + minutes * 0.5;
  const minuteDeg = minutes * 6 + seconds * 0.1;
  const secondDeg = seconds * 6;

  function cerrarSesion() {
    if (window.confirm("¿Estás seguro que deseas cerrar sesión?")) {
      localStorage.removeItem("authUser");
      sessionStorage.removeItem("authUser");
      navigate(LOGIN_URL, { replace: true });
    }
  }

  function abrirApp(app) {
    const estadoNorm = String(app.estado || "Activo").trim().toLowerCase();
    const esInactivo = estadoNorm === "inactivo";
    const esEnProceso = estadoNorm === "en proceso" || estadoNorm === "en preceso";

    // Bloquea si está inactivo, o si está en proceso y el usuario NO es SUPERADMIN
    if (esInactivo || (esEnProceso && !esSuperAdmin)) return;

    if (app.action === "logout") {
      cerrarSesion();
      return;
    }

    if (!app.url || app.url === "#") return;

    navigate(app.url);
  }

  return (
    <div
      className={`dashboard-page ${festivo ? `tema-festivo patron-${festivo.patron || "confeti"}` : ""}`}
      style={
        festivo
          ? {
              "--fest-1": festivo.colores?.[0] || festivo.acento,
              "--fest-2": festivo.colores?.[1] || festivo.acento,
              "--fest-3": festivo.colores?.[2] || "#ffffff",
            }
          : undefined
      }
    >
      {festivo && <DecoracionFestiva tema={festivo} />}
      <main className="contenedor-principal">
        {festivo && <GuirnaldaFestiva tema={festivo} />}
        <section className="hero-panel">
          <div
            className={`hero-left ${theme.className} ${festivo ? "festivo" : ""}`}
            style={festivo ? { background: festivo.fondo, "--festivo-acento": festivo.acento } : undefined}
          >
            <div className="hero-scene">{festivo ? <EmojiFestivo e={festivo.emoji} /> : theme.icon}</div>
            {festivo && <EscenaFestiva tema={festivo} />}

            <div className="hero-tags">
              <span className="hero-tag">Portal de aplicativos</span>
              {festivo ? (
                <>
                  {festivo.manana && <span className="hero-tag manana-tag">Mañana</span>}
                  <span className="hero-tag festivo-tag"><EmojiFestivo e={festivo.emoji} />&nbsp;{festivo.titulo}</span>
                  {festivo.feriado && (
                    <span className="hero-tag feriado-tag">{festivo.manana ? "Mañana es feriado" : "Feriado nacional"}</span>
                  )}
                </>
              ) : (
                <span className="hero-tag soft">{theme.label}</span>
              )}
            </div>

            {festivo && (
              <div className="festivo-titulo">
                {festivo.manana && <span className="festivo-antetitulo">Mañana se celebra</span>}
                {festivo.titulo}
              </div>
            )}

            <h1>
              Hola, {nombreMostrar}. {theme.label}.
            </h1>

            <p className={festivo ? "festivo-mensaje" : undefined}>
              {festivo ? festivo.mensaje : theme.description}
            </p>

            <div className="hero-mini-cards">
              <div className="hero-mini-card">
                <small>Perfil</small>
                <strong>{getRoleLabel(rol)}</strong>
              </div>

              <div className="hero-mini-card">
                <small>Aplicativos</small>
                <strong>
                  {apps.filter((app) => app.action !== "logout" && String(app.estado || "Activo").toLowerCase() !== "inactivo").length} activos
                </strong>
              </div>
            </div>
          </div>

          <div className={`hero-right ${theme.className}`}>
            <div className="time-card">
              <div className="time-card-left">
                <span className="time-label">Hoy</span>
                <strong>{capitalizeWords(fechaCorta)}</strong>
                <small>{capitalizeWords(fechaLarga)}</small>
                <div className="time-scene-mini">{theme.icon}</div>
              </div>

              <div className="time-card-right">
                <div className="clock-face">
                  <div
                    className="clock-hand hour-hand"
                    style={{
                      transform: `translateX(-50%) rotate(${hourDeg}deg)`,
                    }}
                  ></div>
                  <div
                    className="clock-hand minute-hand"
                    style={{
                      transform: `translateX(-50%) rotate(${minuteDeg}deg)`,
                    }}
                  ></div>
                  <div
                    className="clock-hand second-hand"
                    style={{
                      transform: `translateX(-50%) rotate(${secondDeg}deg)`,
                    }}
                  ></div>
                  <div className="clock-center"></div>
                </div>
              </div>

              <div className="time-card-footer">
                <div className="digital-time">{horaTexto}</div>
                <div className="time-message">{theme.message}</div>
              </div>
            </div>
          </div>
        </section>

        <section className="apps-section apps-section-tabs">
          <div className="app-category-tabs" role="tablist">
            {menuTabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={`app-category-tab ${
                  currentTab?.key === tab.key ? "active" : ""
                }`}
                onClick={() => setActiveTab(tab.key)}
              >
                <span className="tab-label-full">{tab.label}</span>
                <span className="tab-label-short">{tab.shortLabel || tab.label}</span>
              </button>
            ))}
          </div>

          <div className="section-head tabs-section-head">
            <div>
              <h2>{currentTab?.label}</h2>
              <p>Seleccione un módulo para continuar.</p>
            </div>
          </div>

          <div className="apps-grid">
            {visibleApps.map((app) => {
              const Icon = app.Icon;
              const imgSrc = app.image || buildFallbackSvg(app.title, app.accent);
              
              const estadoNorm = String(app.estado || "Activo").trim().toLowerCase();
              const esInactivo = estadoNorm === "inactivo";
              const esEnProceso = estadoNorm === "en proceso" || estadoNorm === "en preceso";
              
              // Se bloquea si es Inactivo, o si es En Proceso pero NO es SUPERADMIN
              const bloqueado = esInactivo || (esEnProceso && !esSuperAdmin);

              return (
                <button
                  key={app.id}
                  type="button"
                  disabled={bloqueado}
                  className={`app-card ${app.accent || ""} ${
                    esInactivo ? "app-card-inactivo" : ""
                  } ${
                    esEnProceso
                      ? esSuperAdmin
                        ? "app-card-proceso-admin"
                        : "app-card-proceso"
                      : ""
                  }`}
                  aria-label={app.title}
                  onClick={() => abrirApp(app)}
                >
                  <div className="app-media">
                    <img
                      src={imgSrc}
                      alt={app.title}
                      loading="lazy"
                      onError={(e) => {
                        if (e.currentTarget.dataset.fallbackApplied === "1") return;
                        e.currentTarget.dataset.fallbackApplied = "1";
                        e.currentTarget.src = buildFallbackSvg(app.title, app.accent);
                      }}
                    />

                    <div className="app-media-overlay"></div>

                    {/* Etiqueta flotante: PRÓXIMAMENTE (Inactivo) */}
                    {esInactivo && (
                      <div className="app-badge-proximamente">
                        <FaLock className="badge-lock-icon" />
                        <span>Próximamente</span>
                      </div>
                    )}

                    {/* Etiqueta flotante: EN DESARROLLO (En Proceso) */}
                    {esEnProceso && (
                      <div className="app-badge-desarrollo">
                        <FaTools className="badge-tools-icon" />
                        <span>En Desarrollo</span>
                      </div>
                    )}

                    <div className="app-media-icon">
                      {esInactivo ? (
                        <FaLock />
                      ) : esEnProceso ? (
                        <FaTools />
                      ) : (
                        <Icon />
                      )}
                    </div>
                  </div>

                  <div className="app-card-body">
                    <span className="app-pill">
                      {esInactivo
                        ? "Próximamente"
                        : esEnProceso
                        ? esSuperAdmin
                          ? "En proceso • Acceso Total"
                          : "En desarrollo"
                        : app.buttonText}
                    </span>
                    <h3>{app.title}</h3>
                    <p>{app.description}</p>

                    <div className="app-card-bottom">
                      <span className="app-link-text">
                        {esInactivo
                          ? "No disponible"
                          : esEnProceso
                          ? esSuperAdmin
                            ? "Entrar (Superadmin)"
                            : "En construcción"
                          : app.buttonText}
                      </span>
                      {bloqueado ? <FaLock /> : <FaArrowRight />}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

        </section>
      </main>

      {showRecordatorio && (
        <div
          className="recordatorio-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowRecordatorio(false);
            }
          }}
        >
          <div className="recordatorio-card">
            <button
              className="recordatorio-close"
              type="button"
              onClick={() => setShowRecordatorio(false)}
            >
              &times;
            </button>

            <img
              src="/img/recordatorio-almuerzo.png"
              alt="Recordatorio de almuerzo"
              className="recordatorio-img"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = "/img/record-almuerzo.png";
              }}
            />

            <h3 className="recordatorio-title">No olvides tu almuerzo</h3>

            <p className="recordatorio-text">
              Aún no has enviado tu almuerzo del{" "}
              <strong>{recordatorioDia}</strong>.
            </p>

            <button
              className="recordatorio-btn"
              type="button"
              onClick={() => {
                setShowRecordatorio(false);
                navigate(PEDIDOS_URL_MENU);
              }}
            >
              Ir a pedidos
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// Envoltorio: los estilos de este módulo solo aplican dentro de este div
export default function Menu(props) {
  return (
    <div className="hco-scope hco-menu">
      <MenuContenido {...props} />
    </div>
  );
}
