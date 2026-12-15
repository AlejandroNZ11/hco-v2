import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FaDoorClosed,
  FaDoorOpen,
  FaEye,
  FaEyeSlash,
  FaGift,
  FaLock,
  FaRedo,
  FaSignOutAlt,
  FaTimes,
  FaUsers,
} from "react-icons/fa";

import "./amigo_secreto.css";
import IndicadorEnVivo from "../../components/IndicadorEnVivo";
import { useSupabaseRealtime } from "../../hooks/useSupabaseRealtime";
import { obtenerFuentesFoto, obtenerIniciales } from "../../utils/helpers";
import {
  TABLAS_AMIGO_SECRETO,
  abrirSalaNueva,
  cerrarPuerta,
  entrarSala,
  obtenerEstadoSala,
  obtenerFaltantes,
  reabrirPuerta,
  revelarAmigo,
  salirSala,
} from "../../services/amigoSecretoService";

const AGRUPAR_CAMBIOS_MS = 300; // si entran varios juntos, se recarga una sola vez
const SONDEO_SIN_VIVO_MS = 10000;
const ESPERA_SORTEO_MS = 1200;

// Se inscribe solo una vez por sala: quien salió (o fue retirado) decide si vuelve a entrar.
const claveEntrada = (estado) => `amigo_secreto_entro:${estado.yo}:${estado.sala.id}`;

function Avatar({ persona }) {
  const [fallo, setFallo] = useState(false);
  const src = obtenerFuentesFoto(persona)[0];
  return (
    <span className="as-avatar">
      {src && !fallo ? (
        <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setFallo(true)} />
      ) : (
        obtenerIniciales(persona.nombre)
      )}
    </span>
  );
}

