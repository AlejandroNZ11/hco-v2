import { useEffect, useState } from "react";
import { useBlocker } from "react-router-dom";
import { FaLock, FaRedo, FaSave } from "react-icons/fa";

import "./configuracion.css";
import { AREAS_MENU } from "../dashboard/modulosCatalogo";
import { useModulosConfig } from "../../hooks/useModulosConfig";
import { guardarModulosConfig } from "../../services/modulosConfigService";
import { CONFIG_POR_DEFECTO, estaDisponible, minutosEnLima } from "../../utils/horarioModulos";

const HORARIO_INICIAL = { inicio: "08:00", fin: "17:00" };

const sonIguales = (a, b) => a.activo === b.activo && a.inicio === b.inicio && a.fin === b.fin;

const errorDeHorario = ({ inicio, fin }) => {
  if (inicio === null) return "";
  if (!inicio || !fin) return "Completa la hora de inicio y la de fin.";
  return inicio === fin ? "La hora de inicio y la de fin deben ser distintas." : "";
};

const ESTADOS = {
  inactivo: "Próximamente",
  "en proceso": "En desarrollo",
};

function Modulo({ modulo, valor, cambiado, disponible, onCambiar }) {
  const { title, Icon, permisos, siempreActivo } = modulo;
  const conHorario = valor.inicio !== null;
  const error = errorDeHorario(valor);
  const etiquetaEstado = ESTADOS[String(modulo.estado || "").trim().toLowerCase()];

  let situacion = "Disponible ahora";
  if (!valor.activo) situacion = "Desactivado";
  else if (error) situacion = "Horario incompleto";
  else if (!disponible) situacion = "Fuera de horario";

  return (
    <li className={`cfg-modulo ${valor.activo ? "" : "apagado"} ${cambiado ? "cambiado" : ""}`}>
      <span className="cfg-modulo-icono"><Icon /></span>
      <div className="cfg-modulo-texto">
        <strong>{title}</strong>
        <small>
          <span className={`cfg-situacion ${disponible && !error ? "visible" : ""}`}>{situacion}</span>
          {etiquetaEstado && <span>{etiquetaEstado}</span>}
          {permisos && <span>Solo {permisos}</span>}
        </small>
      </div>

      {siempreActivo ? (
        <span className="cfg-fijo"><FaLock /> Siempre activo</span>
      ) : (
        <>
          <label className="cfg-interruptor">
            <input
              type="checkbox"
              role="switch"
              aria-label={`${title}: activo`}
              checked={valor.activo}
              onChange={(e) =>
                // Al apagarlo se descarta un horario a medias: ya no se vería para corregirlo
                onCambiar({ ...(error ? CONFIG_POR_DEFECTO : valor), activo: e.target.checked })
              }
            />
            <span aria-hidden="true" />
          </label>

          {valor.activo && (
            <div className="cfg-horario">
              <select
                aria-label={`${title}: horario`}
                value={conHorario ? "horario" : "todo"}
                onChange={(e) =>
                  onCambiar({
                    ...valor,
                    ...(e.target.value === "horario" ? HORARIO_INICIAL : { inicio: null, fin: null }),
                  })
                }
              >
                <option value="todo">Todo el día</option>
                <option value="horario">Con horario</option>
              </select>
              {conHorario && (
                <div className="cfg-horas">
                  <input
                    type="time"
                    aria-label={`${title}: hora de inicio`}
                    value={valor.inicio}
                    onChange={(e) => onCambiar({ ...valor, inicio: e.target.value })}
                  />
                  <span>a</span>
                  <input
                    type="time"
                    aria-label={`${title}: hora de fin`}
                    value={valor.fin}
                    onChange={(e) => onCambiar({ ...valor, fin: e.target.value })}
                  />
                </div>
              )}
              {error ? (
                <p className="cfg-horario-error" role="alert">{error}</p>
              ) : (
                conHorario && valor.inicio > valor.fin && <p>Termina al día siguiente.</p>
              )}
            </div>
          )}
        </>
      )}
    </li>
  );
}

