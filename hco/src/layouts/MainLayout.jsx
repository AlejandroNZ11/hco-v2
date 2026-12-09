import { useMemo, useRef, useState, useEffect } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { localDb } from "../services/localDb";
import { contarSinSubir } from "../services/ciclicoService";
import {
  FaHome, FaSyncAlt, FaCog, FaKey, FaSignOutAlt, FaExchangeAlt, FaArrowLeft, FaBroom, FaBell
} from "react-icons/fa";

import "./MainLayout.css";
import ModalCumple from "../components/cumpleanos/ModalCumple";
import AvisoNotificacionesAlmuerzo from "../components/AvisoNotificacionesAlmuerzo";

// Importamos nuestros custom hooks y utilidades
import { useAuth } from "../hooks/useAuth";
import { useSync } from "../hooks/useSync";
import { obtenerIniciales, obtenerFuentesFoto } from "../utils/helpers";

const MENU_URL = "/menu";
const ADMIN_URL = "/almuerzos/admin";

export default function MainLayout() {
  const location = useLocation();
  const navigate = useNavigate();

  // 1. Usar nuestros custom hooks
  const { authUser, ejecutarCierreSesion, cambiarPassword } = useAuth();
  const { pendingCount, syncLoading, sincronizarPendientes } = useSync(authUser);

  // 2. Estados locales de la UI
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [nuevaPassword, setNuevaPassword] = useState("");
  const [passwordAlert, setPasswordAlert] = useState(null);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [photoIndex, setPhotoIndex] = useState(0);
  const [photoLoaded, setPhotoLoaded] = useState(false);
  const [showClearCacheModal, setShowClearCacheModal] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [pasoActualizacion, setPasoActualizacion] = useState(null); // texto del paso en curso
  const [infoNuevaVersion, setInfoNuevaVersion] = useState(() => {
    try { return JSON.parse(localStorage.getItem('hco_nueva_version_info') || 'null'); } catch { return null; }
  });


  const userMenuRef = useRef(null);

  const currentPage = useMemo(() => {
    return location.pathname.toLowerCase().replace(/\/$/, "").replace(/\.html$/, "");
  }, [location.pathname]);

const isMenuPage = currentPage === "/menu" || currentPage.includes("/menu-opciones/menu");
  const isPedidosPage = currentPage.includes("/almuerzos/pedidos");

  const { tituloCabecera, subtituloCabecera } = useMemo(() => {
    if (isMenuPage) {
      return { 
        tituloCabecera: "Menú Principal", 
        subtituloCabecera: "Opciones del sistema" 
      };
    }
    return { 
      tituloCabecera: "HCO", 
      subtituloCabecera: "Smart life is automated" 
    };
  }, [isMenuPage]);


  const nombreUsuario = String(authUser?.nombre || "Usuario").trim();
  const cargoRaw = authUser?.cargo?.nombre || authUser?.cargo || "Sin cargo asignado";
  const cargoUsuario = String(cargoRaw).trim();
  const rolUsuario = String(authUser?.rol || "").trim().toUpperCase();
  
  const inicialesUsuario = obtenerIniciales(nombreUsuario);
  const fuentesFoto = useMemo(() => obtenerFuentesFoto(authUser), [authUser]);
  const photoSrc = fuentesFoto[photoIndex] || "";

  const puedeAdministrar = (rolUsuario === "SUPERADMIN" || rolUsuario === "SUPERVISOR") && isPedidosPage;

  useEffect(() => {
    setPhotoIndex(0);
    setPhotoLoaded(false);
  }, [authUser]);

  useEffect(() => {
    setPhotoLoaded(false);
  }, [photoSrc]);

  useEffect(() => {
    if (!dropdownOpen) return;
    function handleClickOutside(event) {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target)) setDropdownOpen(false);
    }
    function handleEscape(event) {
      if (event.key === "Escape") setDropdownOpen(false);
    }
    document.addEventListener("click", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("click", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [dropdownOpen]);

  // ==========================================
  // VIGILANTE DE VERSIONES (FORCE UPDATE)
  // ==========================================
  useEffect(() => {
    async function comprobarVersion() {
      if (!navigator.onLine) return;

      try {
        // cache: 'no-store' obliga al navegador a leer el version.json real del servidor
        const response = await fetch(`/version.json?t=${Date.now()}`, {
          cache: 'no-store',
          headers: {
            'Cache-Control': 'no-cache',
            'Pragma': 'no-cache'
          }
        });

        if (!response.ok) return;
        const data = await response.json();
        if (!data?.version) return;

        const versionLocal = localStorage.getItem('hco_app_version');

        // Primera vez que entra el usuario: registramos la versión actual
        if (!versionLocal) {
          localStorage.setItem('hco_app_version', data.version);
          return;
        }

        // Si subiste un cambio grande (ej. de 1.0.0 a 1.0.1)
        if (versionLocal !== data.version) {
          console.warn(`¡Nueva versión detectada! Local: ${versionLocal} -> Nueva: ${data.version}`);
          localStorage.setItem('hco_nueva_version', data.version);
          // version.json puede pedir además cerrar sesión o borrar datos locales (solo cuando hace falta)
          localStorage.setItem('hco_nueva_version_info', JSON.stringify(data));
          setInfoNuevaVersion(data);
          setShowUpdateModal(true);
        }
      } catch (error) {
        console.log("Modo offline, no se pudo comprobar la versión.");
      }
    }

    comprobarVersion();
    const intervalo = setInterval(comprobarVersion, 15 * 60 * 1000);
    window.addEventListener('online', comprobarVersion);

    return () => {
      clearInterval(intervalo);
      window.removeEventListener('online', comprobarVersion);
    };
  }, []);

  // Función auxiliar que destruye cachés de PWA y reinicia IndexedDB (Dexie).
  // borrarVision: también borra la base de Visión IA (HCO_VisionCV: eventos y fotos de cámaras).
  async function destruirCacheYBaseLocal({ borrarVision = false } = {}) {
    // 1. Activar bandera global para detener useSync y useLiveQuery de inmediato
    window.__IS_CLEARING_CACHE__ = true;

    // 2. Borrar Cache Storage (archivos JS, CSS e imágenes de la PWA)
    if ('caches' in window) {
      try {
        const nombresCaches = await caches.keys();
        await Promise.all(nombresCaches.map(cache => caches.delete(cache)));
      } catch (e) {
        console.warn("Aviso borrando caches:", e);
      }
    }

    // 3. Desregistrar el Service Worker viejo
    if ('serviceWorker' in navigator) {
      try {
        const registros = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registros.map(registro => registro.unregister()));
      } catch (e) {
        console.warn("Aviso desregistrando SW:", e);
      }
    }

    localStorage.removeItem('popup_almuerzo_cache_v2');

    // 3b. Base local de Visión IA (otra base de IndexedDB; la de abajo no la incluye)
    if (borrarVision) {
      try {
        const { borrarDatosVisionLocal } = await import('../features/vision_cv/core/limpieza.ts');
        await Promise.race([borrarDatosVisionLocal(), new Promise((resolve) => setTimeout(resolve, 1500))]);
      } catch (e) {
        console.warn("Aviso borrando datos de Visión IA:", e);
      }
    }

    // 4. Eliminar Dexie justo al final antes de recargar (sin llamar a localDb.close() antes)
    try {
      await Promise.race([
        localDb.delete(),
        new Promise((resolve) => setTimeout(resolve, 800))
      ]);
    } catch (e) {
      console.warn("Aviso cerrando Dexie:", e);
    }
  }


  // BOTÓN MANUAL: "Limpiar Caché y Actualizar" (Escoba 🧹)
  async function ejecutarLimpiezaCache() {
    try {
      // Protección: limpiar borra la base local. Si hay conteos u otros registros sin subir, se perderían.
      const sinSubir = await contarSinSubir().catch(() => 0);
      if (sinSubir > 0) {
        alert(`Tienes ${sinSubir} registro(s) guardados en el celular que aún no se subieron (por ejemplo, conteos).

Si limpias la caché ahora se PERDERÁN. Conéctate a internet, inicia sesión y sincroniza primero.`);
        return;
      }
      // Visión IA: sus eventos sin subir (fotos de pruebas o detecciones reales) se avisan, pero
      // el usuario puede decidir borrarlos (p. ej. para limpiar pruebas).
      let visionSinSubir = 0;
      try {
        const { contarVisionSinSubir } = await import('../features/vision_cv/core/limpieza.ts');
        visionSinSubir = await contarVisionSinSubir();
      } catch {
        visionSinSubir = 0;
      }
      if (
        visionSinSubir > 0 &&
        !window.confirm(`Hay ${visionSinSubir} evento(s) de Visión IA en este equipo que aún no se subieron (con su foto).

Si continúas se BORRARÁN y no se podrán recuperar. ¿Limpiar de todas formas?`)
      ) {
        return;
      }
      await destruirCacheYBaseLocal({ borrarVision: true });
      window.location.replace(window.location.pathname + '?v=' + Date.now());
    } catch (error) {
      console.error("Error al limpiar la caché:", error);
      alert("Hubo un problema al limpiar la caché. Intenta reiniciar tu navegador.");
    }
  }

  // MODAL AUTOMÁTICO DE CAMBIOS GRANDES (Cohete 🚀 por version.json)
  // Actualización rápida: NO borra toda la caché ni la base local ni cierra sesión (eso obligaba a
  // descargar la app entera y volver a sincronizar todo, y el celular se quedaba "congelado" minutos).
  // Solo pide al service worker la versión nueva y recarga. Si una versión realmente necesita
  // cerrar sesión o borrar los datos locales, se indica en public/version.json:
  //   { "version": "1.4.0", "cerrarSesion": true, "limpiarDatos": true }
  const conLimite = (promesa, ms) => Promise.race([promesa, new Promise((r) => setTimeout(r, ms))]);

  async function descargarNuevoServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return;
    // Espera a que el SW nuevo tome el control (skipWaiting + clientsClaim) o se rinde a los 8 s
    const tomoControl = new Promise((resolve) => {
      navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
    });
    await reg.update().catch(() => {});
    if (reg.installing || reg.waiting) await conLimite(tomoControl, 8000);
  }

  async function aplicarActualizacionYSalir() {
    if (pasoActualizacion) return; // evita doble toque
    const info = infoNuevaVersion || {};
    const nuevaVersion = info.version || localStorage.getItem('hco_nueva_version') || '';
    try {
      // 1. Subir lo hecho offline para no perderlo (máx. 10 s, no bloquea si la red está lenta)
      if (pendingCount > 0 && navigator.onLine) {
        setPasoActualizacion('Guardando tus registros pendientes…');
        await conLimite(Promise.resolve(sincronizarPendientes(true)).catch(() => {}), 10000);
      }

      // 2. Descargar la versión nueva en segundo plano
      setPasoActualizacion('Descargando la versión nueva…');
      await conLimite(descargarNuevoServiceWorker().catch(() => {}), 10000);

      // 3. Solo si la versión lo pide: limpieza profunda y/o cierre de sesión
      if (info.limpiarDatos) {
        // Protección: si quedaron registros offline sin subir (sin internet o servidor lento),
        // NO se borra la base local para no perder trabajo.
        const pendientes = await contarSinSubir().catch(() => 0);
        if (pendientes > 0) {
          alert(`Tienes ${pendientes} registro(s) sin enviar. Se actualizará sin borrar tus datos locales; conéctate a internet y sincroniza.`);
        } else {
          setPasoActualizacion('Limpiando caché y datos offline…');
          // Visión IA solo se borra si no le quedan eventos sin subir (aquí no se pregunta)
          let visionSinSubir = 1;
          try {
            const { contarVisionSinSubir } = await import('../features/vision_cv/core/limpieza.ts');
            visionSinSubir = await contarVisionSinSubir();
          } catch {
            visionSinSubir = 1;
          }
          await conLimite(destruirCacheYBaseLocal({ borrarVision: visionSinSubir === 0 }), 5000);
        }
      }
      if (info.cerrarSesion) ejecutarCierreSesion();

      setPasoActualizacion('Abriendo la versión nueva…');
    } catch (error) {
      console.error('Error al actualizar versión:', error);
    }
    if (nuevaVersion) localStorage.setItem('hco_app_version', nuevaVersion);
    localStorage.removeItem('hco_nueva_version');
    localStorage.removeItem('hco_nueva_version_info');
    if (info.cerrarSesion) window.location.replace('/?v=' + Date.now());
    else window.location.reload();
  }

  function limpiarCacheYActualizar() {
    setDropdownOpen(false);
    // Protección: Evitar que borren la caché si hay datos sin enviar al servidor
    if (pendingCount > 0) {
      alert("⚠️ Tienes registros pendientes por sincronizar. Por favor, haz clic en el botón 'Sincronizar' primero para no perder tu trabajo.");
      return;
    }
    setShowClearCacheModal(true);
  }

  function abrirModalPassword() {
    setDropdownOpen(false);
    setNuevaPassword("");
    setPasswordAlert(null);
    setShowPasswordModal(true);
  }



  async function handleGuardarPassword() {
    setPasswordLoading(true);
    try {
      await cambiarPassword(nuevaPassword);
      setPasswordAlert({ message: "¡Contraseña actualizada exitosamente!", type: "alert-success" });
      setTimeout(() => {
        setShowPasswordModal(false);
        setPasswordLoading(false);
        setNuevaPassword("");
      }, 1500);
    } catch (error) {
      setPasswordAlert({ message: error.message || "Error al cambiar la contraseña.", type: "alert-danger" });
      setPasswordLoading(false);
    }
  }

  if (!authUser) return null;

  return (
    <div className="layout-wrapper">
      <div id="contenedor-cabecera" className="header-container">
        <div className="header-wrapper">
          <header className="topbar">
            <div className="topbar-left">
              {!isMenuPage && (
                <button type="button" id="backBtn" className="btn-atras" onClick={() => navigate(-1)}>
                  <FaArrowLeft className="back-icon-svg" />
                  <span className="back-text">Atrás</span>
                </button>
              )}
              <div className="brand-block">
                <div className="brand-mark">
                  <img src="/img/logo.png" alt="Logo" />
                </div>
                <div className="brand-text">
                  <h1>{tituloCabecera}</h1>
                  <p>{subtituloCabecera}</p>
                </div>
              </div>
            </div>

            <div className="session-box">
              <div className="session-text">
                <strong>{nombreUsuario}</strong>
                <span className="role-pill">{cargoUsuario}</span>
              </div>

              <div className="user-menu-container" ref={userMenuRef}>
                <button
                  type="button"
                  id="avatarTrigger"
                  className="avatar-trigger"
                  aria-label="Abrir menú de usuario"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDropdownOpen((prev) => !prev);
                  }}
                >
                <div className="session-avatar">
                    {photoSrc && (
                        <img
                        key={photoSrc}
                        id="topUserPhoto"
                        src={photoSrc}
                        alt="Usuario"
                        referrerPolicy="no-referrer"
                        onLoad={() => setPhotoLoaded(true)}
                        onError={() => {
                            setPhotoLoaded(false);
                            setPhotoIndex((prev) => prev + 1 < fuentesFoto.length ? prev + 1 : prev);
                        }}
                        />
                    )}
                    {(!photoSrc || !photoLoaded) && (
                        <div id="topUserInitials" className="session-avatar-fallback">
                        {inicialesUsuario}
                        </div>
                    )}
                </div>
                </button>

                                <div className={`user-dropdown-card ${dropdownOpen ? "active" : ""}`} id="dropdownMenu">
                    <div className="user-dropdown-info">
                        <span className="user-dropdown-name">{nombreUsuario}</span>
                        <span className="user-dropdown-role">{cargoUsuario}</span>
                    </div>
                    <div className="user-dropdown-divider"></div>
                    <button type="button" className="user-dropdown-item" onClick={ejecutarCierreSesion}>
                        <FaExchangeAlt className="user-dropdown-icon" />
                        <span>Cambiar Cuenta</span>
                    </button>
                    <button type="button" className="user-dropdown-item" onClick={abrirModalPassword}>
                        <FaKey className="user-dropdown-icon" />
                        <span>Cambiar Contraseña</span>
                    </button>

                    {/* NUEVO BOTÓN PARA LIMPIAR CACHÉ */}
                    <button type="button" className="user-dropdown-item" onClick={limpiarCacheYActualizar}>
                        <FaBroom className="user-dropdown-icon" style={{ color: '#0284c7' }} />
                        <span>Limpiar Caché y Actualizar</span>
                    </button>

                    <button type="button" className="user-dropdown-item user-dropdown-danger" onClick={() => { setDropdownOpen(false); setShowLogoutModal(true); }}>
                        <FaSignOutAlt className="user-dropdown-icon" />
                        <span>Cerrar sesión</span>
                    </button>
                </div>

              </div>

                {/* BOTÓN DE NOTIFICACIONES (Visible en Laptop y Móvil) */}
              <button
                type="button"
                id="notificationBtn"
                className="btn-notificaciones"
                aria-label="Notificaciones"
                title="Notificaciones"
                onClick={() => console.log("Abrir notificaciones")}
              >
                <FaBell className="bell-icon-svg" />
                {/* Punto rojo indicador (puedes ocultarlo si no hay alertas) */}
                <span className="notif-dot"></span>
              </button>
            </div>
          </header>

          <div className="sub-topbar">
            <div className="sub-left">
              <Link to={MENU_URL} className="home-link">
                <FaHome className="layout-icon" />
                <span>PE / 3M</span>
              </Link>
            </div>
            <div className="sub-right">
              <button
                type="button"
                className={`btn-sync-pendientes ${pendingCount > 0 ? "has-pending" : ""} ${syncLoading ? "is-loading" : ""}`}
                title="Sincronizar registros pendientes"
                disabled={syncLoading}
                onClick={() => sincronizarPendientes(false)}
              >
                <FaSyncAlt className="layout-icon" />
                <span className="btn-sync-text">Sincronizar</span>
                <span className={`sync-badge ${pendingCount <= 0 ? "is-hidden" : ""}`}>
                  {pendingCount}
                </span>
              </button>
              {puedeAdministrar && (
                <button type="button" className="btn-administrar" onClick={() => navigate(ADMIN_URL)}>
                  <FaCog className="layout-icon" />
                  <span>Administrar</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <main className="main-content">
        <Outlet />
      </main>

      {/* Saludo de cumpleaños: el día anterior y el mismo día (carrusel si hay varios).
          Sale CADA VEZ que se entra al menú (la key fuerza a volver a montarlo). */}
      {authUser && isMenuPage && <ModalCumple key={location.key} />}

      {/* Recordatorios de almuerzo: el aviso para activar notificaciones sale solo dentro de Almuerzos
          (en el resto de páginas solo renueva el token en silencio si ya están activas) */}
      <AvisoNotificacionesAlmuerzo
        rol={rolUsuario}
        modulo={
          location.pathname.startsWith("/almuerzos") ? "almuerzos"
            : location.pathname.startsWith("/anomalias") ? "anomalias"
            : null
        }
      />

      {showLogoutModal && (
        <>
          <style>{`
            @keyframes floatLogout {
              0%, 100% { transform: translateY(0); }
              50% { transform: translateY(-6px); }
            }
            .animated-logout {
              animation: floatLogout 2.5s ease-in-out infinite;
            }
          `}</style>

          <div className="modal fade show d-block cabecera-modal" tabIndex="-1">
            <div className="modal-dialog modal-dialog-centered px-3">
              <div className="modal-content border-0 shadow-lg rounded-4 overflow-hidden p-4 bg-white position-relative">
                
                {/* Botón de cerrar discreto en la esquina superior */}
                <div className="position-absolute top-0 end-0 p-3" style={{ zIndex: 10 }}>
                  <button 
                    type="button" 
                    className="btn-close shadow-none" 
                    onClick={() => setShowLogoutModal(false)}
                    aria-label="Cerrar"
                  ></button>
                </div>

                {/* Icono de salida con animación flotante y fondo rojo suave */}
                <div className="text-center pt-3 pb-2">
                  <div className="d-inline-flex align-items-center justify-content-center text-danger rounded-circle shadow-sm animated-logout" style={{ width: '60px', height: '60px', fontSize: '24px', background: 'rgba(229, 47, 71, 0.1)' }}>
                    <FaSignOutAlt />
                  </div>
                </div>

                {/* Título */}
                <div className="text-center px-3 pb-2">
                  <h4 className="fw-bold text-dark m-0" style={{ fontSize: '19px' }}>
                    Cerrar Sesión
                  </h4>
                </div>

                {/* Cuerpo del mensaje */}
                <div className="modal-body text-center px-2 py-2">
                  <p className="text-muted fs-6 mb-0" style={{ lineHeight: '1.5' }}>
                    ¿Estás seguro que deseas cerrar tu sesión actual?
                  </p>
                </div>

                {/* Botones inferiores armónicos y de tamaño ideal para móvil */}
                <div className="modal-footer border-0 justify-content-center gap-2 pb-2 pt-3">
                  <button 
                    type="button" 
                    className="btn px-4 py-2.5 fw-bold text-secondary bg-light border-0 shadow-sm" 
                    style={{ fontSize: '14px', borderRadius: '12px' }}
                    onClick={() => setShowLogoutModal(false)}
                  >
                    Cancelar
                  </button>
                  <button 
                    type="button" 
                    className="btn px-4 py-2.5 fw-bold text-white shadow-sm" 
                    style={{ 
                      background: '#e52f47', 
                      fontSize: '14px', 
                      borderRadius: '12px' 
                    }}
                    onClick={ejecutarCierreSesion}
                  >
                    Sí, salir
                  </button>
                </div>

              </div>
            </div>
          </div>
          <div className="modal-backdrop fade show cabecera-modal-backdrop" style={{ backdropFilter: 'blur(4px)', background: 'rgba(0,0,0,0.6)' }}></div>
        </>
      )}

      {showPasswordModal && (
        <>
          <style>{`
            @keyframes floatKey {
              0%, 100% { transform: translateY(0) rotate(0deg); }
              50% { transform: translateY(-6px) rotate(-5deg); }
            }
            .animated-key {
              animation: floatKey 2.5s ease-in-out infinite;
            }
          `}</style>

          <div className="modal fade show d-block cabecera-modal" tabIndex="-1">
            <div className="modal-dialog modal-dialog-centered px-3">
              <div className="modal-content border-0 shadow-lg rounded-4 overflow-hidden p-4 bg-white position-relative">
                
                {/* Botón de cerrar discreto en la esquina superior */}
                <div className="position-absolute top-0 end-0 p-3" style={{ zIndex: 10 }}>
                  <button 
                    type="button" 
                    className="btn-close shadow-none" 
                    onClick={() => setShowPasswordModal(false)}
                    aria-label="Cerrar"
                  ></button>
                </div>

                {/* Icono de llave con animación flotante y colores corporativos */}
                <div className="text-center pt-3 pb-2">
                  <div className="d-inline-flex align-items-center justify-content-center text-white rounded-circle shadow-sm animated-key" style={{ width: '60px', height: '60px', fontSize: '24px', background: 'linear-gradient(135deg, #0b3055 0%, #0d3a66 100%)' }}>
                    <FaKey />
                  </div>
                </div>

                {/* Título */}
                <div className="text-center px-3 pb-2">
                  <h4 className="fw-bold text-dark m-0" style={{ fontSize: '19px' }}>
                    Cambiar Contraseña
                  </h4>
                </div>

                {/* Cuerpo del formulario */}
                <div className="modal-body py-3">
                  {passwordAlert && (
                    <div className={`alert ${passwordAlert.type} text-center fw-bold rounded-3 py-2 fs-6`}>
                      {passwordAlert.message}
                    </div>
                  )}
                  <form onSubmit={(e) => { e.preventDefault(); handleGuardarPassword(); }}>
                    <div className="mb-2">
                      <label className="form-label text-muted fw-semibold small d-block text-center mb-2">
                        Ingrese nueva contraseña (Mín. 6 caracteres)
                      </label>
                      <input
                        type="password"
                        className="form-control text-center py-2.5 shadow-none border-secondary-subtle"
                        style={{ borderRadius: '12px', fontSize: '16px' }}
                        placeholder="******"
                        required
                        value={nuevaPassword}
                        onChange={(e) => setNuevaPassword(e.target.value)}
                      />
                    </div>
                  </form>
                </div>

                {/* Botones inferiores armónicos */}
                <div className="modal-footer border-0 justify-content-center gap-2 pb-2 pt-2">
                  <button 
                    type="button" 
                    className="btn px-4 py-2.5 fw-bold text-secondary bg-light border-0 shadow-sm" 
                    style={{ fontSize: '14px', borderRadius: '12px' }}
                    onClick={() => setShowPasswordModal(false)}
                  >
                    Cancelar
                  </button>
                  <button 
                    type="button" 
                    className="btn px-4 py-2.5 fw-bold text-white shadow-sm" 
                    style={{ 
                      background: 'linear-gradient(135deg, #0b3055 0%, #0d3a66 100%)', 
                      fontSize: '14px', 
                      borderRadius: '12px' 
                    }}
                    disabled={passwordLoading} 
                    onClick={handleGuardarPassword}
                  >
                    {passwordLoading ? "Actualizando..." : "Actualizar"}
                  </button>
                </div>

              </div>
            </div>
          </div>
          <div className="modal-backdrop fade show cabecera-modal-backdrop" style={{ backdropFilter: 'blur(4px)', background: 'rgba(0,0,0,0.6)' }}></div>
        </>
      )}

      {showClearCacheModal && (
        <>
          <style>{`
            @keyframes floatIcon {
              0%, 100% { transform: translateY(0); }
              50% { transform: translateY(-6px); }
            }
            .animated-broom {
              animation: floatIcon 2.5s ease-in-out infinite;
            }
          `}</style>

          <div className="modal fade show d-block cabecera-modal" tabIndex="-1">
            <div className="modal-dialog modal-dialog-centered px-3">
              <div className="modal-content border-0 shadow-lg rounded-4 overflow-hidden p-4 bg-white position-relative">
                
                {/* Botón de cerrar discreto en la esquina superior */}
                <div className="position-absolute top-0 end-0 p-3" style={{ zIndex: 10 }}>
                  <button 
                    type="button" 
                    className="btn-close shadow-none" 
                    onClick={() => setShowClearCacheModal(false)}
                    aria-label="Cerrar"
                  ></button>
                </div>

                {/* Icono de escoba con animación flotante y celeste profesional */}
                <div className="text-center pt-3 pb-2">
                  <div className="d-inline-flex align-items-center justify-content-center text-white rounded-circle shadow-sm animated-broom" style={{ width: '60px', height: '60px', fontSize: '24px', background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' }}>
                    <FaBroom />
                  </div>
                </div>

                {/* Título */}
                <div className="text-center px-3 pb-2">
                  <h4 className="fw-bold text-dark m-0" style={{ fontSize: '19px' }}>
                    Limpiar Caché y Actualizar
                  </h4>
                </div>

                {/* Cuerpo del mensaje */}
                <div className="modal-body text-center px-2 py-2">
                  <p className="text-muted fs-6 mb-0" style={{ lineHeight: '1.5' }}>
                    ¿Deseas limpiar la memoria de la aplicación? Esto descargará la versión más reciente del sistema y solucionará problemas visuales.
                  </p>
                </div>

                {/* Botones inferiores con estilo sobrio y esquinas de 12px */}
                <div className="modal-footer border-0 justify-content-center gap-2 pb-2 pt-3">
                  <button 
                    type="button" 
                    className="btn px-4 py-2.5 fw-bold text-secondary bg-light border-0 shadow-sm" 
                    style={{ fontSize: '14px', borderRadius: '12px' }}
                    onClick={() => setShowClearCacheModal(false)}
                  >
                    Cancelar
                  </button>
                  <button 
                    type="button" 
                    className="btn px-4 py-2.5 fw-bold text-white shadow-sm" 
                    style={{ 
                      background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)', 
                      fontSize: '14px', 
                      borderRadius: '12px' 
                    }}
                    onClick={ejecutarLimpiezaCache}
                  >
                    Sí, limpiar y actualizar
                  </button>
                </div>

              </div>
            </div>
          </div>
          <div className="modal-backdrop fade show cabecera-modal-backdrop" style={{ backdropFilter: 'blur(4px)', background: 'rgba(0,0,0,0.6)' }}></div>
        </>
      )}

      {showUpdateModal && (
        <>
          <style>{`
            @keyframes floatRocket {
              0%, 100% { transform: translateY(0); }
              50% { transform: translateY(-8px); }
            }
            .animated-rocket {
              animation: floatRocket 2.5s ease-in-out infinite;
            }
          `}</style>
          
          <div className="modal fade show d-block cabecera-modal" tabIndex="-1">
            <div className="modal-dialog modal-dialog-centered px-3">
              <div className="modal-content border-0 shadow-lg rounded-4 overflow-hidden p-4 bg-white">
                
                {/* Icono con animación de movimiento */}
                <div className="text-center pt-3 pb-2">
                  <div className="d-inline-flex align-items-center justify-content-center bg-primary bg-opacity-10 text-primary rounded-circle animated-rocket" style={{ width: '64px', height: '64px', fontSize: '28px' }}>
                    🚀
                  </div>
                </div>

                {/* Título */}
                <div className="text-center px-3 pb-2">
                  <h4 className="fw-bold text-dark m-0" style={{ fontSize: '20px' }}>
                    Actualización Disponible
                  </h4>
                </div>

                {/* Cuerpo del mensaje */}
                <div className="modal-body text-center px-2 py-2">
                  <p className="text-muted fs-6 mb-0" style={{ lineHeight: '1.5' }}>
                    {infoNuevaVersion?.cerrarSesion
                      ? 'Hemos implementado mejoras importantes. Tu sesión se cerrará de forma segura para aplicar los cambios.'
                      : 'Hemos implementado mejoras en el sistema. Se aplican en segundos y sigues con tu sesión abierta.'}
                  </p>
                </div>

                {/* Botón inferior con menos curvatura (borderRadius: 12px) */}
                <div className="modal-footer border-0 justify-content-center pb-2 pt-3">
                  <button 
                    type="button" 
                    className="btn w-100 py-3 fw-bold shadow-sm text-white" 
                    style={{ 
                      background: 'linear-gradient(135deg, #0b3055 0%, #0d3a66 100%)', 
                      fontSize: '15px', 
                      borderRadius: '12px' 
                    }}
                    onClick={aplicarActualizacionYSalir}
                    disabled={!!pasoActualizacion}
                  >
                    {pasoActualizacion ? (
                      <span className="d-inline-flex align-items-center justify-content-center gap-2">
                        <span className="spinner-border spinner-border-sm" role="status" aria-hidden="true" />
                        ACTUALIZANDO…
                      </span>
                    ) : 'ACTUALIZAR'}
                  </button>
                </div>
                <div className="text-center small text-muted pb-1" style={{ minHeight: '20px' }} aria-live="polite">
                  {pasoActualizacion || (infoNuevaVersion?.version ? `Versión ${infoNuevaVersion.version}` : '')}
                </div>

              </div>
            </div>
          </div>
          <div className="modal-backdrop fade show cabecera-modal-backdrop" style={{ backdropFilter: 'blur(4px)', background: 'rgba(0,0,0,0.6)' }}></div>
        </>
      )}

    </div>
  );
}