// Modo "Encuentro" del Almacén 3D: física del personaje propio, cámara en tercera persona y
// movimiento suave de los demás (interpolación de lo que llega por tiempo real).
import * as THREE from 'three';

export const RADIO = 0.28; // radio del personaje para chocar con racks y columnas
const CELDA = 0.1; // grilla de choques (m): fina para que quepa por la puerta de personas (1 m)
const VEL_CAMINAR = 2.2;
const VEL_CORRER = 5.2;
const VEL_AGACHADO = 1.1;
const GRAVEDAD = 22;
const SALTO = 6.2; // velocidad inicial del salto (~0.9 m)
const RETRASO_MS = 140; // los demás se dibujan un poco en el pasado para moverse sin saltos
const ENTRE_PERSONAS = 0.6; // distancia mínima entre dos personajes (se chocan, no se atraviesan)
export const GOLPE_S = 0.35; // duración del puñete
const ALCANCE_GOLPE = 1.0; // hasta dónde llega el puñete (m)
const EMPUJON = 2.6; // velocidad con la que sale empujado el que recibe el golpe (m/s)

/**
 * Grilla de obstáculos a la altura del cuerpo: el pie de los racks (ubicaciones que empiezan por
 * debajo de 1.2 m; bajo los puentes y túneles no hay, así que se puede pasar), las columnas y los
 * muros de Médicos y Peligrosos (sus puertas quedan libres).
 */
export const crearGrilla = (dims, columnas, limites) => {
  const { x0, x1, z0, z1 } = limites;
  const nx = Math.ceil((x1 - x0) / CELDA) + 1;
  const nz = Math.ceil((z1 - z0) / CELDA) + 1;
  const celdas = new Uint8Array(nx * nz);
  const marcar = (ax, bx, az, bz) => {
    const i0 = Math.max(0, Math.floor((ax - x0) / CELDA));
    const i1 = Math.min(nx - 1, Math.floor((bx - x0) / CELDA));
    const k0 = Math.max(0, Math.floor((az - z0) / CELDA));
    const k1 = Math.min(nz - 1, Math.floor((bz - z0) / CELDA));
    for (let k = k0; k <= k1; k++) for (let i = i0; i <= i1; i++) celdas[k * nx + i] = 1;
  };
  Object.values(dims.cajas || {}).forEach((c) => {
    if (c.y0 > 1.2) return;
    const l = c.l ?? dims.A;
    marcar(c.x - c.f / 2, c.x + c.f / 2, c.z - l / 2, c.z + l / 2);
  });
  (columnas || []).forEach((c) => marcar(c.x0, c.x1, c.z0, c.z1));
  const libre = (x, z) => {
    const i = Math.floor((x - x0) / CELDA);
    const k = Math.floor((z - z0) / CELDA);
    if (i < 0 || k < 0 || i >= nx || k >= nz) return false;
    return !celdas[k * nx + i];
  };
  // el círculo del personaje: centro y 8 puntos del borde
  const cabe = (x, z) => {
    if (!libre(x, z)) return false;
    for (let a = 0; a < 8; a++) {
      const t = (a * Math.PI) / 4;
      if (!libre(x + Math.cos(t) * RADIO, z + Math.sin(t) * RADIO)) return false;
    }
    return true;
  };
  return { cabe, limites };
};

/** Busca el punto libre más cercano (para aparecer sin quedar dentro de un rack). */
export const puntoLibre = (grilla, x, z) => {
  if (!grilla || grilla.cabe(x, z)) return { x, z };
  for (let r = 0.4; r < 12; r += 0.4) {
    for (let a = 0; a < 16; a++) {
      const t = (a * Math.PI) / 8;
      const px = x + Math.cos(t) * r;
      const pz = z + Math.sin(t) * r;
      if (grilla.cabe(px, pz)) return { x: px, z: pz };
    }
  }
  return { x, z };
};

/** Estado inicial del personaje propio. */
export const nuevoEstado = () => ({
  activo: false,
  teclas: new Set(),
  pos: new THREE.Vector3(),
  vy: 0,
  yaw: 0, // hacia dónde mira el personaje
  camYaw: 0, // hacia dónde mira la cámara (arrastrar)
  camPitch: 0.32,
  dist: 4.2,
  ag: 0, // 0 de pie … 1 agachado
  aire: false,
  vel: 0,
  saludo: 0, // segundos que le quedan al saludo
  golpe: 0, // segundos que le quedan al puñete
  mano: 1, // mano del puñete (se alterna)
  empuje: new THREE.Vector3(), // empujón recibido (m/s en x/z), se apaga solo
  golpeado: 0, // segundos de la reacción al golpe
  avatar: null,
  grilla: null,
  remotos: new Map(),
});

