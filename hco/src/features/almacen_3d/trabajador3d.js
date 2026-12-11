import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clone as clonarConEsqueleto } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// Trabajadores del Almacén 3D (actividad Cíclico).
//
// 1) Modelo procedural (siempre disponible): se arma con piezas y se junta en pocas mallas por
//    material. Tiene la parte de arriba separada (pivote en la cintura) para que "respire".
// 2) Modelo .glb real (opcional): si existe public/modelos/trabajadores/modelos.json con el archivo
//    de ese uniforme, se carga con GLTFLoader, se reproduce su animación "Idle" y reemplaza al
//    procedural. Ver public/modelos/trabajadores/LEEME.md.
//
// Uniformes según el tipo y rol del empleado (ver uniformeDe en ContadoresCiclico):
// - operario   (blue · USUARIO):     polo rojo con cinta, pantalón negro con 2 cintas por pierna.
// - admin      (white · ADMIN):      polo plomo con cinta, jean azul.
// - supervisor (white · SUPERVISOR): polera blanca + chaleco azul marino abierto en V, con cinta
//                                     partida por el cierre, bolsillos y logo; jean oscuro.
// - superadmin (white · SUPERADMIN): polo blanco con cinta, jean azul (igual al del supervisor), botines grises.
// Mide ~1.75 m y mira hacia +Z.

export const UNIFORMES = {
  operario: { polo: '#c8161d', poloOsc: '#9e1117', pantalon: '#16181d', zapato: '#0b0c0f', logo: '#ffffff', cintasPierna: true, etiqueta: '#fca5a5' },
  admin: { polo: '#4a4e57', poloOsc: '#363940', pantalon: '#5f82b0', zapato: '#0b0c0f', logo: '#f1f5f9', etiqueta: '#cbd5e1' },
  supervisor: { polo: '#f3f3f1', poloOsc: '#dcddd9', pantalon: '#2f4b73', zapato: '#0b0c0f', logo: '#ffffff', chaleco: '#17233a', polera: true, etiqueta: '#93c5fd' },
  superadmin: { polo: '#f6f6f4', poloOsc: '#d9dad6', pantalon: '#2f4b73', zapato: '#5d6168', logo: '#1e293b', botin: true, etiqueta: '#ffffff' },
};

const PIVOTE = 0.95; // cintura: de aquí para arriba se mueve con la respiración
const PZ = 0.62;
const CADERA_Y = 0.94; // pivote de las piernas (avatar articulado)
const HOMBRO_Y = 1.45; // pivote de los brazos // el torso es un cilindro aplastado en Z (de frente es más ancho que de costado)

// campana suave: 1 en d=0, 0 desde |d| >= w
const suave = (d, w) => (Math.abs(d) < w ? 0.5 * (1 + Math.cos((Math.PI * d) / w)) : 0);

// Sombra de contacto: mancha difusa bajo los pies (más barato que activar sombras en todo el almacén)
let lienzoSombra = null;
const sombraContacto = () => {
  if (!lienzoSombra) {
    lienzoSombra = document.createElement('canvas');
    lienzoSombra.width = lienzoSombra.height = 128;
    const g = lienzoSombra.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(15,23,42,0.6)');
    gr.addColorStop(0.35, 'rgba(15,23,42,0.35)');
    gr.addColorStop(1, 'rgba(15,23,42,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
  }
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(0.95, 0.8),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(lienzoSombra), transparent: true, depthWrite: false }),
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.006;
  m.renderOrder = 1;
  m.raycast = () => {}; // no cuenta para el hover
  return m;
};

/**
 * Crea un trabajador.
 * @param {{ mujer?: boolean, uniforme?: keyof UNIFORMES, env?: THREE.Texture|null }} op
 *   env = mapa de entorno (PMREM) para que casco y cintas reflectivas tengan brillo real.
 */
