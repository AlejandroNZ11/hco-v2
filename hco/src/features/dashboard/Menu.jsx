import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  FaArrowRight,
  FaBoxOpen,
  FaBoxes,
  FaCog,
  FaExclamationTriangle,
  FaPallet,
  FaSignOutAlt,
  FaUtensils,
  FaClipboardCheck,
  FaSearch,
  FaWarehouse,
  FaRoute,
  FaMobileAlt,
  FaBusAlt,
  FaLightbulb,
  FaBus,
  FaUsers,
  FaTools,
  FaLock, // <-- Agregado para el bloqueo
  FaPrint,
  FaFileAlt,
  FaHardHat,
  FaEye,
  FaWalking,
  FaTruckLoading,
  FaBarcode,
  FaBed,
  FaTruck,
} from "react-icons/fa";

import "./Menu.css";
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
  const esAdmin = rol === "SUPERADMIN" || rol === "SUPERVISOR";

  const menuTabs = useMemo(() => {
    const tabs = [
      {
        key: "excelencia",
        label: "Excelencia Operativa",
        shortLabel: "BPE",
        items: [
          {
            title: "Tarjetas de Anomalía",
            description: "Crear y dar seguimiento a incidencias.",
            Icon: FaExclamationTriangle,
            accent: "accent-blue",
            buttonText: "Ingresar",
            image: "/img/ANOMALIA.jpg",
            url: "/anomalias/tracking",
            estado: "Activo",
          },
          {
            title: "Gestión de Almuerzos",
            description: "Registrar y revisar almuerzo del día.",
            Icon: FaUtensils,
            accent: "accent-cyan",
            buttonText: "Abrir",
            image: "/img/almuerzo.jpg",
            url: "/almuerzos/pedidos",
            estado: "Activo",
          },
          {
            title: "Tarjetas de Sugerencias",
            description: "Recolectar y gestionar ideas o propuestas de mejora continua.",
            Icon: FaLightbulb, // Cambiado de FaBoxes a FaLightbulb (foco de ideas)
            accent: "accent-blue", // o "accent-amber" si usas tonos amarillos para ideas
            buttonText: "Entrar",
            image: "/img/SUGERENCIA.jpg",
            url: "/sugerencias/tracking", // Debe coincidir exactamente con la ruta de tu router
            estado: "Activo",
          },
          {
            title: "Cuadro Q",
            description: "Registrar y dar seguimiento a incidencias.",
            Icon: FaExclamationTriangle,
            accent: "accent-slate",
            buttonText: "Entrar",
            image: "/img/cuadro-Q.jpg",
            url: "/cuadro_q/trackingCuadroQ",
            estado: "Activo",
          },
          {
            title: "Inspección MHE",
            description: "Realizar y registrar inspecciones MHE.",
            Icon: FaSearch,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/insp_piv.jpg",
            url: "/mhe/tracking_mhe",
            estado: "Activo",
          },
          {
            title: "LUP's",
            description: "Realizar y registrar LUP's.",
            Icon: FaClipboardCheck,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/lup.png",
            url: "/lup/tracking",
            estado: "Activo",
          },
          {
            title: "Buscador e Impresor PDF",
            description: "Buscar e imprimir PDF con SumatraPDF (solo laptop).",
            Icon: FaPrint,
            accent: "accent-blue",
            buttonText: "Entrar",
            image: "/img/impresion_pdf.png",
            url: "/impresion_pdf",
            estado: "Activo",
            permisos: "ADMIN, SUPERVISOR, SUPERADMIN",
          },
          {
            title: "Versiones de IT",
            description: "Dar seguimiento a versiones de Instructivo de Trabajo.",
            Icon: FaFileAlt,
            accent: "accent-blue",
            buttonText: "Entrar",
            image: "/img/version_it.png",
            url: "/versiones_it/tracking",
            estado: "Activo",
            permisos: "SUPERVISOR, SUPERADMIN",
          },
          {
            title: "Oficina Logística",
            description: "Mapa en vivo: quién está en su puesto, en campo o en reunión.",
            Icon: FaUsers,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/oficina.jpg",
            url: "/oficina/logistica",
            estado: "Activo",
          },
          {
            title: "Auditoría IT",
            description: "Auditar los Instructivos de Trabajo.",
            Icon: FaClipboardCheck,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/auditoria_it.png",
            url: "#",
            estado: "Inactivo",
          },
          {
            title: "Auditoría 5S",
            description: "Realizar y registrar auditorías 5S.",
            Icon: FaClipboardCheck,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/5S.jpg",
            url: "#",
            estado: "Inactivo",
          },
          {
            title: "Gestión de Rutas",
            description: "Planificar y optimizar rutas de personal.",
            Icon: FaBus,
            accent: "accent-blue",
            buttonText: "Entrar",
            image: "/img/movil.jpg",
            url: "#",
            estado: "Inactivo",
          },
        ],
      },
      {
        key: "inbound",
        label: "Inbound",
        shortLabel: "INB",
        items: [
          {
            title: "Inspección de Contenedores",
            description: "Registrar inspecciones de contenedores.",
            Icon: FaSearch,
            accent: "accent-blue",
            buttonText: "Entrar",
            image: "/img/inspecion-contenedor.jpg",
            url: "#",
            estado: "Inactivo",
          },
          {
            title: "Reportes de Discrepancia",
            description: "Registrar reportes de discrepancia RDR.",
            Icon: FaSearch,
            accent: "accent-blue",
            buttonText: "Entrar",
            image: "/img/generar_rdr.png",
            url: "/generar_rdr/track",
            estado: "Activo",
          },
        ],
      },
      {
        key: "outbound",
        label: "Outbound",
        shortLabel: "OUT",
        items: [
          {
            title: "Préstamos de Pallet",
            description: "Controlar los préstamos de pallets a transportistas.",
            Icon: FaPallet,
            accent: "accent-slate",
            buttonText: "Entrar",
            image: "/img/palet.jpg",
            url: "/prestamos/tracking",
            estado: "Activo",
          },
          {
            title: "Toma de lotes",
            description: "Escanear lotes por código de barras o texto (OCR).",
            Icon: FaPallet,
            accent: "accent-slate",
            buttonText: "Entrar",
            image: "/img/toma_lotes.png",
            url: "/toma/lotes",
            estado: "Activo",
          },
        ],
      },
      {
        key: "inventario",
        label: "Logistics Support - Inventario",
        shortLabel: "LSI",
        items: [
          {
            title: "Almacen 3D y 2D",
            description: "Gestionar ubicacion y rotación.",
            Icon: FaWarehouse,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/almacen_3d.png",
            url: "/almacen/3d",
            estado: "Activo",
          },
          {
            title: "Conteos Cíclico",
            description: "Gestionar conteos cíclicos de inventario.",
            Icon: FaWarehouse,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/ciclico.jpg",
            url: "/ciclico",
            estado: "Activo",
          },
          {
            title: "Auditoría Ciega Principal",
            description: "Registrar auditorías de Principal.",
            Icon: FaBoxOpen,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/auditoria-despachos.jpg",
            url: "#",
            estado: "Inactivo",
          },
          {
            title: "Auditoría Retail",
            description: "Carga de QUERY, conteo y reporte de auditoría retail por cliente.",
            Icon: FaBoxOpen,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/auditoria_retail.jpg",
            url: "/retail",
            estado: "Activo",
          },
          {
            title: "Auditoría de Costos",
            description: "Registrar auditorías de costos.",
            Icon: FaBoxOpen,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/auditoria-costos.jpg",
            url: "#",
            estado: "Inactivo",
          },
        ],
      },
      {
        key: "vas",
        label: "VAS",
        shortLabel: "VAS",
        items: [
          {
            title: "Reporte de Discrepancia Labeling",
            description: "Gestionar y registrar reportes de Discrepancia.",
            Icon: FaBoxOpen,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/discrepancia.jpg",
            url: "#",
            estado: "Inactivo",
          },
          {
            title: "Reporte de Discrepancia Laboratorio",
            description: "Registrar auditorías de despachos.",
            Icon: FaBoxOpen,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/discrepancia.jpg",
            url: "#",
            estado: "Inactivo",
          },
        ],
      },
      {
        key: "aseguramiento_calidad",
        label: "Aseguramiento de la Calidad",
        shortLabel: "ASC",
        items: [
          {
            title: "Inspección del Personal",
            description: "Inspeccionar la limpieza y orden.",
            Icon: FaUsers,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/insp_personal.jpg",
            url: "#",
            estado: "Inactivo",
          },
          {
            title: "Autoinspecciones",
            description: "Autoinspecciones a procesos de almacenamiento de productos regulados.",
            Icon: FaBoxOpen,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/auditoria-despachos.jpg",
            url: "#",
            estado: "Inactivo",
          },
          {
            title: "Inspección de casilleros",
            description: "Inspeccionar la limpieza y orden de casilleros.",
            Icon: FaBoxOpen,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/casilleros.jpg",
            url: "#",
            estado: "Inactivo",
          },
        ],
      },
      {
        key: "inteligencia_artificial",
        label: "Inteligencia Artificial",
        shortLabel: "IA",
        items: [
          {
            title: "Visión Artificial",
            description: "Pruebas rápidas: elige el módulo e inicia la cámara, sin registrar el equipo.",
            Icon: FaEye,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/vision_artificial.png",
            url: "/vision/artificial",
            estado: "Activo",
          },
          {
            title: "Detección de EPPs",
            description: "Falta de casco, chaleco u otro EPP obligatorio, con foto anotada.",
            Icon: FaHardHat,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/detectar_epp.png",
            url: "/vision/centro?modulo=epp",
            estado: "Activo",
          },
          {
            title: "Detección de objetos Industriales",
            description: "Conteo de cajas/objetos en faja sin duplicar (línea o zona).",
            Icon: FaBoxOpen,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/detectar_objetos.png",
            url: "/vision/centro?modulo=conteo_objetos",
            estado: "Activo",
          },
          {
            title: "Conteo de personal",
            description: "Ingresos +1 / salidas −1, aforo y evacuación por sismo.",
            Icon: FaUsers,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/contar_personal.png",
            url: "/vision/centro?modulo=aforo",
            estado: "Activo",
          },
          {
            title: "Ergonomía y persona tendida",
            description: "Postura al levantar carga y persona echada (posible desmayo).",
            Icon: FaWalking,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/ergonomia.png",
            url: "/vision/centro?modulo=ergonomia",
            estado: "Activo",
          },
          {
            title: "Montacargas – peatón",
            description: "Alerta si una persona invade los 3m. del montacargas.",
            Icon: FaTruckLoading,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/3m_metros.png",
            url: "/vision/centro?modulo=montacargas",
            estado: "Activo",
          },
          {
            title: "Pasillos y zonas libres",
            description: "Pallets u objetos detenidos en pasillos, rutas o extintores.",
            Icon: FaRoute,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/pasillo_libre.png",
            url: "/vision/centro?modulo=pasillos",
            estado: "Activo",
          },
          {
            title: "Lector de códigos barras y textos (OCR)",
            description: "Barras/QR/DataMatrix + OCR de lote y vencimiento.",
            Icon: FaBarcode,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/ocr.png",
            url: "/vision/centro?modulo=ocr",
            estado: "Activo",
          },
          {
            title: "Uso de celular en zona operativa",
            description: "Celular en mano o mirado, con confirmación temporal.",
            Icon: FaMobileAlt,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/detectar_celular.png",
            url: "/vision/centro?modulo=celular",
            estado: "Activo",
          },
          {
            title: "Fatiga del operador",
            description: "Microsueño, bostezos, cabeceo y mirada desviada.",
            Icon: FaBed,
            accent: "accent-violet",
            buttonText: "Entrar",
            image: "/img/fatiga_operador.png",
            url: "/vision/centro?modulo=fatiga",
            estado: "Activo",
          },
          {
            title: "Monitor de conductor",
            description: "Camión o tráiler: alarma fuerte si el conductor se duerme o se distrae.",
            Icon: FaTruck,
            accent: "accent-cyan",
            buttonText: "Entrar",
            image: "/img/fatiga_operador.png",
            url: "/vision/conductor",
            estado: "Activo",
          },
          {
            title: "Configuración Visión IA",
            description: "Cámaras, zonas, reglas y plano 2D/3D del CD.",
            Icon: FaCog,
            accent: "accent-cyan",
            buttonText: "Configurar",
            image: "/img/conf_vision_ia.png",
            url: "/vision/config",
            estado: "Activo",
            permisos: "SUPERVISOR, SUPERADMIN",
          },
        ],
      },
    ];

    // permisos: "ADMIN, SUPERVISOR" → el ícono solo se muestra a esos roles.
    // Sin "permisos" el ícono es visible para todos.
    let filteredTabs = tabs
      .map((tab) => ({
        ...tab,
        items: tab.items.filter((app) => tienePermiso(rol, app.permisos)),
      }))
      .filter((tab) => tab.items.length > 0);

    if (rol === "EXTERNO") {
      filteredTabs = filteredTabs
        .map((tab) => ({
          ...tab,
          items: tab.items.filter((app) => app.title === "Préstamos de Pallet"),
        }))
        .filter((tab) => tab.items.length > 0);
    }

    const sistemaTab = {
      key: "sistema",
      label: "Sistema",
      shortLabel: "SIST.",
      items: esAdmin
        ? [
            {
              title: "Configuración",
              description: "Administrar parámetros y accesos del sistema.",
              Icon: FaCog,
              accent: "accent-violet",
              buttonText: "Gestionar",
              image: "/img/conf.jpg",
              url: "/Configuracion/configuracion.html",
              estado: "Activo",
            },
            {
              title: "Usuarios y Roles",
              description: "Crear y gestionar usuarios y roles en el sistema.",
              Icon: FaUsers,
              accent: "accent-slate",
              buttonText: "Entrar",
              image: "../img/useer.jpg",
              url: "/usuarios/tracking_usuarios",
              estado: "Activo",
            },
          ]
        : [
            {
              title: "Cerrar Sesión",
              description: "Salir de forma segura del sistema.",
              Icon: FaSignOutAlt,
              accent: "accent-red",
              buttonText: "Salir",
              image: "",
              action: "logout",
              estado: "Activo",
            },
          ],
    };

    return [...filteredTabs, sistemaTab];
  }, [rol, esAdmin]);

  const apps = useMemo(() => {
    return menuTabs.flatMap((tab) => tab.items);
  }, [menuTabs]);

  const currentTab = useMemo(() => {
    return menuTabs.find((tab) => tab.key === activeTab) || menuTabs[0];
  }, [menuTabs, activeTab]);

  const visibleApps = currentTab?.items || [];

  useEffect(() => {
    if (menuTabs.length && !menuTabs.some((tab) => tab.key === activeTab)) {
      setActiveTab(menuTabs[0].key);
    }
  }, [menuTabs, activeTab]);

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

    if (!app.url.endsWith(".html") && !app.url.includes(" ")) {
      navigate(app.url);
    } else {
      window.location.href = app.url;
    }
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
                  key={app.title}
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