function Grupo({ personas, yo, onRetirar }) {
  return (
    <ul className="as-pool">
      {personas.map((p) => (
        <li key={p.id} className={`as-persona ${p.id === yo ? "yo" : ""}`} title={p.cargo || undefined}>
          <Avatar key={p.foto_url} persona={p} />
          <span className="as-persona-nombre">{p.id === yo ? `${p.nombre} (tú)` : p.nombre}</span>
          {onRetirar && p.id !== yo && (
            <button type="button" className="as-retirar" aria-label={`Retirar a ${p.nombre}`} onClick={() => onRetirar(p)}>
              <FaTimes />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function ListaFaltantes({ titulo, personas, vacio }) {
  return (
    <div className="as-faltan">
      <h3>
        {titulo} <span>{personas.length}</span>
      </h3>
      {personas.length ? (
        <ul>
          {personas.map((p) => (
            <li key={p.empleado_id}>
              <strong>{p.nombre}</strong>
              {p.cargo && <small>{p.cargo}</small>}
            </li>
          ))}
        </ul>
      ) : (
        <p>{vacio}</p>
      )}
    </div>
  );
}

export default function AmigoSecreto() {
  const [estado, setEstado] = useState(null);
  const [faltantes, setFaltantes] = useState(null);
  const [errorCarga, setErrorCarga] = useState("");
  const [errorAccion, setErrorAccion] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [escogiendo, setEscogiendo] = useState(false);
  const [oculto, setOculto] = useState(false);

  const turno = useRef(0);
  const ultimoAplicado = useRef(0);
  const montado = useRef(true);
  const temporizador = useRef(null);

  const cargar = useCallback(async () => {
    const miTurno = ++turno.current;
    // Solo se ignora lo más viejo que lo ya mostrado: si entra mucha gente seguida, la sala igual avanza
    const vigente = () => montado.current && miTurno >= ultimoAplicado.current;
    try {
      let nuevo = await obtenerEstadoSala();
      if (!vigente()) return;

      // Entrar al módulo con la puerta abierta = entrar a la sala
      const estaDentro = nuevo.participantes.some((p) => p.id === nuevo.yo);
      if (nuevo.sala?.estado === "abierta" && !estaDentro && !sessionStorage.getItem(claveEntrada(nuevo))) {
        await entrarSala();
        nuevo = await obtenerEstadoSala();
        if (nuevo.sala) sessionStorage.setItem(claveEntrada(nuevo), "1");
        if (!vigente()) return;
      }

      ultimoAplicado.current = miTurno;
      setEstado(nuevo);
      setErrorCarga("");
      if (nuevo.es_superadmin) {
        const lista = await obtenerFaltantes();
        if (vigente()) setFaltantes(lista);
      }
    } catch (error) {
      if (vigente()) setErrorCarga(error.message);
    }
  }, []);

  const recargarPronto = useCallback(() => {
    if (temporizador.current) return;
    temporizador.current = setTimeout(() => {
      temporizador.current = null;
      cargar();
    }, AGRUPAR_CAMBIOS_MS);
  }, [cargar]);

  const vivo = useSupabaseRealtime(TABLAS_AMIGO_SECRETO, recargarPronto, { onReconectar: recargarPronto });

  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
      clearTimeout(temporizador.current);
      temporizador.current = null;
    };
  }, []);

  // Carga al abrir y otra vez cuando el canal queda en vivo (por si alguien entró en ese intervalo).
  // Sin tiempo real, la sala se consulta cada pocos segundos.
  useEffect(() => {
    recargarPronto();
    if (vivo === "en_vivo") return undefined;
    const t = setInterval(cargar, SONDEO_SIN_VIVO_MS);
    return () => clearInterval(t);
  }, [vivo, cargar, recargarPronto]);

  const ejecutar = async (accion) => {
    setOcupado(true);
    setErrorAccion("");
    try {
      await accion();
    } catch (error) {
      setErrorAccion(error.message);
    }
    await cargar();
    if (montado.current) setOcupado(false);
  };

  const escoger = async () => {
    setEscogiendo(true);
    setOculto(false);
    await ejecutar(() =>
      Promise.all([revelarAmigo(), new Promise((listo) => setTimeout(listo, ESPERA_SORTEO_MS))])
    );
    if (montado.current) setEscogiendo(false);
  };

  // Se alterna arriba / abajo del botón: así queda siempre al medio y nadie cambia de lugar al entrar otro
  const [arriba, abajo] = useMemo(() => {
    const lista = estado?.participantes || [];
    return [lista.filter((_, i) => i % 2 === 0), lista.filter((_, i) => i % 2 === 1)];
  }, [estado]);

  if (!estado) {
    return (
      <div className="hco-scope hco-amigo-secreto">
        <main className="as-pagina">
          <div className="as-aviso-carga">
            {errorCarga ? (
              <>
                <p role="alert">{errorCarga}</p>
                <button type="button" className="as-btn" onClick={cargar}>
                  <FaRedo /> Reintentar
                </button>
              </>
            ) : (
              <p>Entrando a la sala…</p>
            )}
          </div>
        </main>
      </div>
    );
  }

  const { sala, participantes, yo, minimo, es_superadmin: esSuperAdmin, mi_amigo: miAmigo } = estado;
  const abierta = sala?.estado === "abierta";
  const cerrada = sala?.estado === "cerrada";
  const dentro = participantes.some((p) => p.id === yo);
  const total = participantes.length;
  const verAmigo = miAmigo && !escogiendo;

  const retirar = (persona) => {
    if (window.confirm(`¿Retirar a ${persona.nombre} de la sala?`)) ejecutar(() => salirSala(persona.id));
  };
  const cerrar = () => {
    if (window.confirm(`¿Cerrar la puerta con ${total} participantes? Nadie más podrá entrar al sorteo.`)) ejecutar(cerrarPuerta);
  };
  const reabrir = () => {
    if (window.confirm("¿Reabrir la puerta? Se descarta el sorteo actual y se sortea otra vez al cerrar.")) ejecutar(reabrirPuerta);
  };
  const nuevaSala = () => {
    if (window.confirm("¿Empezar un sorteo nuevo? La sala actual se archiva y sus participantes ya no podrán ver su resultado.")) {
      ejecutar(abrirSalaNueva);
    }
  };

  let mensaje;
  if (!sala) mensaje = "Todavía no hay una sala abierta.";
  else if (abierta) mensaje = dentro ? "Ya estás en la sala. El botón se activa cuando el superadministrador cierre la puerta." : "Estás fuera de la sala.";
  else if (!dentro) mensaje = "La puerta ya está cerrada y no estás en este sorteo.";
  else mensaje = verAmigo ? "Guarda el secreto. Puedes volver a verlo cuando quieras." : "La puerta está cerrada. ¡Ya puedes escoger!";

  return (
    <div className="hco-scope hco-amigo-secreto">
      <main className="as-pagina">
        <header className="as-cabecera">
          <div>
            <h1>Amigo Secreto</h1>
            <p>{mensaje}</p>
          </div>
          <div className="as-cabecera-datos">
            <span className={`as-puerta ${cerrada ? "cerrada" : ""}`}>
              {abierta ? <FaDoorOpen /> : <FaDoorClosed />}
              {abierta ? "Puerta abierta" : cerrada ? "Puerta cerrada" : "Sin sala"}
            </span>
            <IndicadorEnVivo estado={vivo} />
          </div>
        </header>

        {(errorAccion || errorCarga) && (
          <p className="as-error" role="alert">
            {errorAccion || errorCarga}
          </p>
        )}

        <section className="as-sala" aria-label="Sala del sorteo">
          <p className="as-total" aria-live="polite">
            <FaUsers /> <strong>{total}</strong> {total === 1 ? "persona en la sala" : "personas en la sala"}
          </p>

          <Grupo personas={arriba} yo={yo} onRetirar={esSuperAdmin && abierta && !ocupado ? retirar : null} />

          <div className="as-centro">
            {verAmigo ? (
              <div className="as-resultado" aria-live="polite">
                <span>Tu amigo secreto es</span>
                {oculto ? (
                  <strong className="as-resultado-oculto">• • • • •</strong>
                ) : (
                  <>
                    <Avatar key={miAmigo.id} persona={miAmigo} />
                    <strong>{miAmigo.nombre}</strong>
                    {miAmigo.cargo && <small>{miAmigo.cargo}</small>}
                  </>
                )}
                <button type="button" className="as-btn claro" onClick={() => setOculto((v) => !v)}>
                  {oculto ? <FaEye /> : <FaEyeSlash />} {oculto ? "Mostrar" : "Ocultar"}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className={`as-escoger ${escogiendo ? "girando" : ""}`}
                disabled={!cerrada || !dentro || ocupado}
                onClick={escoger}
              >
                {cerrada && dentro ? <FaGift /> : <FaLock />}
                <span>{escogiendo ? "Escogiendo…" : "Escoger amigo secreto"}</span>
              </button>
            )}
          </div>

          <Grupo personas={abajo} yo={yo} onRetirar={esSuperAdmin && abierta && !ocupado ? retirar : null} />

          {abierta &&
            (dentro ? (
              <button type="button" className="as-btn claro" disabled={ocupado} onClick={() => ejecutar(() => salirSala())}>
                <FaSignOutAlt /> No participar
              </button>
            ) : (
              <button type="button" className="as-btn" disabled={ocupado} onClick={() => ejecutar(entrarSala)}>
                <FaDoorOpen /> Entrar a la sala
              </button>
            ))}
        </section>

        {esSuperAdmin && (
          <section className="as-admin" aria-label="Panel del superadministrador">
            <div className="as-admin-cabecera">
              <div>
                <h2>Panel del superadministrador</h2>
                <p>
                  {cerrada
                    ? `${sala.revelados} de ${total} ya escogieron. Aquí no se muestra quién le tocó a quién.`
                    : `Se necesitan al menos ${minimo} participantes para cerrar la puerta.`}
                </p>
              </div>
              <div className="as-admin-acciones">
                {abierta && (
                  <button type="button" className="as-btn" disabled={ocupado || total < minimo} onClick={cerrar}>
                    <FaDoorClosed /> Cerrar la puerta
                  </button>
                )}
                {cerrada && sala.revelados === 0 && (
                  <button type="button" className="as-btn claro" disabled={ocupado} onClick={reabrir}>
                    <FaDoorOpen /> Reabrir la puerta
                  </button>
                )}
                {!abierta && (
                  <button type="button" className="as-btn claro" disabled={ocupado} onClick={nuevaSala}>
                    <FaRedo /> Nuevo sorteo
                  </button>
                )}
              </div>
            </div>
            {faltantes && sala && (
              <div className="as-faltan-grid">
                {cerrada && (
                  <ListaFaltantes
                    titulo="Faltan escoger"
                    personas={faltantes.filter((f) => f.falta === "escoger")}
                    vacio="Todos ya tienen su amigo secreto."
                  />
                )}
                <ListaFaltantes
                  titulo={cerrada ? "No entraron" : "Faltan entrar"}
                  personas={faltantes.filter((f) => f.falta === "entrar")}
                  vacio="Todo el personal activo está en la sala."
                />
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