const ang = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Los demás personajes visibles (en el piso, no por encima de su cabeza)
const otrosCerca = (e, fn) => {
  e.remotos.forEach((r, id) => {
    const o = r.objeto;
    if (o.visible && Math.abs(o.position.y - e.pos.y) < 1.4) fn(o.position, id, r);
  });
};

// ¿Se puede pasar a (x, z) sin meterse dentro de otra persona? Si ya están encimados
// (por ejemplo al aparecer) se deja moverse siempre que sea para separarse.
const sinPersonas = (e, x, z) => {
  let ok = true;
  otrosCerca(e, (p) => {
    const d = Math.hypot(x - p.x, z - p.z);
    if (d < ENTRE_PERSONAS && d < Math.hypot(e.pos.x - p.x, e.pos.z - p.z)) ok = false;
  });
  return ok;
};

// Mueve al personaje (dx, dz) eje por eje, chocando con racks, columnas y personas.
const mover = (e, dx, dz) => {
  const g = e.grilla;
  const dentro = g && !g.cabe(e.pos.x, e.pos.z); // si quedó dentro de algo, que pueda salir
  let movio = 0;
  const px = e.pos.x + dx;
  if ((!g || dentro || g.cabe(px, e.pos.z)) && sinPersonas(e, px, e.pos.z)) {
    movio += Math.abs(dx);
    e.pos.x = px;
  }
  const pz = e.pos.z + dz;
  if ((!g || dentro || g.cabe(e.pos.x, pz)) && sinPersonas(e, e.pos.x, pz)) {
    movio += Math.abs(dz);
    e.pos.z = pz;
  }
  return movio;
};

/**
 * Empieza un puñete (alternando la mano). Devuelve el id de la persona alcanzada (la más cercana
 * delante, a menos de ALCANCE_GOLPE) o null.
 */
export const golpear = (e) => {
  if (e.golpe > GOLPE_S * 0.45) return undefined; // todavía con el brazo estirado
  e.golpe = GOLPE_S;
  e.mano = e.mano ? 0 : 1;
  let blanco = null;
  let mejor = Infinity;
  otrosCerca(e, (p, id) => {
    const dx = p.x - e.pos.x;
    const dz = p.z - e.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > ALCANCE_GOLPE || d >= mejor) return;
    if (Math.abs(ang(Math.atan2(dx, dz) - e.yaw)) > 1.0) return; // tiene que estar delante
    mejor = d;
    blanco = id;
  });
  return blanco;
};

/** Me pegaron desde (x, z): salgo empujado hacia atrás y me echo para atrás un momento. */
export const recibirGolpe = (e, x, z) => {
  let dx = e.pos.x - x;
  let dz = e.pos.z - z;
  const n = Math.hypot(dx, dz) || 1;
  dx /= n;
  dz /= n;
  e.empuje.set(dx * EMPUJON, 0, dz * EMPUJON);
  e.golpeado = 0.4;
};