// articulado: piernas y brazos en grupos propios (para caminar, correr, agacharse y saltar en el modo Encuentro)
export const crearTrabajador = ({ mujer = false, uniforme = 'operario', env = null, articulado = false } = {}) => {
  const u = UNIFORMES[uniforme] || UNIFORMES.operario;
  const materiales = [];
  const mat = (color, extra = {}, intensidadEnv = 0.35) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.82, envMap: env, envMapIntensity: intensidadEnv, ...extra });
    materiales.push(m);
    return m;
  };
  const oscuro = (c, k) => new THREE.Color(c).multiplyScalar(k);

  const polo = mat(u.polo, { roughness: 0.88 });
  const poloOsc = mat(u.poloOsc, { roughness: 0.88 });
  const pantalon = mat(u.pantalon, { roughness: 0.92 });
  const costura = mat(oscuro(u.pantalon, 0.68), { roughness: 0.92 });
  const zapato = mat(u.zapato, { roughness: 0.38 }, 0.7);
  const suela = mat('#141414', { roughness: 0.75 });
  const piel = mat('#b07448', { roughness: 0.62 }, 0.25);
  const labio = mat(mujer ? '#94403f' : '#7a3b2e', { roughness: 0.5 });
  const pelo = mat('#120e0b', { roughness: 0.55 }, 0.4);
  const casco = mat('#f5f6f8', { roughness: 0.22 }, 1.0);
  const amarillo = mat('#d4f53c', { emissive: '#a3e635', emissiveIntensity: 0.35, roughness: 0.3 }, 0.8);
  const plata = mat('#d0d3d8', { metalness: env ? 0.75 : 0.35, roughness: 0.22 }, 1.4);
  const ojoBlanco = mat('#f1ece4', { roughness: 0.3 });
  const ojo = mat('#1b1410', { roughness: 0.2 }, 0.8);
  const logo = mat(u.logo, { roughness: 0.5 });
  const logoRojo = mat('#e11d2a', { roughness: 0.5 });
  const logoCasco = mat('#475569', { roughness: 0.5 });
  const chaleco = u.chaleco ? mat(u.chaleco, { roughness: 0.93, side: THREE.DoubleSide }, 0.25) : null;
  const chalecoOsc = u.chaleco ? mat(oscuro(u.chaleco, 0.62), { roughness: 0.93 }, 0.25) : null;
  const bolsillo = u.chaleco ? mat(oscuro(u.chaleco, 1.45), { roughness: 0.93 }, 0.25) : null;
  const ribete = u.chaleco ? mat(oscuro(u.chaleco, 0.78), { roughness: 0.8 }, 0.25) : null;

  const base = []; // pies, piernas y cadera (quietos)
  const sup = []; // torso, brazos y cabeza (respiran)
  const piernas = { '-1': [], 1: [] }; // solo si articulado
  const brazos = { '-1': [], 1: [] };
  let destino = base;
  const pieza = (geo, m, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x, y, z);
    o.rotation.set(rx, ry, rz);
    destino.push(o);
    return o;
  };
  // cinta reflectiva: amarillo arriba y abajo, plata al medio (un aro alrededor de un cilindro)
  // (con `liso` se usa un solo material: bastas de pantalón y polo)
  const cinta = (r, y, alto, x = 0, z = 0, sx = 1, sz = 1, liso = null) => {
    const t = alto / 3;
    [[liso || amarillo, y + t], [liso || plata, y], [liso || amarillo, y - t]].forEach(([m, yy]) => {
      const o = pieza(new THREE.CylinderGeometry(r, r, t, 24, 1, true), m, x, yy, z);
      o.scale.set(sx, 1, sz);
      o.material.side = THREE.DoubleSide;
    });
  };

  const hombro = mujer ? 0.19 : 0.215; // medio ancho de hombros
  const cadera = mujer ? 0.17 : 0.155;
  const xPierna = mujer ? 0.09 : 0.095;
  const rPierna = u.cintasPierna ? 0.075 : 0.072; // el jean es un poco más ceñido
  // torso: de y=0.9 (radio cadera+0.02) a y=1.5 (radio hombro-0.01)
  const rTorso = (y) => {
    const t = Math.min(1, Math.max(0, (y - 0.9) / 0.6));
    return cadera + 0.02 + t * (hombro - 0.01 - cadera - 0.02);
  };
  // radio del cuerpo con el busto (mujer); th = ángulo desde el frente (0) hacia la espalda (π)
  const rCuerpo = (y, th) => rTorso(y) + (mujer ? 0.03 * suave(y - 1.31, 0.12) * suave(th - 0.37, 0.55) : 0);
  const frente = (x, y, extra = 0) => PZ * Math.sqrt(Math.max(0, (rTorso(y) + extra) ** 2 - x * x)) + 0.004;

  // ---------------- piernas y pies ----------------
  [-xPierna, xPierna].forEach((x) => {
    if (articulado) destino = piernas[Math.sign(x)];
    pieza(new THREE.BoxGeometry(0.135, 0.025, 0.285), suela, x, 0.0125, 0.035);
    pieza(new THREE.BoxGeometry(0.128, u.botin ? 0.1 : 0.075, 0.25), zapato, x, u.botin ? 0.075 : 0.06, 0.03);
    pieza(new THREE.SphereGeometry(0.066, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), zapato, x, 0.06, 0.12).scale.set(1, 0.8, 1.05);
    if (u.botin) pieza(new THREE.CylinderGeometry(0.073, 0.073, 0.07, 16), zapato, x, 0.15, 0);
    pieza(new THREE.CylinderGeometry(rPierna - 0.002, rPierna - 0.008, 0.86, 20), pantalon, x, 0.51, 0);
    if (u.cintasPierna) {
      cinta(0.074, 0.2, 0.05, x);
      cinta(0.076, 0.3, 0.05, x);
    } else {
      pieza(new THREE.BoxGeometry(0.006, 0.84, 0.012), costura, x + Math.sign(x) * (rPierna - 0.004), 0.51, 0);
      cinta(rPierna - 0.005, 0.11, 0.025, x, 0, 1, 1, costura); // basta del jean
    }
  });
  destino = base;
  pieza(new THREE.CylinderGeometry(cadera, cadera - 0.004, 0.14, 24), pantalon, 0, 0.94, 0).scale.set(1, 1, 0.68);

  // ---------------- torso ----------------
  destino = sup;
  pieza(new THREE.CylinderGeometry(hombro - 0.01, cadera + 0.02, 0.6, 32), polo, 0, 1.2, 0).scale.set(1, 1, PZ);
  pieza(new THREE.SphereGeometry(hombro - 0.01, 32, 10, 0, Math.PI * 2, 0, Math.PI / 2), polo, 0, 1.5, 0).scale.set(1, 0.32, PZ);
  if (mujer) [-0.07, 0.07].forEach((x) => pieza(new THREE.SphereGeometry(0.06, 16, 12), polo, x, 1.31, 0.062).scale.set(1, 0.8, 0.5));
  cinta(cadera + 0.023, 0.91, 0.02, 0, 0, 1, PZ + 0.02, poloOsc); // basta

  if (u.polera) {
    pieza(new THREE.TorusGeometry(0.07, 0.013, 8, 24), poloOsc, 0, 1.535, 0.005, Math.PI / 2); // cuello redondo
  } else {
    // polo: cinta reflectiva en el pecho, cuello camisero, botones y logo
    cinta(hombro - 0.005, 1.17, 0.06, 0, 0, 1.01, PZ + 0.02);
    pieza(new THREE.TorusGeometry(0.068, 0.022, 8, 20), poloOsc, 0, 1.53, 0.01, Math.PI / 2);
    pieza(new THREE.BoxGeometry(0.045, 0.13, 0.01), poloOsc, 0, 1.45, frente(0, 1.45) - 0.002);
    [1.48, 1.43].forEach((y) => pieza(new THREE.SphereGeometry(0.007, 8, 6), poloOsc, 0, y, frente(0, y) + 0.004));
    const xl = 0.085;
    const yl = 1.38;
    pieza(new THREE.BoxGeometry(0.07, 0.018, 0.006), logo, xl - 0.01, yl, frente(xl, yl));
    pieza(new THREE.BoxGeometry(0.018, 0.018, 0.006), logoRojo, xl + 0.035, yl, frente(xl + 0.035, yl));
  }

  if (chaleco) armarChaleco();

  // ---------------- brazos ----------------
  [-1, 1].forEach((s) => {
    if (articulado) destino = brazos[s];
    const xh = s * (hombro + 0.012);
    pieza(new THREE.CylinderGeometry(0.07, 0.066, 0.21, 20), polo, xh + s * 0.012, 1.4, 0, 0, 0, s * 0.12);
    pieza(new THREE.TorusGeometry(0.065, 0.008, 6, 20), poloOsc, xh + s * 0.025, 1.295, 0, Math.PI / 2, s * 0.12, 0);
    pieza(new THREE.CapsuleGeometry(0.043, 0.2, 6, 14), piel, xh + s * 0.03, 1.18, 0.005, 0, 0, s * 0.05); // brazo
    pieza(new THREE.CapsuleGeometry(0.039, 0.21, 6, 14), piel, xh + s * 0.042, 0.97, 0.02, -0.08, 0, s * 0.03); // antebrazo
    pieza(new THREE.SphereGeometry(0.046, 14, 12), piel, xh + s * 0.047, 0.8, 0.03).scale.set(0.72, 1.3, 0.55); // mano
    pieza(new THREE.CapsuleGeometry(0.013, 0.035, 4, 8), piel, xh + s * 0.035, 0.81, 0.057, 0.3, 0, -s * 0.3); // pulgar
  });
  destino = sup;

  // ---------------- cabeza ----------------
  pieza(new THREE.CylinderGeometry(0.052, 0.06, 0.09, 16), piel, 0, 1.575, 0);
  pieza(new THREE.SphereGeometry(0.105, 28, 22), piel, 0, 1.7, 0.005).scale.set(mujer ? 0.88 : 0.93, 1.12, 1);
  pieza(new THREE.SphereGeometry(0.083, 22, 16), piel, 0, 1.655, 0.022).scale.set(mujer ? 0.92 : 1.02, 0.78, 1); // mandíbula
  [-1, 1].forEach((s) => {
    pieza(new THREE.SphereGeometry(0.022, 10, 8), piel, s * 0.097, 1.69, 0).scale.set(0.5, 1, 0.8); // oreja
    pieza(new THREE.SphereGeometry(0.014, 12, 10), ojoBlanco, s * 0.036, 1.713, 0.09).scale.set(1.15, 0.8, 0.6);
    pieza(new THREE.SphereGeometry(0.0085, 10, 8), ojo, s * 0.036, 1.713, 0.098);
    pieza(new THREE.BoxGeometry(0.036, mujer ? 0.006 : 0.009, 0.01), pelo, s * 0.037, 1.737, 0.097, 0, 0, s * (mujer ? -0.15 : -0.05));
  });
  pieza(new THREE.SphereGeometry(0.017, 12, 10), piel, 0, 1.686, 0.107).scale.set(0.9, 1.25, 0.95); // nariz
  pieza(new THREE.TorusGeometry(0.022, 0.0045, 6, 16, Math.PI), labio, 0, 1.652, 0.099, 0, 0, Math.PI); // sonrisa
  pieza(new THREE.SphereGeometry(0.11, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), pelo, 0, 1.73, -0.008).scale.set(0.96, 0.75, 1.02);
  if (mujer) {
    // cabello largo suelto: cae por la espalda y enmarca la cara a los costados
    pieza(new THREE.SphereGeometry(0.112, 22, 16), pelo, 0, 1.69, -0.025).scale.set(0.98, 1.05, 0.95);
    pieza(new THREE.CylinderGeometry(0.1, 0.125, 0.36, 20), pelo, 0, 1.52, -0.075).scale.set(1, 1, 0.42);
    [-1, 1].forEach((s) => pieza(new THREE.BoxGeometry(0.03, 0.2, 0.07), pelo, s * 0.093, 1.6, 0.02, 0, 0, s * 0.06));
  } else {
    [-1, 1].forEach((s) => pieza(new THREE.BoxGeometry(0.012, 0.04, 0.03), pelo, s * 0.098, 1.705, 0.03)); // patillas
  }
  // casco: copa, nervio central en arco, ala, visera y logo
  pieza(new THREE.SphereGeometry(0.128, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), casco, 0, 1.765, 0).scale.set(1, 0.95, 1.08);
  pieza(new THREE.TorusGeometry(0.128, 0.012, 6, 28, Math.PI), casco, 0, 1.765, 0, 0, Math.PI / 2).scale.set(1.08, 0.95, 1);
  pieza(new THREE.CylinderGeometry(0.142, 0.145, 0.025, 30), casco, 0, 1.77, 0.012).scale.set(1, 1, 1.12);
  pieza(new THREE.BoxGeometry(0.12, 0.025, 0.07), casco, 0, 1.775, 0.16);
  pieza(new THREE.BoxGeometry(0.06, 0.014, 0.005), logoCasco, -0.008, 1.825, 0.136, -0.5);
  pieza(new THREE.BoxGeometry(0.014, 0.014, 0.005), logoRojo, 0.03, 1.825, 0.136, -0.5);

  // ---------------- juntar por material ----------------
  const juntar = (lista, dy = 0) => {
    const grupo = new THREE.Group();
    const porMaterial = new Map();
    lista.forEach((o) => {
      o.updateMatrix();
      const geo = o.geometry.clone().applyMatrix4(o.matrix);
      if (dy) geo.translate(0, dy, 0);
      o.geometry.dispose();
      if (!porMaterial.has(o.material)) porMaterial.set(o.material, []);
      porMaterial.get(o.material).push(geo);
    });
    porMaterial.forEach((geos, material) => {
      grupo.add(new THREE.Mesh(mergeGeometries(geos), material));
      geos.forEach((x) => x.dispose());
    });
    return grupo;
  };
  const f = new THREE.Group();
  const gBase = juntar(base);
  const gSup = juntar(sup, -PIVOTE);
  gSup.position.y = PIVOTE;
  f.userData = { esTrabajador: true, base: gBase, superior: gSup, materiales, fase: Math.random() * Math.PI * 2 };
  if (articulado) {
    // piernas con pivote en la cadera y brazos con pivote en el hombro; todo dentro de "cuerpo"
    // (agacharse lo baja; la sombra queda en el piso)
    const cuerpo = new THREE.Group();
    const art = (lista, y) => {
      const g = juntar(lista, -y);
      g.position.y = y;
      return g;
    };
    const pI = art(piernas[-1], CADERA_Y);
    const pD = art(piernas[1], CADERA_Y);
    const bI = art(brazos[-1], HOMBRO_Y);
    const bD = art(brazos[1], HOMBRO_Y);
    bI.position.y -= PIVOTE;
    bD.position.y -= PIVOTE;
    gSup.add(bI, bD);
    cuerpo.add(gBase, pI, pD, gSup);
    f.add(cuerpo, sombraContacto());
    Object.assign(f.userData, { cuerpo, piernas: [pI, pD], brazos: [bI, bD], paso: 0 });
  } else f.add(gBase, gSup, sombraContacto());
  if (mujer) f.scale.setScalar(0.95);
  return f;

  // Chaleco como en la foto: sin mangas, abierto en V corta arriba del pecho (se ve la polera
  // blanca), sisas amplias, tirantes anchos sobre los hombros, cierre al centro, ribete en todos los
  // bordes, cinta reflectiva partida por el cierre, dos bolsillos bajos con tapa justo bajo la
  // cinta, y bolsillo de pecho con el logo encima al lado izquierdo del que lo viste.
  function armarChaleco() {
    const y0 = 0.885; // basta (cubre la pretina del pantalón)
    const y1 = 1.47; // altura de los hombros
    const yV = 1.34; // fondo de la V (cierre subido casi hasta el pecho)
    const e = 0.014; // holgura sobre la polera
    const sz = PZ + 0.025;
    const gapV = (y) => (y <= yV ? 0 : 0.44 * ((y - yV) / (y1 - yV)) ** 0.8);
    const tope = (th) => y1 - 0.17 * suave(th - 1.62, 0.62); // sisa
    const rV = (y, th) => rCuerpo(y, th) + e;

    // Superficie que envuelve el torso, mitad izquierda y derecha (se unen en la espalda).
    // gap(y) = media abertura al frente en radianes; tope(th) = altura máxima según el ángulo.
    const envolvente = ({ ya, yb, extra = 0, gap = () => 0, top = () => Infinity, nT = 36, nY = 18 }) => {
      const pos = [];
      const uv = [];
      const idx = [];
      const cols = nT + 1;
      const rows = nY + 1;
      const punto = [];
      [-1, 1].forEach((lado, li) => {
        const b0 = li * rows * cols;
        punto[li] = [];
        for (let j = 0; j <= nY; j++) {
          const v = j / nY;
          const yN = ya + v * (yb - ya);
          const g = gap(yN);
          punto[li][j] = [];
          for (let i = 0; i <= nT; i++) {
            const s = i / nT;
            const th = g + s * (Math.PI - g);
            const y = ya + v * (Math.min(yb, top(th)) - ya);
            const r = rV(y, th) + extra;
            const p = new THREE.Vector3(lado * r * Math.sin(th), y, sz * r * Math.cos(th));
            pos.push(p.x, p.y, p.z);
            uv.push(s, v);
            punto[li][j][i] = p;
          }
        }
        for (let j = 0; j < nY; j++) {
          for (let i = 0; i < nT; i++) {
            const a = b0 + j * cols + i;
            const b = a + 1;
            const c = a + cols;
            const d = c + 1;
            if (lado > 0) idx.push(a, b, c, b, d, c);
            else idx.push(a, c, b, b, c, d);
          }
        }
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      return { geo, punto };
    };
    const ribeteDe = (puntos, radio = 0.0065) => {
      const curva = new THREE.CatmullRomCurve3(puntos);
      pieza(new THREE.TubeGeometry(curva, Math.max(8, puntos.length * 2), radio, 6, false), ribete, 0, 0, 0);
    };

    // cuerpo del chaleco + ribetes (borde de la V/cierre + sisa, y basta)
    const cuerpo = envolvente({ ya: y0, yb: y1, gap: gapV, top: tope });
    pieza(cuerpo.geo, chaleco, 0, 0, 0);
    const nY = cuerpo.punto[0].length - 1;
    cuerpo.punto.forEach((filas) => {
      ribeteDe([...filas.map((fila) => fila[0]), ...filas[nY].slice(1)]);
      ribeteDe(filas[0]);
    });

    // tirantes anchos sobre los hombros, uniendo el frente con la espalda
    const R = hombro - 0.01;
    const xs = R * 0.66;
    const yCap = 1.5 + 0.32 * Math.sqrt(R * R - xs * xs);
    const rTop = rV(y1, 0.7);
    const thF = Math.asin(Math.min(0.95, xs / rTop));
    const zF = sz * rTop * Math.cos(thF);
    [-1, 1].forEach((s) => {
      const curva = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, y1 - 0.02, zF),
        new THREE.Vector3(0, (y1 + yCap) / 2 + 0.008, zF * 0.72),
        new THREE.Vector3(0, yCap + 0.012, 0),
        new THREE.Vector3(0, (y1 + yCap) / 2 + 0.008, -zF * 0.72),
        new THREE.Vector3(0, y1 - 0.02, -zF),
      ]);
      const geo = new THREE.TubeGeometry(curva, 20, 0.012, 8, false);
      geo.scale(3.4, 1, 1);
      pieza(geo, chaleco, s * xs, 0, 0);
    });

    // cinta reflectiva partida por el cierre
    [[amarillo, 1.112], [plata, 1.128], [amarillo, 1.144]].forEach(([m, ya]) => {
      pieza(envolvente({ ya, yb: ya + 0.016, extra: 0.003, gap: () => 0.07, nY: 1 }).geo, m, 0, 0, 0);
    });

    // parche sobre la superficie del chaleco (bolsillos, tapas, logo), girado según la curva
    const parche = (x, y, w, h, m, sobre = 0.006, prof = 0.008) => {
      const r = rV(y, 0.4);
      const th = Math.asin(Math.min(0.95, Math.abs(x) / r));
      const z = sz * r * Math.cos(th) + sobre;
      pieza(new THREE.BoxGeometry(w, h, prof), m, x, y, z, 0, Math.sign(x) * Math.atan2(sz * Math.sin(th), Math.cos(th)) * 0.9, 0);
    };
    // bolsillos bajos con tapa, justo bajo la cinta
    [-1, 1].forEach((s) => {
      parche(s * 0.095, 1.025, 0.1, 0.085, bolsillo);
      parche(s * 0.095, 1.088, 0.106, 0.03, chaleco, 0.011);
      parche(s * 0.095, 1.073, 0.108, 0.006, chalecoOsc, 0.017, 0.004);
    });
    // bolsillo de pecho con tapa y logo encima (lado izquierdo del que lo viste = +X)
    parche(0.108, 1.3, 0.07, 0.06, bolsillo);
    parche(0.108, 1.343, 0.075, 0.022, chaleco, 0.011);
    parche(0.108, 1.331, 0.077, 0.005, chalecoOsc, 0.016, 0.004);
    parche(0.104, 1.392, 0.052, 0.016, logo, 0.008, 0.004);
    parche(0.137, 1.392, 0.014, 0.016, logoRojo, 0.008, 0.004);
    // cierre: dientes oscuros desde la basta al fondo de la V, con su jalador
    parche(0.0001, (y0 + yV) / 2, 0.006, yV - y0, chalecoOsc, 0.008, 0.004);
    parche(0.0001, yV - 0.02, 0.012, 0.03, plata, 0.012, 0.006);
  }
};

