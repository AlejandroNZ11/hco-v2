// Sala "Encuentro" del Almacén 3D: cada persona que entra camina con su personaje y ve a las demás
// en tiempo real.
//
// Usa Supabase Realtime sin tablas:
//   · presence  → quién está en la sala (nombre, uniforme…); se va solo al cerrar la pestaña o perder conexión
//   · broadcast → posición, pose y saludos (~10 veces por segundo mientras se mueve, 1 por segundo quieto)
//
// Robustez:
//   · id por pestaña (la misma persona en dos pestañas son dos personajes)
//   · reconexión automática con espera creciente si el canal falla o se cierra
//   · al volver a la pestaña o recuperar internet se reconecta enseguida
//   · los que dejan de mandar posición por un rato se ocultan (y se borran al salir de presence)
import { supabase } from '../../config/supabaseClient';

const CANAL = 'almacen3d-encuentro';
const ENVIO_MS = 100; // ritmo máximo de envío de posición
const LATIDO_MS = 1000; // quieto: igual se manda la posición cada segundo
const ESPERAS = [1000, 2000, 4000, 8000, 15000];
const ESPERA_UNION_MS = 5000; // si unirse al canal tarda más, se reintenta

const idPestana = () => {
  try {
    let id = sessionStorage.getItem('almacen3d.encuentro.id');
    if (!id) {
      id = (crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`).slice(0, 12);
      sessionStorage.setItem('almacen3d.encuentro.id', id);
    }
    return id;
  } catch {
    return Math.random().toString(36).slice(2, 14);
  }
};

const redondear = (v, d = 100) => Math.round(v * d) / d;

// Cierre de un canal, compartido entre salas: el tópico es el mismo para todos y supabase.channel()
// devuelve el canal viejo si sigue en la lista del cliente (y ya no deja agregarle oyentes).
let liberando = Promise.resolve();
const soltar = (c) => {
  const p = (async () => {
    try {
      await c.untrack();
    } catch {
      // sin conexión: presence lo saca solo
    }
    try {
      await supabase.removeChannel(c);
    } catch {
      // se limpia abajo
    }
    if (supabase.getChannels().includes(c)) supabase.realtime._remove?.(c);
  })();
  liberando = Promise.all([liberando, p]).then(() => {});
  return p;
};

/**
 * crearSala({ perfil, onEstado, onPresencia, onPosicion, onSaludo })
 *  perfil: { nombre, uniforme, mujer, etiqueta }
 *  onEstado(estado): 'conectando' | 'conectado' | 'reconectando' | 'error'
 *  onPresencia(lista): [{ id, nombre, uniforme, mujer, etiqueta, desde }] (sin uno mismo)
 *  onPosicion(id, { x, y, z, yaw, vel, ag, aire }) · onSaludo(id) · onGolpe(id, { mano, a, aMi })
 * Devuelve { id, enviar(pose), saludar(), golpear(mano, a), salir() }.
 */
export const crearSala = ({ perfil, onEstado, onPresencia, onPosicion, onSaludo, onGolpe }) => {
  const id = idPestana();
  const yo = { id, ...perfil, desde: Date.now() };
  let canal = null;
  let cerrada = false;
  let intento = 0;
  let timerRe = null;
  let ultimoEnvio = 0;
  let ultimaPose = null;
  let pendiente = null;
  let timerEnvio = null;

  const estado = (e) => !cerrada && onEstado?.(e);

  const publicarPresencia = () => {
    if (!canal) return;
    const st = canal.presenceState();
    const lista = [];
    Object.entries(st).forEach(([clave, metas]) => {
      if (clave === id || !metas?.length) return;
      const m = metas[metas.length - 1];
      lista.push({ id: clave, nombre: m.nombre || 'Sin nombre', uniforme: m.uniforme, mujer: !!m.mujer, etiqueta: m.etiqueta || '', desde: m.desde || 0 });
    });
    lista.sort((a, b) => a.desde - b.desde);
    onPresencia?.(lista);
  };

  const programarReconexion = () => {
    if (cerrada || timerRe) return;
    estado('reconectando');
    const espera = ESPERAS[Math.min(intento, ESPERAS.length - 1)];
    intento += 1;
    timerRe = setTimeout(() => {
      timerRe = null;
      conectar();
    }, espera);
  };

  const cerrarCanal = () => {
    if (!canal) return liberando;
    const c = canal;
    canal = null;
    return soltar(c);
  };

  async function conectar() {
    if (cerrada) return;
    await cerrarCanal();
    // otra sala anterior (salir y volver a entrar rápido, o React montando dos veces) todavía
    // puede estar cerrando el mismo tópico: se espera y, si quedó algo, se suelta
    await liberando;
    const viejos = supabase.getChannels().filter((x) => x.topic === `realtime:${CANAL}`);
    if (viejos.length) await Promise.all(viejos.map(soltar));
    if (cerrada) return;
    estado(intento ? 'reconectando' : 'conectando');
    try {
      await supabase.auth.getSession(); // refresca el token si venció
      await supabase.realtime.setAuth();
    } catch {
      // sin sesión de Supabase igual funciona con la clave pública
    }
    if (cerrada || canal) return; // otra llamada ya conectó
    const c = supabase.channel(CANAL, { config: { presence: { key: id }, broadcast: { self: false, ack: false } } });
    canal = c;
    try {
      armar(c);
    } catch {
      // el cliente devolvió un canal que no se pudo preparar: se suelta y se reintenta
      canal = null;
      soltar(c);
      programarReconexion();
    }
  }

  function armar(c) {
    c.on('presence', { event: 'sync' }, () => c === canal && publicarPresencia())
      // alguien nuevo: que nos vea enseguida donde estamos (aunque estemos quietos)
      .on('presence', { event: 'join' }, ({ key }) => {
        if (c === canal && key !== id && ultimaPose) mandar(ultimaPose, true);
      })
      .on('broadcast', { event: 'pos' }, ({ payload }) => {
        if (c !== canal || !payload?.id || payload.id === id) return;
        onPosicion?.(payload.id, payload);
      })
      .on('broadcast', { event: 'saludo' }, ({ payload }) => {
        if (c !== canal || !payload?.id || payload.id === id) return;
        onSaludo?.(payload.id);
      })
      .on('broadcast', { event: 'golpe' }, ({ payload }) => {
        if (c !== canal || !payload?.id || payload.id === id) return;
        onGolpe?.(payload.id, { mano: payload.mano ? 1 : 0, a: payload.a || null, aMi: payload.a === id });
      })
      .subscribe(async (status) => {
        if (c !== canal || cerrada) return;
        if (status === 'SUBSCRIBED') {
          intento = 0;
          try {
            await c.track(yo);
          } catch {
            // se reintenta en la próxima reconexión
          }
          estado('conectado');
          publicarPresencia();
          if (ultimaPose) mandar(ultimaPose, true); // que los demás nos vean enseguida
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          programarReconexion();
        }
      }, ESPERA_UNION_MS);
  }

  const mandar = (pose, forzar = false) => {
    if (!canal || cerrada) return;
    ultimoEnvio = performance.now();
    canal.send({
      type: 'broadcast',
      event: 'pos',
      payload: {
        id,
        x: redondear(pose.x), y: redondear(pose.y), z: redondear(pose.z),
        yaw: redondear(pose.yaw, 1000),
        vel: redondear(pose.vel, 10), ag: redondear(pose.ag, 10), aire: !!pose.aire,
        f: forzar ? 1 : 0,
      },
    }).catch(() => {});
  };

  // Manda la pose con un tope de ENVIO_MS; si nada cambió, solo un latido por segundo.
  const enviar = (pose) => {
    const ahora = performance.now();
    const cambio = !ultimaPose
      || Math.abs(pose.x - ultimaPose.x) > 0.01 || Math.abs(pose.z - ultimaPose.z) > 0.01
      || Math.abs(pose.y - ultimaPose.y) > 0.01 || Math.abs(pose.yaw - ultimaPose.yaw) > 0.01
      || Math.abs(pose.ag - ultimaPose.ag) > 0.05 || pose.aire !== ultimaPose.aire
      || (pose.vel > 0.05) !== (ultimaPose.vel > 0.05);
    ultimaPose = { ...pose };
    if (!cambio && ahora - ultimoEnvio < LATIDO_MS) return;
    const falta = ENVIO_MS - (ahora - ultimoEnvio);
    if (falta <= 0) {
      mandar(pose);
      return;
    }
    pendiente = pose;
    if (!timerEnvio) {
      timerEnvio = setTimeout(() => {
        timerEnvio = null;
        if (pendiente) mandar(pendiente);
        pendiente = null;
      }, falta);
    }
  };

  const saludar = () => canal?.send({ type: 'broadcast', event: 'saludo', payload: { id } }).catch(() => {});
  // puñete: mano (0/1) y a quién alcanzó (id o null)
  const golpear = (mano, a) => canal?.send({ type: 'broadcast', event: 'golpe', payload: { id, mano, a } }).catch(() => {});

  // Al volver a la pestaña o recuperar internet: reconectar ya si el canal no está bien
  const revisar = () => {
    if (cerrada || document.visibilityState === 'hidden') return;
    if (!canal || canal.state !== 'joined') {
      clearTimeout(timerRe);
      timerRe = null;
      conectar();
    }
  };
  document.addEventListener('visibilitychange', revisar);
  window.addEventListener('online', revisar);
  // Latido aparte del dibujo: con la pestaña en segundo plano el navegador pausa la animación,
  // pero los demás tienen que seguir viéndonos donde nos quedamos.
  const latido = setInterval(() => {
    if (ultimaPose && performance.now() - ultimoEnvio >= LATIDO_MS) mandar(ultimaPose);
  }, LATIDO_MS);

  conectar();

  return {
    id,
    enviar,
    saludar,
    golpear,
    salir: () => {
      cerrada = true;
      clearInterval(latido);
      clearTimeout(timerRe);
      clearTimeout(timerEnvio);
      document.removeEventListener('visibilitychange', revisar);
      window.removeEventListener('online', revisar);
      cerrarCanal();
    },
  };
};

/** Perfil del usuario con sesión (authUser), con el mismo uniforme que usan los contadores en el 3D. */
export const perfilSesion = () => {
  let u = null;
  try {
    u = JSON.parse(localStorage.getItem('authUser') || sessionStorage.getItem('authUser') || 'null');
  } catch {
    // sesión ilegible: entra como invitado
  }
  const nombre = String(u?.nombre || u?.nombres || u?.nombre_completo || u?.usuario || u?.dni || 'Invitado').trim();
  const tipo = String(u?.tipo || '').trim().toUpperCase();
  const rol = String(u?.rol || u?.role || u?.roles?.nombre || '').toUpperCase().replace(/[\s_-]/g, '');
  let uniforme = 'operario';
  if (tipo !== 'BLUE') {
    if (rol === 'SUPERADMIN') uniforme = 'superadmin';
    else if (rol === 'SUPERVISOR') uniforme = 'supervisor';
    else if (rol === 'ADMIN') uniforme = 'admin';
  }
  const NOMBRE_ROL = { USUARIO: 'Operario', ADMIN: 'Administrativo', SUPERVISOR: 'Supervisor', SUPERADMIN: 'Superadmin' };
  return {
    nombre: nombre.length > 28 ? `${nombre.slice(0, 27)}…` : nombre,
    uniforme,
    mujer: /^(f|mujer)/i.test(String(u?.sexo || '').trim()),
    etiqueta: u?.cargo || u?.cargos?.nombre || NOMBRE_ROL[rol] || '',
  };
};