/** Un paso de física: WASD relativo a la cámara, Shift corre, Ctrl/C se agacha, Espacio salta. */
export const pasoPersonaje = (e, dt) => {
  const t = e.teclas;
  const fx = (t.has('der') ? 1 : 0) - (t.has('izq') ? 1 : 0);
  const fz = (t.has('adelante') ? 1 : 0) - (t.has('atras') ? 1 : 0);
  const quiereAgachar = t.has('agachar') && !e.aire;
  e.ag = THREE.MathUtils.damp(e.ag, quiereAgachar ? 1 : 0, 12, dt);
  let vel = 0;
  if (fx || fz) {
    const n = Math.hypot(fx, fz);
    // adelante = hacia donde mira la cámara
    const dx = (Math.sin(e.camYaw) * fz - Math.cos(e.camYaw) * fx) / n;
    const dz = (Math.cos(e.camYaw) * fz + Math.sin(e.camYaw) * fx) / n;
    vel = e.ag > 0.5 ? VEL_AGACHADO : t.has('correr') ? VEL_CORRER : VEL_CAMINAR;
    const movio = mover(e, dx * vel * dt, dz * vel * dt);
    vel = movio / dt > 0.01 ? vel : 0; // contra la pared (o contra alguien) no "camina en el sitio"
    // el personaje gira suave hacia donde camina
    const objetivo = Math.atan2(dx, dz);
    e.yaw += ang(objetivo - e.yaw) * Math.min(1, dt * 12);
  }
  // empujón por un golpe: se frena rápido
  if (e.empuje.lengthSq() > 0.0004) {
    mover(e, e.empuje.x * dt, e.empuje.z * dt);
    e.empuje.multiplyScalar(Math.exp(-dt * 7));
  } else e.empuje.set(0, 0, 0);
  e.golpe = Math.max(0, e.golpe - dt);
  e.golpeado = Math.max(0, e.golpeado - dt);
  e.vel = vel;
  // salto y gravedad
  if (t.has('saltar') && !e.aire && e.ag < 0.5) {
    e.vy = SALTO;
    e.aire = true;
  }
  if (e.aire || e.pos.y > 0) {
    e.vy -= GRAVEDAD * dt;
    e.pos.y += e.vy * dt;
    if (e.pos.y <= 0) {
      e.pos.y = 0;
      e.vy = 0;
      e.aire = false;
    }
  }
  const L = e.grilla?.limites;
  if (L) {
    e.pos.x = THREE.MathUtils.clamp(e.pos.x, L.x0 + 0.5, L.x1 - 0.5);
    e.pos.z = THREE.MathUtils.clamp(e.pos.z, L.z0 + 0.5, L.z1 - 0.5);
  }
  e.saludo = Math.max(0, e.saludo - dt);
};

const objetivoCam = new THREE.Vector3();
const mira = new THREE.Vector3();
/** Cámara detrás del personaje, siguiendo con suavidad. */
export const camaraTerceraPersona = (e, camera, dt, primera = false) => {
  const altoCabeza = 1.55 - 0.55 * e.ag;
  mira.set(e.pos.x, e.pos.y + altoCabeza, e.pos.z);
  const d = e.dist;
  const cp = Math.cos(e.camPitch);
  objetivoCam.set(
    mira.x - Math.sin(e.camYaw) * cp * d,
    mira.y + Math.sin(e.camPitch) * d,
    mira.z - Math.cos(e.camYaw) * cp * d,
  );
  objetivoCam.y = Math.max(objetivoCam.y, 0.3);
  if (primera) camera.position.copy(objetivoCam);
  else camera.position.lerp(objetivoCam, 1 - Math.exp(-dt * 14));
  camera.lookAt(mira);
};

/** Guarda una pose recibida (con la hora local de llegada) para interpolar. */
export const recibirPose = (r, p) => {
  const ahora = performance.now();
  r.poses.push({ t: ahora, x: p.x, y: p.y, z: p.z, yaw: p.yaw, vel: p.vel || 0, ag: p.ag || 0, aire: !!p.aire });
  if (r.poses.length > 30) r.poses.splice(0, r.poses.length - 30);
  r.ultima = ahora;
  // primera pose o teletransporte (> 6 m): sin deslizar por el almacén
  if (r.poses.length === 1 || Math.hypot(p.x - r.objeto.position.x, p.z - r.objeto.position.z) > 6) {
    r.poses = [r.poses[r.poses.length - 1]];
    r.objeto.position.set(p.x, p.y, p.z);
    r.objeto.rotation.y = p.yaw;
  }
};

/** Pose de un remoto en (ahora - RETRASO): interpolada entre las dos que la rodean. */
export const poseRemota = (r) => {
  const t = performance.now() - RETRASO_MS;
  const P = r.poses;
  if (!P.length) return null;
  if (t <= P[0].t) return P[0];
  for (let i = P.length - 1; i > 0; i--) {
    const a = P[i - 1];
    const b = P[i];
    if (t >= a.t && t <= b.t) {
      const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
      return {
        x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k,
        yaw: a.yaw + ang(b.yaw - a.yaw) * k,
        vel: b.vel, ag: a.ag + (b.ag - a.ag) * k, aire: b.aire,
      };
    }
  }
  return P[P.length - 1]; // sin datos nuevos: se queda en la última
};