/** Respiración natural (idle) y balanceo leve; con modelo .glb avanza su animación. */
export const animarTrabajadores = (lista, t, dt) => {
  lista.forEach((o) => {
    const d = o.userData;
    if (d.mixer) d.mixer.update(dt);
    const s = d.superior;
    if (!s || !s.visible) return;
    const k = Math.sin(t * ((2 * Math.PI) / 3.6) + d.fase);
    s.scale.set(1 + 0.004 * k, 1 + 0.008 * k, 1 + 0.014 * k);
    s.rotation.z = 0.012 * Math.sin(t * 0.55 + d.fase);
    s.rotation.x = 0.008 * Math.sin(t * 0.4 + d.fase * 1.3);
  });
};

/**
 * Pose del avatar articulado (modo Encuentro).
 * vel: m/s sobre el piso · agachado: 0..1 · enAire: true mientras salta · dt: segundos.
 */
export const animarAvatar = (o, { vel = 0, agachado = 0, enAire = false, saludo = 0, golpe = 0, mano = 1, golpeado = 0 }, dt) => {
  const d = o.userData;
  if (!d.cuerpo) return;
  const corre = vel > 3.2;
  // la zancada avanza con la distancia recorrida
  d.paso += vel * dt * (corre ? 2.3 : 2.9);
  const amp = enAire ? 0 : Math.min(vel / (corre ? 5 : 2.2), 1) * (corre ? 0.85 : 0.5);
  const k = Math.sin(d.paso);
  // agacharse: piernas dobladas (más cortas) y el cuerpo más abajo
  const alto = 1 - 0.38 * agachado;
  d.piernas.forEach((p, i) => {
    const sgn = i ? -1 : 1;
    p.rotation.x = enAire ? (i ? -0.5 : 0.35) : sgn * k * amp;
    p.scale.y = alto;
  });
  d.brazos.forEach((b, i) => {
    const sgn = i ? 1 : -1;
    b.rotation.x = enAire ? -0.9 : sgn * k * amp * 0.9 - agachado * 0.5;
    b.rotation.z = 0;
  });
  // saludo con el brazo derecho (del que lo viste)
  if (saludo > 0) {
    const b = d.brazos[1];
    b.rotation.x = -2.6;
    b.rotation.z = 0.35 * Math.sin(performance.now() / 110);
  }
  // puñete (golpe: avance 0..1): el brazo sale rápido al frente y vuelve más lento;
  // la otra mano queda arriba, en guardia
  let estira = 0;
  if (golpe > 0) {
    estira = golpe < 0.3 ? Math.sin((golpe / 0.3) * (Math.PI / 2)) : 1 - (golpe - 0.3) / 0.7;
    estira = Math.max(0, estira);
    const b = d.brazos[mano ? 1 : 0];
    b.rotation.x = -1.55 * estira;
    b.rotation.z = (mano ? -1 : 1) * 0.12 * estira; // un poco hacia el centro
    const guardia = d.brazos[mano ? 0 : 1];
    guardia.rotation.x = Math.min(guardia.rotation.x, -0.9);
  }
  d.cuerpo.position.y = -CADERA_Y * (1 - alto) + (amp ? Math.abs(Math.cos(d.paso)) * 0.04 * amp : 0);
  if (d.superior) {
    // torso: adelante y girando hacia la mano que pega; para atrás al recibir un golpe
    d.superior.rotation.x = 0.12 * agachado + (corre && !enAire ? 0.18 : 0) + 0.1 * estira - 0.35 * Math.min(1, golpeado / 0.2);
    d.superior.rotation.y = (mano ? -1 : 1) * 0.3 * estira;
  }
};