export default function EditarModulos() {
  const { config, cargado, error, cargar, aplicar } = useModulosConfig();
  const [borrador, setBorrador] = useState({}); // solo lo editado y aún sin guardar
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState(null); // { tipo: "ok" | "error", texto }
  const [ahora, setAhora] = useState(() => new Date());

  useEffect(() => {
    const t = setInterval(() => setAhora(new Date()), 10000);
    return () => clearInterval(t);
  }, []);

  const guardado = (id) => config[id] || CONFIG_POR_DEFECTO;
  const cambios = Object.fromEntries(
    Object.entries(borrador).filter(([id, valor]) => !sonIguales(valor, guardado(id)))
  );
  const totalCambios = Object.keys(cambios).length;
  const hayCambios = totalCambios > 0;
  const hayErrores = Object.values(cambios).some((valor) => errorDeHorario(valor));
  const minuto = minutosEnLima(ahora);

  // Salir con cambios sin guardar: pregunta antes de perderlos
  const bloqueo = useBlocker(hayCambios);
  useEffect(() => {
    if (bloqueo.state !== "blocked") return;
    if (window.confirm("Tienes cambios sin guardar. ¿Salir y descartarlos?")) bloqueo.proceed();
    else bloqueo.reset();
  }, [bloqueo]);

  useEffect(() => {
    if (!hayCambios) return undefined;
    const avisar = (e) => e.preventDefault();
    window.addEventListener("beforeunload", avisar);
    return () => window.removeEventListener("beforeunload", avisar);
  }, [hayCambios]);

  const cambiar = (id, valor) => {
    setAviso(null);
    setBorrador((actual) => ({ ...actual, [id]: valor }));
  };

  const guardar = async () => {
    setGuardando(true);
    setAviso(null);
    try {
      aplicar(await guardarModulosConfig(cambios));
      setBorrador({});
      setAviso({ tipo: "ok", texto: "Cambios guardados. Ya se aplican en el menú de todos." });
    } catch (err) {
      setAviso({ tipo: "error", texto: `No se guardó: ${err.message}` });
    }
    setGuardando(false);
  };

  return (
    <div className="hco-scope hco-configuracion">
      <div className="cfg-pagina">
        <header className="cfg-cabecera">
          <h1>Editar módulos</h1>
          <p>
            Un módulo desactivado no muestra su ícono en el menú. Fuera de horario el ícono se ve,
            pero al entrar sale el aviso de mantenimiento, también al superadministrador. Las horas
            son de Perú.
          </p>
        </header>

        {error && (
          <div className="cfg-aviso error" role="alert">
            <span>{error} {!cargado && "No se puede editar hasta que cargue; el menú sigue funcionando."}</span>
            <button type="button" className="cfg-btn claro" onClick={cargar}><FaRedo /> Reintentar</button>
          </div>
        )}
        {!cargado && !error && <p className="cfg-cargando">Cargando configuración…</p>}

        <fieldset className="cfg-areas" disabled={!cargado || guardando}>
          {AREAS_MENU.map((area) => (
            <section key={area.key} className="cfg-area" aria-labelledby={`cfg-${area.key}`}>
              <h2 id={`cfg-${area.key}`}>{area.label}</h2>
              <ul>
                {area.items.map((modulo) => {
                  const valor = modulo.siempreActivo
                    ? CONFIG_POR_DEFECTO
                    : borrador[modulo.id] || guardado(modulo.id);
                  return (
                    <Modulo
                      key={modulo.id}
                      modulo={modulo}
                      valor={valor}
                      cambiado={modulo.id in cambios}
                      disponible={estaDisponible(modulo, valor, minuto)}
                      onCambiar={(nuevo) => cambiar(modulo.id, nuevo)}
                    />
                  );
                })}
              </ul>
            </section>
          ))}
        </fieldset>

        {(hayCambios || aviso) && (
          <div className="cfg-barra">
            <p className={aviso?.tipo} role="status">
              {aviso?.texto || (totalCambios === 1 ? "1 módulo con cambios sin guardar" : `${totalCambios} módulos con cambios sin guardar`)}
            </p>
            {hayCambios && (
              <div>
                <button type="button" className="cfg-btn claro" disabled={guardando} onClick={() => { setBorrador({}); setAviso(null); }}>
                  Descartar
                </button>
                <button type="button" className="cfg-btn" disabled={guardando || hayErrores} onClick={guardar}>
                  <FaSave /> {guardando ? "Guardando…" : "Guardar cambios"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