const materialesDe = (o) => {
  const lista = [];
  o.traverse((n) => {
    if (!n.isMesh || !n.material) return; // (la sombra es MeshBasic: queda fuera)
    (Array.isArray(n.material) ? n.material : [n.material]).forEach((m) => m.isMeshStandardMaterial && lista.push(m));
  });
  return lista;
};

/** Resaltado suave al pasar el mouse (o tocar): brillo celeste y cartel un poco más grande. */
export const resaltarTrabajador = (o, encendido) => {
  materialesDe(o).forEach((m) => {
    if (!m.userData.e0) m.userData.e0 = { c: m.emissive.clone(), i: m.emissiveIntensity };
    if (m.userData.e0.i > 0 && m.userData.e0.c.getHex() !== 0) return; // la cinta ya brilla
    if (encendido) {
      m.emissive.set('#38bdf8');
      m.emissiveIntensity = 0.14;
    } else {
      m.emissive.copy(m.userData.e0.c);
      m.emissiveIntensity = m.userData.e0.i;
    }
  });
  const { cartel, escalaCartel } = o.userData;
  if (cartel && escalaCartel) cartel.scale.copy(escalaCartel).multiplyScalar(encendido ? 1.18 : 1);
};

/** Trabajador inactivo: semitransparente. */
export const atenuarTrabajador = (o) => {
  materialesDe(o).forEach((m) => {
    m.transparent = true;
    m.opacity = 0.4;
  });
};

// ---------------- Modelos .glb reales (opcionales) ----------------
const CARPETA_GLB = `${import.meta.env.BASE_URL || '/'}modelos/trabajadores/`;
let manifiesto = null;
const cacheGlb = new Map();
const leerManifiesto = () => {
  // Sin modelos.json (o si el servidor devuelve otra cosa) se usa el modelo procedural.
  manifiesto ??= fetch(`${CARPETA_GLB}modelos.json`, { cache: 'no-cache' })
    .then((r) => (r.ok && /json/i.test(r.headers.get('content-type') || '') ? r.json() : {}))
    .catch(() => ({}));
  return manifiesto;
};

/** Devuelve el gltf del uniforme/sexo o null si no hay archivo. Se carga una vez y queda en caché. */
export const cargarModeloTrabajador = async (uniforme, mujer) => {
  const man = await leerManifiesto();
  const archivo = man[`${uniforme}-${mujer ? 'mujer' : 'hombre'}`] || man[uniforme];
  if (!archivo) return null;
  if (!cacheGlb.has(archivo)) {
    cacheGlb.set(
      archivo,
      new GLTFLoader().loadAsync(CARPETA_GLB + archivo).catch((err) => {
        console.warn(`[Almacén 3D] No se pudo cargar ${archivo}:`, err?.message || err);
        return null;
      }),
    );
  }
  return cacheGlb.get(archivo);
};

/** Precarga todos los .glb del manifiesto (equivalente a useGLTF.preload). */
export const precargarModelosTrabajador = async () => {
  const man = await leerManifiesto();
  Object.keys(man).forEach((k) => {
    const [uniforme, sexo] = k.split('-');
    cargarModeloTrabajador(uniforme, sexo === 'mujer');
  });
};

/** Reemplaza el modelo procedural por el .glb: lo escala a 1.75 m, ajusta materiales y reproduce Idle. */
export const montarModeloGlb = (o, gltf, env, animacion = 'Idle') => {
  const modelo = clonarConEsqueleto(gltf.scene);
  const caja = new THREE.Box3().setFromObject(modelo);
  const alto = caja.max.y - caja.min.y || 1;
  const k = 1.75 / alto;
  const centro = caja.getCenter(new THREE.Vector3());
  modelo.scale.setScalar(k);
  modelo.position.set(-centro.x * k, -caja.min.y * k, -centro.z * k);
  modelo.traverse((n) => {
    if (!n.isMesh) return;
    n.castShadow = true;
    n.receiveShadow = true;
    const clonar = (m) => {
      const c = m.clone(); // material propio por persona (el resaltado no pinta a los demás)
      if (env && 'envMap' in c) {
        c.envMap = env;
        c.envMapIntensity = 0.8;
      }
      return c;
    };
    n.material = Array.isArray(n.material) ? n.material.map(clonar) : clonar(n.material);
  });
  o.userData.base.visible = false;
  o.userData.superior.visible = false;
  o.add(modelo);
  const clips = gltf.animations || [];
  if (clips.length) {
    const mixer = new THREE.AnimationMixer(modelo);
    const clip = THREE.AnimationClip.findByName(clips, animacion) || clips.find((c) => /idle/i.test(c.name)) || clips[0];
    mixer.clipAction(clip).play();
    mixer.update(Math.random() * clip.duration); // que no respiren todos al mismo tiempo
    o.userData.mixer = mixer;
  }
};
