import { memo, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  UNIFORMES, animarAvatar, animarTrabajadores, atenuarTrabajador, cargarModeloTrabajador, crearTrabajador, montarModeloGlb,
  precargarModelosTrabajador, resaltarTrabajador,
} from './trabajador3d';
import {
  camaraTerceraPersona, crearGrilla, golpear, GOLPE_S, nuevoEstado, pasoPersonaje, poseRemota, puntoLibre, recibirGolpe, recibirPose,
} from './encuentro3d';
import { crearSala, perfilSesion } from './salaEncuentro';
import {
  alturaMaxima, codProf, codRack, colorCalor, colorCliente, distribucion, esRackPeligrosos, generarCatalogo,
  columnasDeRack, filaDe, geometriaRackbay, infoProfundidad, puentesSoloVigas, inicioColumna, ladoDe, listaRacks, rangoProfundidades, zonaDe,
} from './almacenModelo';

// Vista 3D del almacén (three.js).
// - Una sola InstancedMesh para todas las cargas (miles de posiciones en una llamada de dibujo).
// - Posición vacía = escala 0 (no se borra), así cambiar ocupación es solo reescribir matrices.
// - Caja invisible por ubicación para el clic (funciona también en vacías).
// - Dos modos de cámara: vista aérea (OrbitControls) y caminar (primera persona).
// Ejes: X = racks uno al lado del otro, Z = profundidad (001 al frente, stage en Z negativo), Y = altura.

const COLOR_CARTON = new THREE.Color('#c8a165');
const COLOR_PALLET = '#e3c48d';
const ALTO_PALLET = 0.14; // m

// Pallet de madera en espacio unitario (X/Z de -0.5 a 0.5, Y de 0 a 1):
// tablas arriba a lo largo de X, 3x3 tacos y 3 tablas abajo. Las bocas de las uñas miran al pasillo (X).
// simple = versión liviana para el celular (son ~11.000 pallets): tablero de arriba y 3 largueros.
function geometriaPallet(simple = false) {
  const partes = [];
  const pieza = (sx, sy, sz, x, y, z) => {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    g.translate(x, y, z);
    partes.push(g);
  };
  if (simple) {
    pieza(1, 0.17, 1, 0, 0.915, 0);
    [-0.42, 0, 0.42].forEach((x) => pieza(0.16, 0.83, 1, x, 0.415, 0)); // como las tablas de abajo del pallet completo
    const g = mergeGeometries(partes);
    partes.forEach((q) => q.dispose());
    g.rotateY(Math.PI / 2);
    return g;
  }
  [-0.43, -0.215, 0, 0.215, 0.43].forEach((z) => pieza(1, 0.17, 0.14, 0, 0.915, z));
  [-0.42, 0, 0.42].forEach((x) => {
    [-0.42, 0, 0.42].forEach((z) => pieza(0.16, 0.66, 0.16, x, 0.5, z));
    pieza(0.16, 0.17, 1, x, 0.085, 0);
  });
  const g = mergeGeometries(partes);
  partes.forEach((p) => p.dispose());
  g.rotateY(Math.PI / 2); // girado 90°: las tablas de arriba quedan de frente al pasillo
  return g;
}
const COLOR_CARTON_PEL = new THREE.Color('#e7b04a');
const COLOR_VACIA = new THREE.Color('#e2e8f0');
// Celular o tablet (pantalla táctil): se dibuja más liviano
const ES_MOVIL = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

// Distancia de la cámara (m) por debajo de la cual se dibuja el pallet detallado
const DIST_PALLET_DETALLE = 35;

// Junta en una sola malla todas las piezas sueltas y opacas que comparten el mismo aspecto
// (pisos, columnas, puertas, muebles…): cientos de llamadas de dibujo pasan a ser unas pocas.
const fusionarEstaticos = (grupo) => {
  grupo.updateMatrixWorld(true);
  const base = grupo.matrixWorld.clone().invert();
  const lotes = new Map();
  grupo.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o.children.length || !o.visible) return;
    const mt = o.material;
    if (!mt || Array.isArray(mt) || mt.transparent || mt.map || mt.vertexColors || mt.alphaTest) return;
    if (!(mt.isMeshStandardMaterial || mt.isMeshBasicMaterial || mt.isMeshLambertMaterial)) return;
    if (!o.geometry.attributes.position || Object.keys(o.geometry.morphAttributes || {}).length) return;
    if (o.matrixWorld.determinant() <= 0) return; // espejos: invertirían las caras
    const k = [mt.type, mt.color.getHexString(), mt.emissive?.getHexString() ?? '', mt.emissiveIntensity ?? '', mt.roughness ?? '',
      mt.metalness ?? '', mt.side, mt.opacity, mt.depthWrite, mt.depthTest, mt.polygonOffset, mt.flatShading, mt.wireframe,
      o.renderOrder, o.parent === grupo].join('|');
    if (!lotes.has(k)) lotes.set(k, []);
    lotes.get(k).push(o);
  });
  const viejos = [];
  const tmp = new THREE.Matrix4();
  lotes.forEach((lista) => {
    if (lista.length < 2) return;
    const geos = lista.map((o) => {
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      Object.keys(g.attributes).forEach((n) => n !== 'position' && n !== 'normal' && g.deleteAttribute(n));
      if (!g.attributes.normal) g.computeVertexNormals();
      g.clearGroups();
      g.applyMatrix4(tmp.multiplyMatrices(base, o.matrixWorld));
      return g;
    });
    const unida = mergeGeometries(geos);
    geos.forEach((g) => g.dispose());
    if (!unida) return;
    unida.computeBoundingSphere();
    grupo.add(new THREE.Mesh(unida, lista[0].material));
    lista.forEach((o) => {
      o.removeFromParent();
      viejos.push(o);
    });
  });
  // liberar lo que ya no usa nadie
  const enUso = new Set();
  grupo.traverse((o) => {
    if (o.geometry) enUso.add(o.geometry);
    (Array.isArray(o.material) ? o.material : [o.material]).forEach((mt) => mt && enUso.add(mt));
  });
  viejos.forEach((o) => {
    if (!enUso.has(o.geometry)) o.geometry.dispose();
    if (!enUso.has(o.material)) o.material.dispose();
  });
};

// Objetos que no se mueven: se calcula su matriz una sola vez y el render ya no recorre
// sus miles de hijos en cada cuadro (gran ahorro de CPU al girar o hacer zoom).
const congelar = (obj) => {
  obj.updateMatrixWorld(true);
  obj.traverse((o) => { o.matrixAutoUpdate = false; });
  obj.matrixWorldAutoUpdate = false;
};
const COLOR_ESTRUCTURA = '#1d4ed8';
const COLOR_VIGA = '#f97316';
const ALTURA_OJOS = 1.65;

// Teclas del recorrido a pie
const TECLAS = {
  ArrowUp: 'adelante', KeyW: 'adelante',
  ArrowDown: 'atras', KeyS: 'atras',
  ArrowLeft: 'izq', KeyA: 'izq',
  ArrowRight: 'der', KeyD: 'der',
  KeyE: 'subir', KeyQ: 'bajar',
};

// Modo Encuentro: WASD (o flechas) moverse, Shift correr, Ctrl o C agacharse, Espacio saltar, G saludar
const TECLAS_ENC = {
  ArrowUp: 'adelante', KeyW: 'adelante',
  ArrowDown: 'atras', KeyS: 'atras',
  ArrowLeft: 'izq', KeyA: 'izq',
  ArrowRight: 'der', KeyD: 'der',
  ShiftLeft: 'correr', ShiftRight: 'correr',
  ControlLeft: 'agachar', ControlRight: 'agachar', KeyC: 'agachar',
  Space: 'saltar',
};
const COLOR_YO = '#3b82f6';
const COLOR_OTRO = '#f59e0b';

const etiqueta = (texto, { escala = 1, fondo = 'rgba(15,23,42,0.85)' } = {}) => {
  const c = document.createElement('canvas');
  const g0 = c.getContext('2d');
  g0.font = 'bold 34px Segoe UI, Arial';
  const w = Math.max(128, Math.ceil(g0.measureText(texto).width) + 40);
  c.width = w;
  c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = fondo;
  g.beginPath();
  g.roundRect(4, 4, w - 8, 56, 12);
  g.fill();
  g.fillStyle = '#fff';
  g.font = 'bold 34px Segoe UI, Arial';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(texto, w / 2, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  s.scale.set(0.8 * escala * (w / 64), 0.8 * escala, 1);
  s.renderOrder = 10;
  return s;
};

// Etiquetas de ubicación pegadas a la viga (blancas, código negro, flecha opcional ▲/▼).
// Son miles (una por ubicación), así que no llevan una textura cada una: hay un atlas chico con
// cada letra una sola vez y cada letra de cada etiqueta es una instancia (un cuadradito) que toma
// su letra del atlas. Todo son 2 llamadas de dibujo y menos de 1 MB de textura, también en el celular.
const ETQ_ANCHO = 0.4; // m
const ETQ_ALTO = 0.1; // m
const crearEtiquetasViga = (lista) => {
  if (!lista.length) return [];
  const texto = (e) => (e.flecha ? `${e.flecha} ${e.texto}` : e.texto);
  // atlas de letras (monoespaciado: todas del mismo ancho)
  const letras = [...new Set(lista.flatMap((e) => [...texto(e)]))].filter((ch) => ch !== ' ');
  const CW = 33;
  const CH = 64;
  const COLS = 16;
  const filas = Math.ceil(letras.length / COLS);
  const c = document.createElement('canvas');
  c.width = COLS * CW;
  c.height = filas * CH;
  const g = c.getContext('2d');
  g.fillStyle = '#0f172a';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = 'bold 54px Menlo, Consolas, "Courier New", monospace';
  const celda = {};
  letras.forEach((ch, k) => {
    const x = (k % COLS) * CW;
    const y = Math.floor(k / COLS) * CH;
    g.fillText(ch, x + CW / 2, y + CH / 2 + 3, CW);
    celda[ch] = [(k % COLS) / COLS, 1 - (Math.floor(k / COLS) + 1) / filas];
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;

  // fondos blancos (uno por etiqueta)
  const tmp = new THREE.Object3D();
  const fondos = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#ffffff' }), lista.length);
  // letras (una instancia por letra)
  const total = lista.reduce((s, e) => s + [...texto(e)].filter((ch) => ch !== ' ').length, 0);
  const geoL = new THREE.PlaneGeometry(1, 1);
  const offs = new Float32Array(total * 2);
  const matL = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, alphaTest: 0.35, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const uCelda = new THREE.Vector2(1 / COLS, 1 / filas);
  matL.onBeforeCompile = (sh) => {
    sh.uniforms.uCelda = { value: uCelda };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aOffUv;\nuniform vec2 uCelda;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = uv * uCelda + aOffUv;\n#endif');
  };
  const letrasM = new THREE.InstancedMesh(geoL, matL, Math.max(total, 1));
  let il = 0;
  lista.forEach((e, k) => {
    const ancho = e.ancho || ETQ_ANCHO;
    const alto = ETQ_ALTO * (ancho / ETQ_ANCHO);
    const cos = Math.cos(e.rotY);
    const sin = Math.sin(e.rotY);
    // fondo
    tmp.position.set(e.x, e.y, e.z);
    tmp.rotation.set(0, e.rotY, 0);
    tmp.scale.set(ancho, alto, 1);
    tmp.updateMatrix();
    fondos.setMatrixAt(k, tmp.matrix);
    // letras centradas: derecha de la etiqueta = (cos, 0, -sin); un pelo por delante del fondo
    const t = [...texto(e)];
    const paso = Math.min(alto * 0.42, (ancho * 0.94) / t.length);
    const hL = Math.min(paso * (CH / CW), alto * 0.82);
    t.forEach((ch, j) => {
      if (ch === ' ') return;
      const d = (j - (t.length - 1) / 2) * paso;
      tmp.position.set(e.x + cos * d + sin * 0.002, e.y, e.z - sin * d + cos * 0.002);
      tmp.scale.set(paso, hL, 1);
      tmp.updateMatrix();
      letrasM.setMatrixAt(il, tmp.matrix);
      [offs[il * 2], offs[il * 2 + 1]] = celda[ch];
      il++;
    });
  });
  geoL.setAttribute('aOffUv', new THREE.InstancedBufferAttribute(offs, 2));
  letrasM.count = il;
  fondos.frustumCulled = false;
  letrasM.frustumCulled = false;
  return [fondos, letrasM];
};

// Rótulo de rack como en la foto: cartel blanco, número negro y flecha roja hacia el pasillo.
const texturaRotulo = (texto, flechaDerecha) => {
  const c = document.createElement('canvas');
  c.width = 192; // se dibuja en 320×200 y se escala: textura chica (son ~100 rótulos)
  c.height = 120;
  const g = c.getContext('2d');
  g.scale(0.6, 0.6);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 320, 200);
  g.strokeStyle = '#cbd5e1';
  g.lineWidth = 6;
  g.strokeRect(3, 3, 314, 194);
  // flecha (chevron) roja
  const xf = flechaDerecha ? 262 : 58;
  const d = flechaDerecha ? 1 : -1;
  g.strokeStyle = '#dc2626';
  g.lineWidth = 22;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(xf - d * 22, 58);
  g.lineTo(xf + d * 18, 100);
  g.lineTo(xf - d * 22, 142);
  g.stroke();
  g.fillStyle = '#0f172a';
  g.font = `bold ${texto.length > 2 ? 92 : 116}px Segoe UI, Arial`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(texto, flechaDerecha ? 135 : 185, 106);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
};

// Apilador (montacargas retráctil) como el de la foto: cuerpo amarillo, techo protector,
// mástil alto, brazos tijera y uñas. Mira hacia +Z.
const crearApilador = () => {
  const g = new THREE.Group();
  const amarillo = new THREE.MeshStandardMaterial({ color: '#f59e0b', roughness: 0.5 });
  const negro = new THREE.MeshStandardMaterial({ color: '#1f2937', roughness: 0.6, metalness: 0.3 });
  const pieza = (sx, sy, sz, mat, x, y, z) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
    m.position.set(x, y, z);
    g.add(m);
  };
  pieza(1.05, 0.25, 1.3, negro, 0, 0.13, -0.55); // base
  pieza(1.0, 1.05, 1.0, amarillo, 0, 0.75, -0.6); // cuerpo (batería)
  pieza(0.5, 0.35, 0.4, negro, 0, 1.45, -0.55); // asiento
  [[-0.45, -0.15], [0.45, -0.15], [-0.45, -1.05], [0.45, -1.05]].forEach(([x, z]) => pieza(0.05, 1.1, 0.05, negro, x, 1.85, z)); // postes del techo
  pieza(1.0, 0.06, 1.0, negro, 0, 2.42, -0.6); // techo protector
  pieza(0.12, 0.1, 0.12, new THREE.MeshBasicMaterial({ color: '#fbbf24' }), 0.35, 2.5, -0.95); // baliza
  [-0.45, 0.45].forEach((x) => pieza(0.14, 0.14, 1.5, negro, x, 0.07, 0.75)); // patas delanteras
  [-0.32, 0.32].forEach((x) => pieza(0.12, 3.4, 0.12, negro, x, 1.75, 0.05)); // mástil
  pieza(0.76, 0.1, 0.12, negro, 0, 3.4, 0.05);
  pieza(0.76, 0.1, 0.12, negro, 0, 2.2, 0.05);
  // brazos tijera
  [-1, 1].forEach((s) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.75), negro);
    b.position.set(0, 0.85, 0.45);
    b.rotation.x = s * 0.5;
    g.add(b);
  });
  pieza(0.9, 0.7, 0.08, negro, 0, 0.7, 0.85); // placa porta uñas
  [-0.25, 0.25].forEach((x) => pieza(0.12, 0.05, 1.1, negro, x, 0.38, 1.42)); // uñas
  return g;
};

// Cartel del contador: nombre, cargo/rol (con el color de su uniforme) y "ubicación · % · hace X".
const cartelPersona = (titulo, sub, color, etiqueta = '', colorEtiqueta = '#cbd5e1') => {
  const c = document.createElement('canvas');
  const g0 = c.getContext('2d');
  g0.font = 'bold 34px Segoe UI, Arial';
  const w1 = g0.measureText(titulo).width;
  g0.font = '600 26px Segoe UI, Arial';
  const w2 = Math.max(g0.measureText(sub).width, g0.measureText(etiqueta.toUpperCase()).width);
  const w = Math.max(200, Math.ceil(Math.max(w1, w2)) + 48);
  const alto0 = etiqueta ? 128 : 92; // alto de la caja
  c.width = w;
  c.height = alto0 + 20;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(15,23,42,0.9)';
  g.beginPath();
  g.roundRect(4, 4, w - 8, alto0, 14);
  g.fill();
  g.fillStyle = color;
  g.fillRect(4, 4, 12, alto0); // franja de color (activo / inactivo)
  // piquito hacia abajo
  g.fillStyle = 'rgba(15,23,42,0.9)';
  g.beginPath();
  g.moveTo(w / 2 - 12, alto0 + 4);
  g.lineTo(w / 2 + 12, alto0 + 4);
  g.lineTo(w / 2, alto0 + 18);
  g.fill();
  g.textAlign = 'center';
  g.fillStyle = '#fff';
  g.font = 'bold 34px Segoe UI, Arial';
  g.fillText(titulo, w / 2 + 4, 42);
  let y = 80;
  if (etiqueta) {
    g.fillStyle = colorEtiqueta;
    g.font = '800 22px Segoe UI, Arial';
    g.fillText(etiqueta.toUpperCase(), w / 2 + 4, 76);
    y = 114;
  }
  g.fillStyle = '#cbd5e1';
  g.font = '600 26px Segoe UI, Arial';
  g.fillText(sub, w / 2 + 4, y);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  const alto = 0.59 * (c.height / 112);
  s.scale.set(alto * (w / c.height), alto, 1);
  s.center.set(0.5, 0);
  s.renderOrder = 12;
  return s;
};

const liberar = (obj) => {
  obj.traverse((o) => {
    o.geometry?.dispose?.();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    mats.forEach((m) => {
      m.map?.dispose?.();
      m.dispose?.();
    });
  });
};

const plano = (w, l, color, x, z, y = 0.005, opciones = {}) => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), new THREE.MeshStandardMaterial({ color, roughness: 1, ...opciones }));
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, y, z);
  return m;
};

const caja = (sx, sy, sz, color, x, y, z, opciones = {}) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...opciones }));
  m.position.set(x, y, z);
  return m;
};

function Vista3D({ cfg, ocupacion, clientes, modoColor, seleccion, onSeleccionar, onHover, personas = null, enfoque = null, calor = null }) {
  const contRef = useRef(null);
  const motor = useRef(null);
  const [caminando, setCaminando] = useState(false);
  // Encuentro: personaje propio en tiempo real con los demás que estén en el almacén
  const [encuentro, setEncuentro] = useState(false);
  const [salaEstado, setSalaEstado] = useState('conectando');
  const [gente, setGente] = useState([]);
  // "Solo almacén": el 3D ocupa toda la pantalla (sin cabecera, pestañas ni paneles)
  const marcoRef = useRef(null);
  const [completo, setCompleto] = useState(false);

  const alternarCompleto = () => {
    const el = marcoRef.current;
    if (!completo) {
      setCompleto(true);
      // Pantalla completa real si el navegador lo permite (oculta la barra del navegador en Android);
      // si no (iPhone), igual queda a toda la pantalla con CSS.
      el?.requestFullscreen?.().catch(() => {});
    } else {
      setCompleto(false);
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    }
  };

  useEffect(() => {
    // Si el usuario sale con el botón "atrás" o Esc del navegador, salir también del modo
    const alCambiar = () => !document.fullscreenElement && setCompleto(false);
    const alTecla = (e) => e.key === 'Escape' && setCompleto(false);
    document.addEventListener('fullscreenchange', alCambiar);
    window.addEventListener('keydown', alTecla);
    return () => {
      document.removeEventListener('fullscreenchange', alCambiar);
      window.removeEventListener('keydown', alTecla);
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    };
  }, []);

  useEffect(() => {
    // Sin scroll de la página de fondo mientras el 3D ocupa toda la pantalla
    document.body.classList.toggle('alm-sin-scroll', completo);
    return () => document.body.classList.remove('alm-sin-scroll');
  }, [completo]);

  // ---- Crear el motor una sola vez ----
  useEffect(() => {
    const cont = contRef.current;
    // En el celular: sin antialias y menos resolución (pantallas de 3x), así no se queda sin memoria
    const renderer = new THREE.WebGLRenderer({ antialias: !ES_MOVIL, alpha: true, powerPreference: 'high-performance' });
    // Resolución completa quieto; mientras la cámara se mueve (zoom, giro) se baja un poco
    // para que vaya fluido, y al detenerse vuelve a la nitidez completa.
    const prBase = Math.min(window.devicePixelRatio, ES_MOVIL ? 1.5 : 2);
    const prMov = Math.max(1, prBase * 0.6);
    renderer.setPixelRatio(prBase);
    renderer.setSize(cont.clientWidth, cont.clientHeight);
    cont.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#eef2f7');
    scene.add(new THREE.HemisphereLight('#ffffff', '#94a3b8', 1.6));
    const sol = new THREE.DirectionalLight('#ffffff', 1.4);
    sol.position.set(30, 60, 20);
    scene.add(sol);
    const contra = new THREE.DirectionalLight('#ffffff', 0.5);
    contra.position.set(-30, 30, -40);
    scene.add(contra);

    // Entorno (tipo estudio/almacén) solo para los trabajadores: casco y cintas con brillo real
    // sin cambiar cómo se ve el resto del almacén.
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTrab = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    precargarModelosTrabajador();

    const camera = new THREE.PerspectiveCamera(55, cont.clientWidth / cont.clientHeight, 0.05, 3000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2 - 0.02;
    controls.minDistance = 1;
    controls.maxDistance = 1500;

    const marca = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: '#ec4899', transparent: true, opacity: 0.45, depthWrite: false }),
    );
    marca.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.02, 1.02, 1.02)), new THREE.LineBasicMaterial({ color: '#be185d' })));
    marca.visible = false;
    scene.add(marca);

    const m = {
      renderer, scene, camera, controls, grupo: null, codigos: [], clic: null, marca, centro: new THREE.Vector3(), envTrab,
      trabajadores: [], personaHover: null,
      // estado del recorrido a pie
      walk: { activo: false, yaw: 0, pitch: 0, teclas: new Set(), tiempo: 0, limites: null },
      // modo Encuentro (personaje propio y los demás)
      enc: nuevoEstado(),
      columnas3d: [],
      muros3d: [],
    };
    motor.current = m;

    const reloj = new THREE.Timer();
    const dir = new THREE.Vector3();
    let raf;
    // Se dibuja solo cuando algo cambió (cámara, caminar, anillos o una actualización de la vista):
    // quieto no gasta batería ni CPU.
    m.sucio = true;
    // Zoom suave con la rueda: se acumula y se aplica repartido en varios cuadros
    m.zoomPend = 0;
    m.movidoEn = 0; // última vez que la cámara se movió (ms)
    controls.addEventListener('change', () => { m.movidoEn = performance.now(); });
    const offZoom = new THREE.Vector3();
    const loop = () => {
      reloj.update();
      const dt = Math.min(reloj.getDelta(), 0.05);
      const w = m.walk;
      const e = m.enc;
      let dibujar = m.sucio;
      m.sucio = false;
      if (!e.activo && !w.activo && Math.abs(m.zoomPend) > 1e-4) {
        const paso = m.zoomPend * Math.min(1, dt * 16);
        m.zoomPend -= paso;
        offZoom.subVectors(camera.position, controls.target);
        const d = THREE.MathUtils.clamp(offZoom.length() * Math.exp(paso), controls.minDistance, controls.maxDistance);
        camera.position.copy(controls.target).add(offZoom.setLength(d));
        m.movidoEn = performance.now();
      }
      const pr = performance.now() - m.movidoEn < 220 ? prMov : prBase;
      if (renderer.getPixelRatio() !== pr) {
        renderer.setPixelRatio(pr);
        dibujar = true;
      }
      if (e.activo) {
        pasoPersonaje(e, dt);
        if (e.avatar) {
          e.avatar.position.copy(e.pos);
          e.avatar.rotation.y = e.yaw;
          animarAvatar(e.avatar, {
            vel: e.vel, agachado: e.ag, enAire: e.aire, saludo: e.saludo,
            golpe: e.golpe > 0 ? 1 - e.golpe / GOLPE_S : 0, mano: e.mano, golpeado: e.golpeado,
          }, dt);
        }
        camaraTerceraPersona(e, camera, dt);
        const ahora = performance.now();
        e.remotos.forEach((r) => {
          const p = poseRemota(r);
          // sin noticias por 3 min (sin señal): se oculta hasta que vuelva; si sale de la sala se borra
          r.objeto.visible = !!p && ahora - r.ultima < 180000;
          if (!p) return;
          r.objeto.position.set(p.x, p.y, p.z);
          r.objeto.rotation.y = p.yaw;
          const kGolpe = (ahora - r.golpeT0) / (GOLPE_S * 1000);
          animarAvatar(r.objeto, {
            vel: p.vel, agachado: p.ag, enAire: p.aire, saludo: r.saludoHasta > ahora ? 1 : 0,
            golpe: kGolpe > 0 && kGolpe < 1 ? kGolpe : 0, mano: r.mano, golpeado: Math.max(0, (r.golpeadoHasta - ahora) / 1000),
          }, dt);
        });
        m.salaEnc?.enviar({ x: e.pos.x, y: e.pos.y, z: e.pos.z, yaw: e.yaw, vel: e.vel, ag: e.ag, aire: e.aire });
        dibujar = true;
      } else if (w.activo) {
        if (w.teclas.size) dibujar = true;
        const t = w.teclas;
        if (t.has('izq')) w.yaw += 1.7 * dt;
        if (t.has('der')) w.yaw -= 1.7 * dt;
        const avanza = (t.has('adelante') ? 1 : 0) - (t.has('atras') ? 1 : 0);
        if (avanza) {
          w.tiempo += dt;
          const vel = Math.min(1.4 + w.tiempo * 1.8, 5); // acelera al mantener
          camera.position.x += Math.sin(w.yaw) * vel * dt * avanza;
          camera.position.z += Math.cos(w.yaw) * vel * dt * avanza;
        } else w.tiempo = 0;
        if (t.has('subir')) camera.position.y += 2 * dt;
        if (t.has('bajar')) camera.position.y -= 2 * dt;
        const L = w.limites;
        if (L) {
          camera.position.x = THREE.MathUtils.clamp(camera.position.x, L.x0, L.x1);
          camera.position.z = THREE.MathUtils.clamp(camera.position.z, L.z0, L.z1);
        }
        camera.position.y = THREE.MathUtils.clamp(camera.position.y, 0.4, 40);
        dir.set(Math.sin(w.yaw) * Math.cos(w.pitch), Math.sin(w.pitch), Math.cos(w.yaw) * Math.cos(w.pitch));
        camera.lookAt(camera.position.clone().add(dir));
      } else if (controls.update()) dibujar = true;
      // Pulso de los anillos bajo los contadores
      if (m.anillos?.length) {
        const k = 1 + 0.18 * Math.sin(performance.now() / 260);
        m.anillos.forEach((a) => a.scale.set(k, k, 1));
        dibujar = true;
      }
      // Trabajadores: respiración idle (o la animación del .glb)
      if (m.trabajadores.length) {
        animarTrabajadores(m.trabajadores, performance.now() / 1000, dt);
        dibujar = true;
      }
      // Pallets: detallados solo de cerca
      const lod = m.lodPallets;
      if (lod) {
        const cerca = w.activo || e.activo || camera.position.distanceTo(controls.target) < DIST_PALLET_DETALLE;
        if (lod.cerca.visible !== cerca) {
          lod.cerca.visible = cerca;
          lod.lejos.visible = !cerca;
          dibujar = true;
        }
      }
      if (dibujar) renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();

    const ro = new ResizeObserver(() => {
      const w = cont.clientWidth;
      const h = cont.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      m.sucio = true;
    });
    ro.observe(cont);

    // Raycast: clic = apretar y soltar sin arrastrar
    const ray = new THREE.Raycaster();
    ray.layers.enable(1); // la caja invisible del clic vive en la capa 1
    const puntero = new THREE.Vector2();
    const apuntar = (ev) => {
      const r = renderer.domElement.getBoundingClientRect();
      puntero.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(puntero, camera);
    };
    const acertar = (ev) => {
      if (!m.clic) return null;
      apuntar(ev);
      const hit = ray.intersectObject(m.clic, false)[0];
      return hit ? m.codigos[hit.instanceId] : null;
    };
    // Trabajador bajo el puntero (o null)
    const acertarPersona = (ev) => {
      if (!m.trabajadores.length) return null;
      apuntar(ev);
      let o = ray.intersectObjects(m.trabajadores, true)[0]?.object;
      while (o && !o.userData.esTrabajador) o = o.parent;
      return o || null;
    };
    const resaltar = (p) => {
      if (p === m.personaHover) return;
      if (m.personaHover) resaltarTrabajador(m.personaHover, false);
      if (p) resaltarTrabajador(p, true);
      m.personaHover = p;
      m.sucio = true;
    };
    let abajo = null;
    let ultimo = null;
    const onDown = (e) => {
      abajo = { x: e.clientX, y: e.clientY, t: Date.now() };
      ultimo = { x: e.clientX, y: e.clientY };
    };
    // Encuentro: puñete (alterna la mano); si alcanza a alguien, le llega el golpe
    m.golpearYo = () => {
      const e = m.enc;
      if (!e.activo) return;
      const blanco = golpear(e);
      if (blanco === undefined) return; // el brazo todavía está estirado
      const r = blanco && e.remotos.get(blanco);
      if (r) r.golpeadoHasta = performance.now() + 400;
      m.salaEnc?.golpear(e.mano, blanco);
    };
    const onUp = (e) => {
      if (!abajo) return;
      const mov = Math.hypot(e.clientX - abajo.x, e.clientY - abajo.y);
      // Encuentro: clic sin arrastrar = puñete (arrastrar sigue girando la cámara)
      if (m.enc.activo) {
        if (mov < 6 && Date.now() - abajo.t < 600 && e.button === 0) m.golpearYo();
        abajo = null;
        return;
      }
      if (mov < 6 && Date.now() - abajo.t < 600) {
        // Tocar a un trabajador lo resalta (en el celular no hay "pasar el mouse")
        const p = acertarPersona(e);
        if (p) {
          resaltar(p === m.personaHover && e.pointerType !== 'mouse' ? null : p);
          abajo = null;
          return;
        }
        const c = acertar(e);
        if (c) m.onSeleccionar?.(c);
      }
      abajo = null;
    };
    let pendiente = false;
    const onMove = (e) => {
      // Encuentro: arrastrar = girar la cámara alrededor del personaje
      if (m.enc.activo && abajo && ultimo) {
        m.enc.camYaw -= (e.clientX - ultimo.x) * 0.006;
        m.enc.camPitch = THREE.MathUtils.clamp(m.enc.camPitch + (e.clientY - ultimo.y) * 0.004, -0.35, 1.2);
        ultimo = { x: e.clientX, y: e.clientY };
      }
      // Caminando: arrastrar = mirar (la imagen sigue al dedo / mouse)
      if (m.walk.activo && abajo && ultimo) {
        m.walk.yaw += (e.clientX - ultimo.x) * 0.004;
        m.walk.pitch = THREE.MathUtils.clamp(m.walk.pitch + (e.clientY - ultimo.y) * 0.003, -1.2, 1.2);
        ultimo = { x: e.clientX, y: e.clientY };
        m.sucio = true;
      }
      if (pendiente) return;
      // Mientras se gira / hace zoom no se busca qué hay bajo el puntero (raycast caro)
      if (performance.now() - m.movidoEn < 200) return;
      pendiente = true;
      requestAnimationFrame(() => {
        pendiente = false;
        const p = acertarPersona(e);
        if (e.pointerType === 'mouse' || p) resaltar(p);
        if (p) {
          renderer.domElement.style.cursor = 'pointer';
          m.onHover?.(null);
          return;
        }
        const c = acertar(e);
        renderer.domElement.style.cursor = c ? 'pointer' : 'grab';
        m.onHover?.(c, e.clientX, e.clientY);
      });
    };
    const onLeave = () => {
      abajo = null;
      m.onHover?.(null);
    };
    const enCampo = (e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName);
    const onKeyDown = (e) => {
      if (enCampo(e)) return;
      if (m.enc.activo) {
        if (e.code === 'KeyG' && !e.repeat) {
          m.enc.saludo = 2.5;
          m.salaEnc?.saludar();
          return;
        }
        if (e.code === 'KeyF' && !e.repeat) {
          m.golpearYo();
          return;
        }
        const a = TECLAS_ENC[e.code];
        if (!a) return;
        e.preventDefault();
        m.enc.teclas.add(a);
        return;
      }
      if (!m.walk.activo || !TECLAS[e.code]) return;
      e.preventDefault();
      m.walk.teclas.add(TECLAS[e.code]);
    };
    const onKeyUp = (e) => {
      if (TECLAS_ENC[e.code]) m.enc.teclas.delete(TECLAS_ENC[e.code]);
      if (TECLAS[e.code]) m.walk.teclas.delete(TECLAS[e.code]);
    };
    const onBlur = () => {
      m.walk.teclas.clear();
      m.enc.teclas.clear();
    };
    // rueda en Encuentro: acercar o alejar la cámara del personaje
    const onWheel = (e) => {
      if (!m.enc.activo) return;
      e.preventDefault();
      m.enc.dist = THREE.MathUtils.clamp(m.enc.dist * (e.deltaY > 0 ? 1.12 : 0.89), 1.6, 14);
    };
    // rueda en la vista aérea: zoom propio y suave (reemplaza al de OrbitControls, que va a saltos)
    const onWheelZoom = (e) => {
      if (m.enc.activo || m.walk.activo || !controls.enabled) return;
      e.preventDefault();
      e.stopPropagation(); // fase de captura: no llega al zoom de OrbitControls
      const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 800 : e.deltaY;
      m.zoomPend = THREE.MathUtils.clamp(m.zoomPend + THREE.MathUtils.clamp(d, -250, 250) * 0.0013, -2, 2);
      m.movidoEn = performance.now();
    };
    cont.addEventListener('wheel', onWheelZoom, { passive: false, capture: true });

    const el = renderer.domElement;
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('wheel', onWheel);
      cont.removeEventListener('wheel', onWheelZoom, { capture: true });
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      controls.dispose();
      liberar(scene);
      envTrab.dispose();
      renderer.dispose();
      cont.removeChild(el);
      motor.current = null;
    };
  }, []);

  // Cualquier actualización de la vista (selección, ocupación, personas, mapa de calor, cámara…) se dibuja
  useEffect(() => {
    if (motor.current) motor.current.sucio = true;
  });

  // Callbacks siempre al día sin recrear el motor
  useEffect(() => {
    if (!motor.current) return;
    motor.current.onSeleccionar = onSeleccionar;
    motor.current.onHover = onHover;
  }, [onSeleccionar, onHover]);

  // ---- Construir el almacén cuando cambia la configuración ----
  useEffect(() => {
    const m = motor.current;
    if (!m) return;
    if (m.grupo) {
      m.scene.remove(m.grupo);
      liberar(m.grupo);
    }
    const grupo = new THREE.Group();
    m.columnas3d = []; // columnas del edificio (para chocar en el modo Encuentro)
    m.muros3d = []; // tramos de muro de Médicos y Peligrosos (sin las puertas)
    const { anchoPosicion: A, altoNivel: H, fondoRack: F } = cfg.medidas;
    const dist = distribucion(cfg);
    const catalogo = generarCatalogo(cfg);
    const racks = listaRacks(cfg);
    const xRack = Object.fromEntries(dist.racks.map((r) => [r.rack, r.x0]));
    const altoMax = alturaMaxima(cfg) * H;

    // Piso general
    const anchoTotal = dist.xMax - dist.xMin;
    const largoTotal = dist.zMax - dist.zMin;
    grupo.add(plano(anchoTotal + 10, largoTotal + 6, '#cbd5e1', (dist.xMin + dist.xMax) / 2, (dist.zMin + dist.zMax) / 2, 0));

    // Pasillos del almacén principal y de peligrosos
    const matLinea = new THREE.MeshBasicMaterial({ color: '#facc15' });
    const franjas = [
      ...dist.pasillos.map((p) => ({ ...p, z0: -0.5, z1: p.z1 ?? dist.largo + 0.5 })),
      ...(dist.medicos?.pasillos || []),
      ...(dist.peligrosos?.pasillos || []).map((p) => ({ ...p, z0: dist.peligrosos.z0 + 0.3, z1: dist.peligrosos.z1 - 0.3 })),
    ];
    franjas.forEach((p) => {
      const w = p.x1 - p.x0;
      const l = p.z1 - p.z0;
      const zc = (p.z0 + p.z1) / 2;
      grupo.add(plano(w, l, '#94a3b8', p.x0 + w / 2, zc, 0.005));
      [p.x0 + 0.1, p.x1 - 0.1].forEach((x) => {
        const linea = new THREE.Mesh(new THREE.PlaneGeometry(0.08, l), matLinea);
        linea.rotation.x = -Math.PI / 2;
        linea.position.set(x, 0.01, zc);
        grupo.add(linea);
      });
    });

    // ---------- Pasillos de atrás y túneles (franjas a lo ancho, en X) ----------
    const franjaX = (f, color = '#94a3b8', y = 0.006) => {
      const w = f.x1 - f.x0;
      grupo.add(plano(w, f.z1 - f.z0, color, (f.x0 + f.x1) / 2, (f.z0 + f.z1) / 2, y));
      [f.z0 + 0.05, f.z1 - 0.05].forEach((z) => {
        const linea = new THREE.Mesh(new THREE.PlaneGeometry(w, 0.08), matLinea);
        linea.rotation.x = -Math.PI / 2;
        linea.position.set((f.x0 + f.x1) / 2, y + 0.006, z);
        grupo.add(linea);
      });
    };
    dist.pasillosAtras.forEach((f) => franjaX(f));
    dist.tuneles.forEach((t) => {
      franjaX(t, '#a5b4c8', 0.009);
      const et = etiqueta(t.texto, { escala: 0.5, fondo: 'rgba(71,85,105,0.92)' });
      et.position.set(t.x0 + 1.2, 1.2, (t.z0 + t.z1) / 2);
      grupo.add(et);
    });

    // ---------- Pasillo al frente de los racks (llega a la puerta de peligrosos) ----------
    if (dist.frente) {
      const f = dist.frente;
      const w = f.x1 - f.x0;
      grupo.add(plano(w, f.z1 - f.z0, '#94a3b8', (f.x0 + f.x1) / 2, (f.z0 + f.z1) / 2, 0.007));
      [f.z0 + 0.05, f.z1 - 0.05].forEach((z) => {
        const linea = new THREE.Mesh(new THREE.PlaneGeometry(w, 0.08), matLinea);
        linea.rotation.x = -Math.PI / 2;
        linea.position.set((f.x0 + f.x1) / 2, 0.013, z);
        grupo.add(linea);
      });
    }

    // ---------- Líneas peatonales (cebra blanca en el borde de los pasillos del contorno) ----------
    if (dist.peatonales?.length) {
      const PASO = 0.5; // una raya cada 0.5 m
      const GRUESO = 0.25;
      const rayas = [];
      dist.peatonales.forEach((f) => {
        const largo = f.eje === 'x' ? f.x1 - f.x0 : f.z1 - f.z0;
        const ancho = (f.eje === 'x' ? f.z1 - f.z0 : f.x1 - f.x0) - 0.2;
        if (ancho <= 0) return;
        const n = Math.floor(largo / PASO);
        const ini = (largo - n * PASO) / 2 + PASO / 2;
        for (let k = 0; k < n; k++) {
          const t = ini + k * PASO;
          rayas.push(f.eje === 'x'
            ? { x: f.x0 + t, z: (f.z0 + f.z1) / 2, sx: GRUESO, sz: ancho }
            : { x: (f.x0 + f.x1) / 2, z: f.z0 + t, sx: ancho, sz: GRUESO });
        }
      });
      if (rayas.length) {
        const geoRaya = new THREE.PlaneGeometry(1, 1);
        geoRaya.rotateX(-Math.PI / 2);
        const mRayas = new THREE.InstancedMesh(geoRaya, new THREE.MeshBasicMaterial({ color: '#ffffff' }), rayas.length);
        const tmp0 = new THREE.Object3D();
        rayas.forEach((r, k) => {
          tmp0.position.set(r.x, 0.016, r.z);
          tmp0.scale.set(r.sx, 1, r.sz);
          tmp0.updateMatrix();
          mRayas.setMatrixAt(k, tmp0.matrix);
        });
        grupo.add(mRayas);
      }
    }

    // ---------- Stage y rampas (al frente) ----------
    if (dist.stage) {
      const s = dist.stage;
      const wS = s.x1 - s.x0;
      const lS = s.z1 - s.z0;
      grupo.add(plano(wS, lS, '#d1fae5', s.x0 + wS / 2, (s.z0 + s.z1) / 2, 0.006));
      // borde del stage
      const borde = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(wS, lS)),
        new THREE.LineBasicMaterial({ color: '#059669' }),
      );
      borde.rotation.x = -Math.PI / 2;
      borde.position.set(s.x0 + wS / 2, 0.02, (s.z0 + s.z1) / 2);
      grupo.add(borde);
      const tS = etiqueta('STAGE', { escala: 2.4, fondo: 'rgba(5,150,105,0.9)' });
      tS.position.set(s.x0 + wS / 2, 3.5, (s.z0 + s.z1) / 2);
      grupo.add(tS);

      // Muro del frente (translúcido) con portones y niveladoras de rampa
      const altoMuro = Math.max(altoMax + 2, 7);
      const matMuro = new THREE.MeshStandardMaterial({ color: '#e2e8f0', transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
      // huecos del muro: portones de las rampas y la puerta del Lean Corner
      const huecosMuro = [
        ...s.rampas.map((r) => [r.xc - r.ancho / 2, r.xc + r.ancho / 2]),
        ...(dist.lean ? [[dist.lean.puerta.x0, dist.lean.puerta.x1]] : []),
      ].sort((a, b) => a[0] - b[0]);
      const cortes = [s.x0 - 2, ...huecosMuro.flat(), s.x1 + 2];
      for (let i = 0; i < cortes.length; i += 2) {
        const a = cortes[i];
        const b = cortes[i + 1];
        if (b - a < 0.05) continue;
        const muro = new THREE.Mesh(new THREE.BoxGeometry(b - a, altoMuro, 0.2), matMuro);
        muro.position.set((a + b) / 2, altoMuro / 2, s.z0);
        grupo.add(muro);
      }
      const altoPorton = 3.4;
      s.rampas.forEach((r) => {
        // dintel sobre el portón
        const dintel = new THREE.Mesh(new THREE.BoxGeometry(r.ancho, altoMuro - altoPorton, 0.2), matMuro);
        dintel.position.set(r.xc, altoPorton + (altoMuro - altoPorton) / 2, s.z0);
        grupo.add(dintel);
        // marco amarillo y negro del portón
        [-1, 1].forEach((lado) => grupo.add(caja(0.15, altoPorton, 0.3, '#facc15', r.xc + (lado * r.ancho) / 2, altoPorton / 2, s.z0)));
        grupo.add(caja(r.ancho + 0.3, 0.2, 0.3, '#facc15', r.xc, altoPorton, s.z0));
        // niveladora (rampa) hacia afuera, inclinada
        const rampa = caja(r.ancho * 0.85, 0.12, 2.6, '#475569', r.xc, 0.45, s.z0 - 1.3, { metalness: 0.4 });
        rampa.rotation.x = -0.12;
        grupo.add(rampa);
        // marca en el piso del stage frente a cada rampa
        grupo.add(plano(r.ancho * 0.85, Math.min(lS - 1, 8), '#a7f3d0', r.xc, s.z0 + Math.min(lS - 1, 8) / 2 + 0.3, 0.008));
        const tR = etiqueta(`R${r.numero}`, { escala: 1.3, fondo: 'rgba(30,41,59,0.9)' });
        tR.position.set(r.xc, altoPorton + 1, s.z0 + 0.3);
        grupo.add(tR);
      });
    }

    // ---------- Lean Corner (dentro del stage): módulos, tableros, logo, grilla, pasillo y puerta ----------
    if (dist.lean && dist.stage) {
      const ln = dist.lean;
      const wL = ln.x1 - ln.x0;
      const lL = ln.z1 - ln.z0;
      const xc = (ln.x0 + ln.x1) / 2;
      const zc = (ln.z0 + ln.z1) / 2;
      grupo.add(plano(wL, lL, '#e5e7eb', xc, zc, 0.011));
      const bordeL = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(wL, lL)), new THREE.LineBasicMaterial({ color: '#0f172a' }));
      bordeL.rotation.x = -Math.PI / 2;
      bordeL.position.set(xc, 0.03, zc);
      grupo.add(bordeL);
      const fr = ln.franja;
      grupo.add(plano(fr.x1 - fr.x0, fr.z1 - fr.z0, '#cbd5e1', (fr.x0 + fr.x1) / 2, (fr.z0 + fr.z1) / 2, 0.013));

      // pasillo peatonal (cebra) en tramos rectos y diagonales
      const rayasL = [];
      ln.cebras.forEach((c, i) => {
        const dx = c.b.x - c.a.x;
        const dz = c.b.z - c.a.z;
        const largo = Math.hypot(dx, dz);
        const ang = Math.atan2(dx, dz); // giro en Y: el largo del plano va a lo largo del tramo
        const base = plano(c.ancho, largo, '#1e5f7e', (c.a.x + c.b.x) / 2, (c.a.z + c.b.z) / 2, 0.015 + i * 0.001);
        base.rotation.set(-Math.PI / 2, ang, 0, 'YXZ'); // tendido en el piso y girado hacia el tramo
        grupo.add(base);
        const n = Math.max(1, Math.floor(largo / 0.5));
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) / n;
          rayasL.push({ x: c.a.x + dx * t, z: c.a.z + dz * t, ang, ancho: c.ancho - 0.2, y: 0.02 + i * 0.001 });
        }
      });
      if (rayasL.length) {
        const geoR = new THREE.PlaneGeometry(1, 1);
        geoR.rotateX(-Math.PI / 2);
        const mR = new THREE.InstancedMesh(geoR, new THREE.MeshBasicMaterial({ color: '#ffffff' }), rayasL.length);
        const tmpR = new THREE.Object3D();
        rayasL.forEach((r, k) => {
          tmpR.position.set(r.x, r.y, r.z);
          tmpR.rotation.set(0, r.ang, 0);
          tmpR.scale.set(r.ancho, 1, 0.25);
          tmpR.updateMatrix();
          mR.setMatrixAt(k, tmpR.matrix);
        });
        grupo.add(mR);
      }

      // logo pintado en el piso: hexágono blanco con el texto en rojo
      {
        const lg = ln.logo;
        const cv = document.createElement('canvas');
        const k = 512 / Math.max(lg.ancho, lg.largo);
        cv.width = Math.max(64, Math.round(lg.ancho * k));
        cv.height = Math.max(64, Math.round(lg.largo * k));
        const g = cv.getContext('2d');
        const [W, Hc] = [cv.width, cv.height];
        g.beginPath();
        [[0.5, 0.01], [0.99, 0.11], [0.99, 0.89], [0.5, 0.99], [0.01, 0.89], [0.01, 0.11]].forEach(([a, b], i) => (i ? g.lineTo(a * W, b * Hc) : g.moveTo(a * W, b * Hc)));
        g.closePath();
        g.fillStyle = lg.fondo || '#ffffff';
        g.fill();
        g.lineWidth = Math.max(3, W * 0.012);
        g.strokeStyle = '#111827';
        g.stroke();
        if (lg.texto) {
          g.save();
          g.translate(W / 2, Hc / 2);
          // 90° = igual que el plano 2D: el texto corre de punta a punta del hexágono
          const giro = (90 + (lg.giro ?? 0)) * (Math.PI / 180);
          g.rotate(giro);
          // texto a lo ancho del lienzo (giro 0/180) o a lo alto (90/270)
          const [aLo, aTr] = Math.abs(Math.sin(giro)) > 0.5 ? [Hc, W] : [W, Hc];
          const fs = Math.min(aTr * 0.6, (aLo * 0.8) / Math.max(lg.texto.length * 0.62, 1));
          g.font = `900 ${fs}px Arial Black, Arial, sans-serif`;
          g.fillStyle = lg.color || '#ef0000';
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText(lg.texto, 0, 0);
          g.restore();
        }
        const tex = new THREE.CanvasTexture(cv);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        const piso = plano(lg.ancho, lg.largo, '#ffffff', lg.x, lg.z, 0.018, { map: tex, transparent: true });
        if (ln.haciaMuro > 0) piso.rotation.z = Math.PI; // del lado final, girado para que se lea igual
        grupo.add(piso);
      }

      // grilla amarilla en el piso
      {
        const gr = ln.grilla;
        const matY = new THREE.MeshBasicMaterial({ color: '#facc15' });
        const lineaY = (w, l, x, z) => {
          const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), matY);
          m.rotation.x = -Math.PI / 2;
          m.position.set(x, 0.019, z);
          grupo.add(m);
        };
        for (let i = 0; i <= gr.cols; i++) lineaY(0.08, gr.z1 - gr.z0, gr.x0 + ((gr.x1 - gr.x0) * i) / gr.cols, (gr.z0 + gr.z1) / 2);
        for (let i = 0; i <= gr.filas; i++) lineaY(gr.x1 - gr.x0, 0.08, (gr.x0 + gr.x1) / 2, gr.z0 + ((gr.z1 - gr.z0) * i) / gr.filas);
      }

      // tableros (pizarras sobre patas), con la cara hacia el logo
      {
        const cv = document.createElement('canvas');
        cv.width = 512;
        cv.height = 256;
        const g = cv.getContext('2d');
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, 512, 256);
        g.fillStyle = '#1e5f7e';
        g.fillRect(0, 0, 512, 34);
        g.fillStyle = '#ffffff';
        g.font = 'bold 22px Segoe UI, Arial';
        g.fillText('LEAN · KPI · 5S', 14, 25);
        g.strokeStyle = '#cbd5e1';
        g.lineWidth = 2;
        for (let i = 0; i < 4; i++) g.strokeRect(14 + i * 124, 46, 114, 96);
        const cols = ['#16a34a', '#eab308', '#dc2626', '#2563eb'];
        for (let i = 0; i < 4; i++) {
          for (let b = 0; b < 5; b++) {
            const h = 20 + ((i * 7 + b * 13) % 60);
            g.fillStyle = cols[(i + b) % 4];
            g.fillRect(24 + i * 124 + b * 20, 136 - h, 14, h);
          }
        }
        g.fillStyle = '#e2e8f0';
        for (let i = 0; i < 6; i++) g.fillRect(14, 156 + i * 16, 484, 8);
        const texT = new THREE.CanvasTexture(cv);
        texT.colorSpace = THREE.SRGBColorSpace;
        const matCara = new THREE.MeshStandardMaterial({ map: texT, roughness: 0.6 });
        const matMarco = new THREE.MeshStandardMaterial({ color: '#1e5f7e', roughness: 0.6 });
        const matPata = new THREE.MeshStandardMaterial({ color: '#94a3b8', metalness: 0.5, roughness: 0.4 });
        ln.tableros.forEach((t) => {
          const largo = (t.eje === 'x' ? t.x1 - t.x0 : t.z1 - t.z0) - 0.1;
          const cx = (t.x0 + t.x1) / 2;
          const cz = (t.z0 + t.z1) / 2;
          const tg = new THREE.Group();
          // cara hacia el logo: el +Z local del grupo apunta al logo
          const haciaX = ln.logo.x - cx;
          const haciaZ = ln.logo.z - cz;
          tg.rotation.y = t.eje === 'x' ? (haciaZ >= 0 ? 0 : Math.PI) : (haciaX >= 0 ? Math.PI / 2 : -Math.PI / 2);
          tg.position.set(cx, 0, cz);
          const marco = new THREE.Mesh(new THREE.BoxGeometry(largo, 1.25, 0.06), [matMarco, matMarco, matMarco, matMarco, matCara, matMarco]);
          marco.position.y = 1.45;
          tg.add(marco);
          [-1, 1].forEach((sgn) => {
            const pata = new THREE.Mesh(new THREE.BoxGeometry(0.05, 2.1, 0.05), matPata);
            pata.position.set(sgn * (largo / 2 - 0.05), 1.05, -0.05);
            tg.add(pata);
            const pie = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.04, 0.6), matPata);
            pie.position.set(sgn * (largo / 2 - 0.05), 0.02, -0.05);
            tg.add(pie);
          });
          grupo.add(tg);
        });
      }

      // módulos de los trabajadores: escritorio con monitor contra el muro y silla
      {
        const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, ...extra });
        const mTapa = mat('#f1f5f9');
        const mAzul = mat('#5ec8f2');
        const mPantallaPriv = mat('#94a3b8');
        const mNegro = mat('#111827', { roughness: 0.4 });
        const mSilla = mat('#1f2937');
        const mTeclado = mat('#334155');
        const P = (geo, m, x, y, z, g) => {
          const o = new THREE.Mesh(geo, m);
          o.position.set(x, y, z);
          g.add(o);
          return o;
        };
        ln.modulos.forEach((m) => {
          const { dx, dz } = m.silla;
          const g = new THREE.Group();
          // grupo local: escritorio a lo largo de X, muro en -Z, silla hacia +Z
          let largo;
          if (dx) {
            largo = Math.min(m.z1 - m.z0 - 0.15, 1.6);
            g.position.set(dx < 0 ? m.x0 : m.x1, 0, (m.z0 + m.z1) / 2);
          } else {
            largo = Math.min(m.x1 - m.x0 - 0.15, 1.6);
            g.position.set((m.x0 + m.x1) / 2, 0, dz < 0 ? m.z0 : m.z1);
          }
          g.rotation.y = Math.atan2(-dx, -dz);
          const fondoE = 0.75;
          P(new THREE.BoxGeometry(largo, 0.04, fondoE), mTapa, 0, 0.74, fondoE / 2 + 0.05, g);
          [-1, 1].forEach((sgn) => P(new THREE.BoxGeometry(0.04, 0.72, fondoE), mAzul, sgn * (largo / 2 - 0.02), 0.36, fondoE / 2 + 0.05, g));
          P(new THREE.BoxGeometry(largo, 0.5, 0.03), mAzul, 0, 0.42, 0.08, g);
          P(new THREE.BoxGeometry(largo, 0.45, 0.04), mPantallaPriv, 0, 0.99, 0.06, g);
          P(new THREE.BoxGeometry(0.56, 0.34, 0.03), mNegro, 0, 1.03, 0.3, g);
          P(new THREE.BoxGeometry(0.05, 0.2, 0.05), mNegro, 0, 0.85, 0.27, g);
          P(new THREE.BoxGeometry(0.45, 0.02, 0.15), mTeclado, 0, 0.77, 0.55, g);
          // silla
          const zs = fondoE + 0.45;
          P(new THREE.BoxGeometry(0.5, 0.08, 0.5), mSilla, 0, 0.47, zs, g);
          P(new THREE.BoxGeometry(0.48, 0.55, 0.07), mSilla, 0, 0.82, zs + 0.24, g);
          P(new THREE.CylinderGeometry(0.03, 0.03, 0.4, 8), mNegro, 0, 0.24, zs, g);
          P(new THREE.BoxGeometry(0.55, 0.04, 0.06), mNegro, 0, 0.03, zs, g);
          P(new THREE.BoxGeometry(0.06, 0.04, 0.55), mNegro, 0, 0.03, zs, g);
          grupo.add(g);
        });
      }

      // tótem HCO e impresora en el hueco entre los módulos 2 y 3, con franja amarilla en el piso
      if (ln.totem) {
        const tt = ln.totem;
        const zn = tt.zona;
        const amarillo = new THREE.MeshBasicMaterial({ color: '#facc15' });
        const linea = (w, l, x, z) => {
          const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), amarillo);
          m.rotation.x = -Math.PI / 2;
          m.position.set(x, 0.019, z);
          grupo.add(m);
        };
        const xi = ln.haciaMuro < 0 ? zn.x1 : zn.x0; // borde del lado de adentro (el del muro queda contra la pared)
        linea(0.08, zn.z1 - zn.z0, xi, (zn.z0 + zn.z1) / 2);
        [zn.z0, zn.z1].forEach((z) => linea(zn.x1 - zn.x0, 0.08, (zn.x0 + zn.x1) / 2, z));
        const rotY = tt.haciaAdentro > 0 ? Math.PI / 2 : -Math.PI / 2; // +Z local mira hacia adentro del stage
        const std = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...extra });

        if (tt.totem) {
          // pantalla: login de HCO
          const cv = document.createElement('canvas');
          cv.width = 256;
          cv.height = 512;
          const g = cv.getContext('2d');
          const grad = g.createLinearGradient(0, 0, 0, 512);
          grad.addColorStop(0, '#0b2a6b');
          grad.addColorStop(0.45, '#1d4ed8');
          grad.addColorStop(1, '#e0f2fe');
          g.fillStyle = grad;
          g.fillRect(0, 0, 256, 512);
          g.fillStyle = '#ffffff';
          g.textAlign = 'center';
          g.font = '900 64px Arial Black, Arial, sans-serif';
          g.fillText(tt.texto || 'HCO', 128, 110);
          g.font = '15px Segoe UI, Arial';
          g.fillText('Herramientas de', 128, 140);
          g.fillText('Control Operacional', 128, 158);
          g.fillStyle = 'rgba(255,255,255,0.94)';
          g.fillRect(24, 200, 208, 250);
          g.fillStyle = '#0f172a';
          g.font = 'bold 18px Segoe UI, Arial';
          g.fillText('Bienvenido', 128, 245);
          g.fillStyle = '#e2e8f0';
          g.fillRect(40, 270, 176, 30);
          g.fillRect(40, 312, 176, 30);
          g.fillStyle = '#1d4ed8';
          g.fillRect(40, 380, 176, 34);
          g.fillStyle = '#ffffff';
          g.font = 'bold 14px Segoe UI, Arial';
          g.fillText('INICIAR SESIÓN', 128, 402);
          const texP = new THREE.CanvasTexture(cv);
          texP.colorSpace = THREE.SRGBColorSpace;

          // cuerpo: franja superior con "3M" y texto abajo
          const cvC = document.createElement('canvas');
          cvC.width = 128;
          cvC.height = 512;
          const gc = cvC.getContext('2d');
          gc.fillStyle = tt.color;
          gc.fillRect(0, 0, 128, 512);
          gc.fillStyle = '#ffffff';
          gc.textAlign = 'center';
          gc.font = '900 26px Arial Black, Arial, sans-serif';
          gc.fillText(ln.logo.texto || '', 64, 24);
          gc.font = 'bold 11px Segoe UI, Arial';
          gc.fillText('Innovamos y', 64, 448);
          gc.fillText('automatizamos', 64, 462);
          gc.fillText('nuestros procesos', 64, 476);
          const texC = new THREE.CanvasTexture(cvC);
          texC.colorSpace = THREE.SRGBColorSpace;
          const mRojo = std(tt.color);
          const mFrente = std('#ffffff', { map: texC });

          const tg = new THREE.Group();
          tg.position.set(tt.totem.x, 0, tt.totem.z);
          tg.rotation.y = rotY;
          const [ancho, alto, fondo] = [0.7, 2.0, 0.3];
          const cuerpo = new THREE.Mesh(new THREE.BoxGeometry(ancho, alto, fondo), [mRojo, mRojo, mRojo, mRojo, mFrente, mRojo]);
          cuerpo.position.y = 0.06 + alto / 2;
          tg.add(cuerpo);
          const base = new THREE.Mesh(new THREE.BoxGeometry(ancho + 0.08, 0.06, fondo + 0.12), std('#111827'));
          base.position.y = 0.03;
          tg.add(base);
          const pantalla = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 1.05), new THREE.MeshBasicMaterial({ map: texP }));
          pantalla.position.set(0, 0.06 + alto * 0.62, fondo / 2 + 0.003);
          tg.add(pantalla);
          grupo.add(tg);
          const tT = etiqueta(`Tótem ${tt.texto || 'HCO'}`, { escala: 0.6, fondo: 'rgba(15,59,87,0.92)' });
          tT.position.set(tt.totem.x, 2.5, tt.totem.z);
          grupo.add(tT);
        }

        if (tt.impresora) {
          const ig = new THREE.Group();
          ig.position.set(tt.impresora.x, 0, tt.impresora.z);
          ig.rotation.y = rotY;
          const mBlanco = std('#f1f5f9');
          const mGris = std('#475569');
          const mOscuro = std('#1f2937');
          const P = (sx, sy, sz, m, x, y, z) => {
            const o = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), m);
            o.position.set(x, y, z);
            ig.add(o);
          };
          P(0.56, 0.1, 0.6, mOscuro, 0, 0.08, 0); // base con ruedas
          [-1, 1].forEach((a) => [-1, 1].forEach((b) => P(0.06, 0.04, 0.06, mOscuro, a * 0.24, 0.02, b * 0.25)));
          P(0.52, 0.62, 0.56, mBlanco, 0, 0.44, 0); // bandejas
          [0.27, 0.45, 0.63].forEach((y) => P(0.53, 0.012, 0.57, mGris, 0, y, 0.001));
          P(0.5, 0.36, 0.54, mBlanco, 0, 0.93, 0); // cuerpo
          P(0.5, 0.06, 0.4, mOscuro, 0, 1.14, -0.04); // escáner
          P(0.14, 0.1, 0.02, mOscuro, 0.14, 1.0, 0.28); // panel
          grupo.add(ig);
        }
      }

      // puerta en el muro del frente (marco amarillo y negro)
      {
        const pu = ln.puerta;
        const s = dist.stage;
        const altoP = 2.2;
        const pc = (pu.x0 + pu.x1) / 2;
        [pu.x0, pu.x1].forEach((x) => grupo.add(caja(0.1, altoP, 0.3, '#facc15', x, altoP / 2, s.z0)));
        grupo.add(caja(pu.x1 - pu.x0 + 0.1, 0.12, 0.3, '#facc15', pc, altoP, s.z0));
        const altoMuroL = Math.max(altoMax + 2, 7);
        const dintel = new THREE.Mesh(
          new THREE.BoxGeometry(pu.x1 - pu.x0, altoMuroL - altoP, 0.2),
          new THREE.MeshStandardMaterial({ color: '#e2e8f0', transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
        );
        dintel.position.set(pc, altoP + (altoMuroL - altoP) / 2, s.z0);
        grupo.add(dintel);
        const tP = etiqueta('PUERTA', { escala: 0.7, fondo: 'rgba(15,59,87,0.92)' });
        tP.position.set(pc, altoP + 0.6, s.z0 + 0.3);
        grupo.add(tP);
      }

      const tL = etiqueta('LEAN CORNER', { escala: 1.6, fondo: 'rgba(15,59,87,0.92)' });
      tL.position.set(xc, 3.6, zc);
      grupo.add(tL);
    }

    // ---------- Almacén de peligrosos (según el plano) ----------
    // Entre la pared del almacén y la puerta de ingreso: aire libre (sin piso, muros ni techo).
    // Zona roja: peligrosos, desde la línea de la puerta de ingreso hacia afuera.
    if (dist.peligrosos) {
      const p = dist.peligrosos;
      const lP = p.z1 - p.z0;
      const rojo = p.rojo;
      grupo.add(plano(rojo.x1 - rojo.x0, lP, '#fee2e2', (rojo.x0 + rojo.x1) / 2, (p.z0 + p.z1) / 2, 0.005));
      const altoMuro = Math.max(...cfg.peligrosos.racks.map((r) => r.niveles), 3) * H + 1.2;
      const matMuro = new THREE.MeshStandardMaterial({ color: '#dc2626', transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false });
      const bordeRojo = new THREE.LineBasicMaterial({ color: '#b91c1c' });
      const bordeGris = new THREE.LineBasicMaterial({ color: '#475569' });
      const PUERTA = 2.4;
      // muro de a → b (en X o en Z), dejando huecos [h0, h1] para puertas
      const muro = (eje, fijo, a, b, huecos = [], mat = matMuro, alto = altoMuro) => {
        const matBorde = mat === matMuro ? bordeRojo : bordeGris; // otros materiales: borde gris
        const cortes = [a, ...huecos.flat(), b];
        for (let i = 0; i < cortes.length; i += 2) {
          const [c0, c1] = [cortes[i], cortes[i + 1]];
          if (c1 - c0 < 0.05) continue;
          const largo = c1 - c0;
          const m3 = new THREE.Mesh(new THREE.BoxGeometry(eje === 'x' ? largo : 0.2, alto, eje === 'x' ? 0.2 : largo), mat);
          m3.position.set(eje === 'x' ? (c0 + c1) / 2 : fijo, alto / 2, eje === 'x' ? fijo : (c0 + c1) / 2);
          grupo.add(m3);
          m.muros3d.push(eje === 'x' ? { x0: c0, x1: c1, z0: fijo - 0.1, z1: fijo + 0.1 } : { x0: fijo - 0.1, x1: fijo + 0.1, z0: c0, z1: c1 });
          const borde = new THREE.LineSegments(new THREE.EdgesGeometry(m3.geometry), matBorde);
          borde.position.copy(m3.position);
          grupo.add(borde);
        }
        // dintel sobre cada puerta
        huecos.forEach(([h0, h1]) => {
          const dintel = new THREE.Mesh(new THREE.BoxGeometry(eje === 'x' ? h1 - h0 : 0.2, alto - 2.6, eje === 'x' ? 0.2 : h1 - h0), mat);
          dintel.position.set(eje === 'x' ? (h0 + h1) / 2 : fijo, 2.6 + (alto - 2.6) / 2, eje === 'x' ? fijo : (h0 + h1) / 2);
          grupo.add(dintel);
        });
      };
      const zPuerta = p.zPuerta;
      const hueco = [[zPuerta - PUERTA / 2, zPuerta + PUERTA / 2]];
      // Pasillo al aire libre: de la puerta del almacén a la puerta de peligrosos
      const pi = p.pasilloIngreso;
      if (pi) {
        const wI = pi.x1 - pi.x0;
        const lI = pi.z1 - pi.z0;
        grupo.add(plano(wI, lI, '#94a3b8', (pi.x0 + pi.x1) / 2, (pi.z0 + pi.z1) / 2, 0.006));
        [pi.z0 + 0.08, pi.z1 - 0.08].forEach((z) => {
          const linea = new THREE.Mesh(new THREE.PlaneGeometry(wI, 0.08), new THREE.MeshBasicMaterial({ color: '#facc15' }));
          linea.rotation.x = -Math.PI / 2;
          linea.position.set((pi.x0 + pi.x1) / 2, 0.012, z);
          grupo.add(linea);
        });
        // flechas en el piso hacia peligrosos
        const n = Math.max(1, Math.floor(wI / 2.2));
        for (let k = 0; k < n; k++) {
          const flecha = new THREE.Mesh(
            new THREE.CircleGeometry(0.35, 3),
            new THREE.MeshBasicMaterial({ color: '#ffffff' }),
          );
          flecha.rotation.set(-Math.PI / 2, 0, p.s < 0 ? Math.PI : 0); // apunta hacia afuera (a peligrosos)
          flecha.position.set(p.pared + p.s * (wI * (k + 0.5)) / n, 0.014, (pi.z0 + pi.z1) / 2);
          grupo.add(flecha);
        }
      }
      // Entre el almacén y peligrosos es aire libre (sin techo ni muros): solo se marcan las puertas.
      // Peligrosos (rojo): muro de la puerta de ingreso, frente, fondo y exterior
      muro('z', p.lineaIngreso, p.z0, p.z1, hueco);
      muro('x', p.z0, rojo.x0, rojo.x1);
      muro('x', p.z1, rojo.x0, rojo.x1);
      muro('z', p.exterior, p.z0, p.z1);
      // marcos de las dos puertas
      [[p.pared, 'Salida al almacén'], [p.lineaIngreso, 'Ingreso a peligrosos']].forEach(([xp, texto]) => {
        [-1, 1].forEach((l) => grupo.add(caja(0.25, 2.6, 0.12, '#facc15', xp, 1.3, zPuerta + (l * PUERTA) / 2)));
        grupo.add(caja(0.25, 0.15, PUERTA + 0.12, '#facc15', xp, 2.6, zPuerta));
        const t = etiqueta(texto, { escala: 0.8, fondo: 'rgba(30,41,59,0.9)' });
        t.position.set(xp, 3.1, zPuerta);
        grupo.add(t);
      });
      const tP = etiqueta('PELIGROSOS', { escala: 1.8, fondo: 'rgba(220,38,38,0.92)' });
      tP.position.set((rojo.x0 + rojo.x1) / 2, altoMuro + 1.6, p.z0 - 0.5);
      grupo.add(tP);
    }

    // ---------- Almacén de médicos (detrás de los racks 01–06) ----------
    if (dist.medicos) {
      const md = dist.medicos;
      grupo.add(plano(md.x1 - md.x0, md.z1 - md.z0, '#e0f2fe', (md.x0 + md.x1) / 2, (md.z0 + md.z1) / 2, 0.004));
      const alto = Math.max(...cfg.medicos.racks.map((r) => r.niveles), 3) * H + 1.2;
      const matM = new THREE.MeshStandardMaterial({ color: '#0284c7', transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false });
      const bordeM = new THREE.LineBasicMaterial({ color: '#0369a1' });
      const PUERTA = 2.4;
      // cada hueco: [desde, hasta, alto de la puerta (2.6 por defecto)]
      const muroM = (eje, fijo, a, b, huecos = []) => {
        const cortes = [a, ...huecos.flatMap(([h0, h1]) => [h0, h1]), b];
        for (let i = 0; i < cortes.length; i += 2) {
          const [c0, c1] = [cortes[i], cortes[i + 1]];
          if (c1 - c0 < 0.05) continue;
          const m3 = new THREE.Mesh(new THREE.BoxGeometry(eje === 'x' ? c1 - c0 : 0.2, alto, eje === 'x' ? 0.2 : c1 - c0), matM);
          m3.position.set(eje === 'x' ? (c0 + c1) / 2 : fijo, alto / 2, eje === 'x' ? fijo : (c0 + c1) / 2);
          grupo.add(m3);
          m.muros3d.push(eje === 'x' ? { x0: c0, x1: c1, z0: fijo - 0.1, z1: fijo + 0.1 } : { x0: fijo - 0.1, x1: fijo + 0.1, z0: c0, z1: c1 });
          const borde = new THREE.LineSegments(new THREE.EdgesGeometry(m3.geometry), bordeM);
          borde.position.copy(m3.position);
          grupo.add(borde);
        }
        huecos.forEach(([h0, h1, hP = 2.6]) => {
          const dintel = new THREE.Mesh(new THREE.BoxGeometry(eje === 'x' ? h1 - h0 : 0.2, alto - hP, eje === 'x' ? 0.2 : h1 - h0), matM);
          dintel.position.set(eje === 'x' ? (h0 + h1) / 2 : fijo, hP + (alto - hP) / 2, eje === 'x' ? fijo : (h0 + h1) / 2);
          grupo.add(dintel);
        });
      };
      // Puerta rápida de máquinas: lona azul enrollable con dos visores, guías y tambor negros,
      // y bolardos amarillos a cada lado (del lado del almacén).
      const ALTO_MAQ = 3.6;
      const puertaMaquinas = (xc, z, ancho) => {
        const lona = caja(ancho, ALTO_MAQ - 0.1, 0.06, '#1e88e5', xc, (ALTO_MAQ - 0.1) / 2, z, { transparent: true, opacity: 0.85, roughness: 0.5 });
        grupo.add(lona);
        // franja inferior oscura de la lona
        grupo.add(caja(ancho, 0.12, 0.08, '#0f172a', xc, 0.06, z));
        // visores
        [-1, 1].forEach((l) => {
          grupo.add(caja(ancho * 0.28, 0.55, 0.08, '#cbd5e1', xc + (l * ancho) / 4.2, 1.55, z, { transparent: true, opacity: 0.6, metalness: 0.3 }));
          grupo.add(caja(ancho * 0.28 + 0.06, 0.61, 0.07, '#0f172a', xc + (l * ancho) / 4.2, 1.55, z));
        });
        // guías laterales y tambor superior
        [-1, 1].forEach((l) => grupo.add(caja(0.14, ALTO_MAQ, 0.22, '#111827', xc + (l * (ancho / 2 + 0.07)), ALTO_MAQ / 2, z)));
        const tambor = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, ancho + 0.5, 20), new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.5 }));
        tambor.rotation.z = Math.PI / 2;
        tambor.position.set(xc, ALTO_MAQ + 0.2, z - 0.15);
        grupo.add(tambor);
        // bolardos amarillos del lado del almacén
        [-1, 1].forEach((l) => {
          const bol = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.4, 14), new THREE.MeshStandardMaterial({ color: '#facc15', roughness: 0.5 }));
          bol.position.set(xc + l * (ancho / 2 + 0.35), 0.7, z - 0.35);
          grupo.add(bol);
        });
        const t = etiqueta('Ingreso a médicos · Máquinas', { escala: 0.7, fondo: 'rgba(30,41,59,0.9)' });
        t.position.set(xc, ALTO_MAQ + 0.9, z);
        grupo.add(t);
      };
      // Puerta de personas: hoja gris con marco, manija y letrero de salida verde
      const ALTO_PER = 2.15;
      const puertaPersonas = (xc, z, ancho) => {
        grupo.add(caja(ancho - 0.06, ALTO_PER - 0.04, 0.05, '#9ca3af', xc, (ALTO_PER - 0.04) / 2, z, { roughness: 0.6, metalness: 0.2 }));
        [-1, 1].forEach((l) => grupo.add(caja(0.06, ALTO_PER, 0.14, '#4b5563', xc + (l * ancho) / 2, ALTO_PER / 2, z)));
        grupo.add(caja(ancho + 0.06, 0.06, 0.14, '#4b5563', xc, ALTO_PER, z));
        // manija (del lado del almacén)
        grupo.add(caja(0.14, 0.04, 0.05, '#e5e7eb', xc - ancho / 2 + 0.18, 1.05, z - 0.06, { metalness: 0.7 }));
        // marca amarilla en el piso, delante de la puerta
        grupo.add(plano(ancho + 0.4, 0.9, '#facc15', xc, z - 0.5, 0.009));
        const t = etiqueta('Personas', { escala: 0.55, fondo: 'rgba(21,128,61,0.92)' });
        t.position.set(xc, ALTO_PER + 0.45, z);
        grupo.add(t);
      };
      const marcoX = (xc, z, texto) => {
        [-1, 1].forEach((l) => grupo.add(caja(0.12, 2.6, 0.25, '#facc15', xc + (l * PUERTA) / 2, 1.3, z)));
        grupo.add(caja(PUERTA + 0.12, 0.15, 0.25, '#facc15', xc, 2.6, z));
        const t = etiqueta(texto, { escala: 0.7, fondo: 'rgba(30,41,59,0.9)' });
        t.position.set(xc, 3.1, z);
        grupo.add(t);
      };
      const hueco = (xc) => [xc - PUERTA / 2, xc + PUERTA / 2];
      const c = md.cuarto;
      // muro de adelante con la puerta de ingreso y la "Puerta 1" del cuarto
      // ingreso: puerta de máquinas y puerta de personas
      const aM = md.anchoPuerta || PUERTA;
      const aP = md.anchoPuertaPersonas || 1;
      const huecosFrente = [
        [md.xPuerta - aM / 2, md.xPuerta + aM / 2, ALTO_MAQ],
        ...(md.xPuertaPersonas != null ? [[md.xPuertaPersonas - aP / 2, md.xPuertaPersonas + aP / 2, ALTO_PER]] : []),
        ...(c ? [hueco(c.xPuerta)] : []),
      ].sort((a, b) => a[0] - b[0]);
      muroM('x', md.z0, md.x0, md.x1, huecosFrente);
      muroM('x', md.z1, md.x0, md.x1);
      muroM('z', md.x0, md.z0, md.z1);
      muroM('z', md.x1, md.z0, md.z1);
      puertaMaquinas(md.xPuerta, md.z0, aM);
      if (md.xPuertaPersonas != null) puertaPersonas(md.xPuertaPersonas, md.z0, aP);
      if (c) {
        // cuarto de los racks 36 y 37: muro del lado de M1 y muro del fondo con puerta
        if (c.x0 > md.x0 + 0.3) muroM('z', c.x0, c.z0, c.z1);
        if (c.x1 < md.x1 - 0.3) muroM('z', c.x1, c.z0, c.z1);
        muroM('x', c.z1, c.x0, c.x1, [hueco(c.xPuerta)]);
        marcoX(c.xPuerta, md.z0, 'Puerta 1');
        marcoX(c.xPuerta, c.z1, 'Puerta');
      }
      const tM = etiqueta('MÉDICOS', { escala: 1.8, fondo: 'rgba(3,105,161,0.92)' });
      tM.position.set((md.x0 + md.x1) / 2, alto + 1.6, md.z1 + 0.5);
      grupo.add(tM);
    }

    // ---------- Datos de cada profundidad ----------
    const infos = {};
    racks.forEach((r) => {
      infos[r] = {};
      const [pD, pH] = rangoProfundidades(cfg, r);
      for (let p = pD; p <= pH; p++) infos[r][p] = infoProfundidad(cfg, r, p);
    });

    // ---------- Estructura: parantes y vigas ----------
    let nParantes = 0;
    let nVigas = 0;
    racks.forEach((r) => {
      const [pD, pH] = rangoProfundidades(cfg, r);
      nParantes += (pH - pD + 2 + columnasDeRack(cfg, r).length) * 4 + 20; // x4: parantes cortados por rackbays
      for (let p = pD; p <= pH; p++) {
        const i = infos[r][p];
        if (!i.inactiva) nVigas += (i.niveles - i.desde + 2) * 2;
      }
      puentesSoloVigas(cfg, r).forEach((v) => (nVigas += v.alturas.length * 2));
    });
    const geoCaja = new THREE.BoxGeometry(1, 1, 1);
    const parantes = new THREE.InstancedMesh(geoCaja, new THREE.MeshStandardMaterial({ color: COLOR_ESTRUCTURA, metalness: 0.3, roughness: 0.6 }), Math.max(nParantes, 1));
    const vigas = new THREE.InstancedMesh(geoCaja, new THREE.MeshStandardMaterial({ color: COLOR_VIGA, roughness: 0.6 }), Math.max(nVigas, 1));
    const tmp = new THREE.Object3D();
    let ip = 0;
    let iv = 0;
    racks.forEach((r) => {
      const [pD, pH] = rangoProfundidades(cfg, r);
      const x0 = xRack[r];
      const alto = (p) => {
        const a = infos[r][p];
        return a && !a.inactiva ? a.altura : 0;
      };
      // libre abajo por puente (0 si no hay puente)
      const libre = (p) => {
        const a = infos[r][p];
        return a && !a.inactiva && a.puente ? a.libres : 0;
      };
      const parante = (z, h, y0 = 0) => {
        const hp = Math.max(h - y0, 0.01);
        [x0 + 0.04, x0 + F - 0.04].forEach((x) => {
          tmp.position.set(x, y0 + hp / 2, z * A);
          tmp.scale.set(0.08, hp, 0.08);
          tmp.updateMatrix();
          parantes.setMatrixAt(ip++, tmp.matrix);
        });
      };
      // puentes con ubicaciones anchas: sin parantes intermedios por profundidad, sino en los bordes de cada ubicación
      const anchoEn = (p) => {
        const a = infos[r][p];
        return a && !a.inactiva && (a.span.n > 1 || a.sinArriba);
      };
      for (let p = pD; p <= pH; p++) {
        const a = infos[r][p];
        if (a.inactiva || a.span.n <= 1 || a.span.k !== 0) continue;
        for (let k = 1; k < a.span.n; k++) parante(a.span.inicio + k * a.span.ancho, a.altura * H, a.libres * H);
      }
      for (let b = pD - 1; b <= pH; b++) {
        if (anchoEn(b) && anchoEn(b + 1) && infos[r][b].puente && infos[r][b + 1].puente) continue;
        const sB = infos[r][b]?.span;
        const sB1 = infos[r][b + 1]?.span;
        const zFin = b >= pD ? sB.inicio + sB.ancho : null; // donde termina b
        const zIni = b + 1 <= pH ? sB1.inicio : null; // donde empieza b+1
        if (zFin != null && zIni != null && Math.abs(zFin - zIni) > 0.001) {
          // hay una columna en medio: cada lado lleva su propio parante
          parante(zFin, alto(b) * H || 0.01);
          parante(zIni, alto(b + 1) * H || 0.01);
          continue;
        }
        const h = Math.max(alto(b), alto(b + 1)) * H || 0.01;
        // Dentro de un rackbay (entre dos de sus profundidades) el parante no cruza las cajas:
        // se corta a la altura del rackbay (queda abajo y arriba).
        const rbA = infos[r][b]?.rackbay;
        const rbB = infos[r][b + 1]?.rackbay;
        if (rbA && rbB && String(rbA.rack) === String(rbB.rack) && rbA.desde === rbB.desde) {
          const ia = infos[r][b];
          const y0 = ia.bases[rbA.nivel - 1] * H;
          const y1 = (ia.bases[rbA.nivel - 1] + ia.alturas[rbA.nivel - 1]) * H;
          parante(zFin, y0, 0);
          if (h > y1 + 0.01) parante(zFin, h, y1);
          continue;
        }
        // Entre dos profundidades del mismo puente no hay parante en el paso de personas:
        // arranca arriba del paso libre. En los bordes del puente sí llega al piso.
        parante(zFin ?? zIni, h, Math.min(libre(b), libre(b + 1)) * H);
      }
      for (let p = pD; p <= pH; p++) {
        const i = infos[r][p];
        if (i.inactiva || i.sinArriba) continue;
        const ys = [];
        for (let n = i.desde; n <= i.niveles; n++) ys.push(i.bases[n - 1] * H);
        ys.push(i.altura * H);
        ys.forEach((y0) => {
          if (y0 < 0.01) return; // sin viga en el piso
          [x0 + 0.04, x0 + F - 0.04].forEach((x) => {
            tmp.position.set(x, y0, (i.span.inicio + i.span.ancho / 2) * A);
            tmp.scale.set(0.07, 0.12, i.span.ancho * A - 0.04);
            tmp.updateMatrix();
            vigas.setMatrixAt(iv++, tmp.matrix);
          });
        });
      }
    });
    // puentes sin ubicaciones: solo las vigas de amarre de lado a lado del paso
    racks.forEach((r) => {
      const x0 = xRack[r];
      puentesSoloVigas(cfg, r).forEach((v) => {
        v.alturas.forEach((y0) => {
          [x0 + 0.04, x0 + F - 0.04].forEach((x) => {
            tmp.position.set(x, y0 * H, (v.inicio + v.ancho / 2) * A);
            tmp.scale.set(0.07, 0.12, v.ancho * A - 0.04);
            tmp.updateMatrix();
            vigas.setMatrixAt(iv++, tmp.matrix);
          });
        });
      });
    });
    parantes.count = ip;
    vigas.count = iv;
    grupo.add(parantes, vigas);
    // materiales de la estructura: con el mapa de anomalías se vuelven translúcidos (como los muros)
    m.matsEstructura = [parantes.material, vigas.material];

    // ---------- Cargas + cajas invisibles de clic ----------
    // Cada ubicación lleva 1 a 4 pallets, uno al lado del otro a lo largo de la profundidad.
    const total = Math.max(catalogo.length, 1);
    // en un rackbay cada carril lleva 3 cajas en fila (de atrás hacia el pasillo)
    const CAJAS_CARRIL = 3;
    const totalPallets = Math.max(catalogo.reduce((s, u) => s + (u.rackbay ? CAJAS_CARRIL : u.pallets || 1), 0), 1);
    const cargas = new THREE.InstancedMesh(geoCaja, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85 }), totalPallets);
    const clic = new THREE.InstancedMesh(geoCaja, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }), total);
    // pallets de madera debajo de cada carga (los rackbays van sin pallet, sobre rodillos)
    const nPallets = Math.max(catalogo.reduce((s, u) => s + (u.rackbay ? 0 : u.pallets || 1), 0), 1);
    const pallets = new THREE.InstancedMesh(geometriaPallet(ES_MOVIL), new THREE.MeshStandardMaterial({ color: COLOR_PALLET, roughness: 0.9 }), nPallets);
    pallets.frustumCulled = false;
    let ipal = 0;
    let ic = 0;
    clic.count = catalogo.length;
    cargas.frustumCulled = false;
    clic.frustumCulled = false;
    const cero = new THREE.Matrix4().makeScale(0, 0, 0);
    const col = new THREE.Color();
    const hayOcupacion = Object.keys(ocupacion).length > 0;
    const cajas = {};
    const rangos = {}; // código → { c0, c1, p0, p1 } índices de sus cargas y pallets
    const geoBays = new Map(); // geometría de cada rackbay (una vez)
    const matRb = new THREE.MeshStandardMaterial({ color: '#7c3aed', roughness: 0.6, metalness: 0.2 });
    m.matsEstructura.push(matRb);
    // Altura de la bandeja de rodillos de un nivel del rackbay. Va por encima de la viga naranja
    // del rack (cara superior a +0.06): su viga gris del frente (0.1 de alto, 0.12 bajo la bandeja)
    // queda arriba de la naranja, así se ven las dos con sus etiquetas.
    const ELEV_BANDEJA = 0.25;
    const yBandejaRb = (g, bay, nivel) => Math.max((g.y0 + ((nivel - 1) * g.alto) / bay.niveles) * H, 0.02) + ELEV_BANDEJA;
    const geoDeBay = (bay) => {
      const k = `${bay.rack}|${bay.indice}`;
      if (!geoBays.has(k)) {
        const g = geometriaRackbay(cfg, dist, bay);
        geoBays.set(k, g);
        if (g) {
          // flow rack: bandejas de rodillos inclinadas (se carga por la espalda y baja hacia el pasillo
          // del rack dueño), con un carril por profundidad a lo largo del rack
          const w = g.x1 - g.x0;
          const l = (g.z1 - g.z0) * A;
          const zc = ((g.z0 + g.z1) / 2) * A;
          const inclin = Math.atan2(0.12, w) * g.dir; // baja ~12 cm hacia el pasillo
          const lane = l / bay.profundidades;
          for (let n = 0; n < bay.niveles; n++) {
            const y = yBandejaRb(g, bay, n + 1);
            const bandeja = new THREE.Group();
            bandeja.position.set(g.x0 + w / 2, y, zc);
            bandeja.rotation.z = inclin;
            const rodillos = caja(w, 0.03, l - 0.06, '#c4b5fd', 0, 0, 0);
            m.matsEstructura.push(rodillos.material);
            bandeja.add(rodillos);
            // separadores de carril
            for (let k = 0; k <= bay.profundidades; k++) {
              const sep = caja(w, 0.06, 0.025, '#475569', 0, 0.03, -l / 2 + k * lane + (k === 0 ? 0.03 : k === bay.profundidades ? -0.03 : 0));
              m.matsEstructura.push(sep.material);
              bandeja.add(sep);
            }
            grupo.add(bandeja);
            // viga del frente (donde van las etiquetas) del lado del pasillo
            const xFrente = g.dir > 0 ? g.x0 + 0.03 : g.x1 - 0.03;
            const vigaRb = caja(0.06, 0.1, l, '#94a3b8', xFrente, y - 0.06 * 1 - 0.06, zc);
            m.matsEstructura.push(vigaRb.material);
            grupo.add(vigaRb);
          }
          [g.x0 + 0.03, g.x1 - 0.03].forEach((x) => [g.z0 * A + 0.05, g.z1 * A - 0.05].forEach((z) => {
            const poste = new THREE.Mesh(geoCaja, matRb);
            poste.scale.set(0.05, g.alto * H, 0.05);
            poste.position.set(x, (g.y0 + g.alto / 2) * H, z);
            grupo.add(poste);
          }));
        }
      }
      return geoBays.get(k);
    };
    catalogo.forEach((u, i) => {
      let cx;
      let cy;
      let hN;
      let cz;
      let lU;
      let fU = F; // fondo (en X) de la ubicación
      if (u.rackbay) {
        // ubicación del rackbay: un carril a lo largo del rack (en Z); cruza todo el fondo (en X)
        const g = geoDeBay(u.rackbay);
        if (!g) {
          clic.setMatrixAt(i, cero);
          return;
        }
        const P = u.rackbay.profundidades;
        const k = u.prof - u.rackbay.primera;
        fU = g.x1 - g.x0;
        cx = g.x0 + fU / 2;
        hN = (g.alto * H) / u.rackbay.niveles;
        cy = g.y0 * H + (u.nivel - 1) * hN;
        lU = ((g.z1 - g.z0) * A) / P;
        cz = g.z0 * A + lU * (k + 0.5);
      } else {
        const info = infos[u.rack][u.prof];
        cx = xRack[u.rack] + F / 2;
        cy = info.bases[u.nivel - 1] * H;
        hN = info.alturas[u.nivel - 1] * H;
        cz = (info.span.inicio + info.span.ancho / 2) * A;
        lU = info.span.ancho * A; // largo de la ubicación (más largo si es ancha sobre un puente)
      }
      cajas[u.codigo] = { y0: cy, h: hN, z: cz, l: lU, x: cx, f: fU, rack: u.rack };
      tmp.position.set(cx, cy + hN / 2, cz);
      tmp.scale.set(fU, hN, lU);
      tmp.updateMatrix();
      clic.setMatrixAt(i, tmp.matrix);

      const dato = ocupacion[u.codigo];
      const np = u.rackbay ? CAJAS_CARRIL : u.pallets || 1;
      // qué instancias de carga y pallet son de esta ubicación (para ocultarlas en el mapa de calor)
      rangos[u.codigo] = { c0: ic, c1: ic + np, p0: ipal, p1: ipal + (u.rackbay ? 0 : np) };
      if (hayOcupacion && !dato) {
        for (let k = 0; k < np; k++) {
          cargas.setMatrixAt(ic, cero);
          cargas.setColorAt(ic++, COLOR_VACIA);
        }
        return;
      }
      // el pallet apoya sobre la viga (cara superior a +0.06) o directo en el piso
      const yPallet = cy < 0.01 ? 0 : 0.06;
      const hc = u.rackbay ? Math.max(Math.min(hN * 0.6, 0.35, hN - ELEV_BANDEJA - 0.15), 0.1) : Math.max(hN - 0.3 - yPallet, hN * 0.6);
      const y0c = u.rackbay ? ELEV_BANDEJA + 0.04 : yPallet + ALTO_PALLET;
      const anchoP = lU / np;
      if (hayOcupacion && modoColor === 'cliente') col.set(colorCliente(clientes, dato.cliente));
      else col.copy(zonaDe(cfg, u.rack) === 'peligrosos' ? COLOR_CARTON_PEL : COLOR_CARTON);
      for (let k = 0; k < np; k++) {
        if (u.rackbay) {
          // cajas en fila a lo largo del carril (en X), sobre los rodillos
          const lx = fU / np;
          tmp.position.set(cx - fU / 2 + lx * (k + 0.5), cy + y0c + hc / 2, cz);
          tmp.scale.set(lx * 0.85, hc, lU * 0.8);
        } else {
          tmp.position.set(cx, cy + y0c + hc / 2, cz - lU / 2 + anchoP * (k + 0.5));
          tmp.scale.set(fU * 0.85, hc, anchoP * 0.85);
          tmp.updateMatrix();
          cargas.setMatrixAt(ic, tmp.matrix);
          tmp.position.set(cx, cy + yPallet, cz - lU / 2 + anchoP * (k + 0.5));
          tmp.scale.set(fU * 0.9, ALTO_PALLET, anchoP * 0.9);
          tmp.updateMatrix();
          pallets.setMatrixAt(ipal++, tmp.matrix);
          cargas.setColorAt(ic++, col);
          continue;
        }
        tmp.updateMatrix();
        cargas.setMatrixAt(ic, tmp.matrix);
        cargas.setColorAt(ic++, col);
      }
    });
    cargas.count = ic;
    pallets.count = ipal;
    if (cargas.instanceColor) cargas.instanceColor.needsUpdate = true;
    // La caja del clic es invisible: va en otra capa para que la cámara no la dibuje
    // (el raycast sí la ve), así no se pintan ~11.000 cajas transparentes por cuadro.
    clic.layers.set(1);
    grupo.add(cargas, pallets, clic);
    // Pallet liviano para cuando la cámara está lejos (el detallado son ~2 millones de triángulos);
    // comparte las mismas matrices, así el mapa de calor y la ocupación sirven para los dos.
    m.lodPallets = null;
    if (!ES_MOVIL) {
      // de lejos no se distinguen las tablas: basta un bloque (12 triángulos por pallet)
      const geoLejos = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
      const palletsLejos = new THREE.InstancedMesh(geoLejos, pallets.material, nPallets);
      palletsLejos.instanceMatrix = pallets.instanceMatrix;
      palletsLejos.count = ipal;
      palletsLejos.frustumCulled = false;
      palletsLejos.visible = false;
      grupo.add(palletsLejos);
      m.lodPallets = { cerca: pallets, lejos: palletsLejos };
    }
    // copia de las matrices originales: el mapa de calor oculta y vuelve a mostrar cargas y pallets
    m.cargasUbic = {
      cargas, pallets, rangos,
      matC: cargas.instanceMatrix.array.slice(),
      matP: pallets.instanceMatrix.array.slice(),
    };

    // ---------- Etiquetas de ubicación en la viga del frente (lado del pasillo) ----------
    // Cada ubicación lleva su etiqueta en la viga donde apoya. El nivel del piso no tiene viga:
    // su etiqueta va en la viga de arriba (▼), junto a la del nivel que apoya en ella (▲).
    const etqs = [];
    const deViga = {}; // `${rack}|${prof}|${nivelQueApoya}` -> etiqueta del nivel que apoya en esa viga
    catalogo.forEach((u) => {
      if (u.rackbay) {
        // rackbay: una etiqueta por carril en la viga del frente de cada bandeja (lado del pasillo)
        const g = geoDeBay(u.rackbay);
        if (!g) return;
        const P = u.rackbay.profundidades;
        const lU = ((g.z1 - g.z0) * A) / P;
        const yBandeja = yBandejaRb(g, u.rackbay, u.nivel);
        etqs.push({
          texto: u.codigo,
          x: g.dir > 0 ? g.x0 - 0.002 : g.x1 + 0.002,
          y: yBandeja - 0.12,
          z: g.z0 * A + lU * (u.prof - u.rackbay.primera + 0.5),
          rotY: g.dir > 0 ? -Math.PI / 2 : Math.PI / 2,
          ancho: Math.min(ETQ_ANCHO, lU * 0.9),
        });
        return;
      }
      const i = infos[u.rack]?.[u.prof];
      if (!i || i.inactiva || i.sinArriba) return;
      const lado = ladoDe(cfg, dist, u.rack);
      const x = lado < 0 ? xRack[u.rack] - 0.002 : xRack[u.rack] + F + 0.002;
      const rotY = lado < 0 ? -Math.PI / 2 : Math.PI / 2;
      const z = (i.span.inicio + i.span.ancho / 2) * A;
      const base = i.bases[u.nivel - 1];
      if (base * H >= 0.01) {
        const e = { texto: u.codigo, x, y: base * H, z, rotY, lado };
        deViga[`${u.rack}|${u.prof}|${u.nivel}`] = e;
        etqs.push(e);
        return;
      }
      const arriba = u.nivel < i.niveles ? i.bases[u.nivel] : i.altura;
      etqs.push({ texto: u.codigo, x, y: arriba * H, z, rotY, lado, abajoDe: `${u.rack}|${u.prof}|${u.nivel + 1}`, flecha: '▼' });
    });
    // en la viga compartida: la de abajo a un lado y la de arriba al otro
    const sep = ETQ_ANCHO / 2 + 0.03;
    etqs.forEach((e) => {
      if (!e.abajoDe) return;
      const otra = deViga[e.abajoDe];
      if (!otra) return;
      otra.flecha = '▲';
      // a la izquierda vista desde el pasillo: +Z si el pasillo está en +X, -Z si está en -X
      const izq = e.lado > 0 ? 1 : -1;
      e.z += izq * sep;
      otra.z -= izq * sep;
    });
    if (etqs.length) crearEtiquetasViga(etqs).forEach((mm) => grupo.add(mm));

    // ---------- Enrejados: jaula de malla alrededor de la profundidad ----------
    const enrejadas = [];
    racks.forEach((r) => {
      const [pD, pH] = rangoProfundidades(cfg, r);
      for (let p = pD; p <= pH; p++) if (infos[r][p].enrejado && !infos[r][p].inactiva) enrejadas.push([r, p]);
    });
    if (enrejadas.length) {
      const cv = document.createElement('canvas');
      cv.width = 64;
      cv.height = 64;
      const g = cv.getContext('2d');
      g.strokeStyle = '#334155';
      g.lineWidth = 3;
      for (let k = 0; k <= 64; k += 16) {
        g.beginPath(); g.moveTo(k, 0); g.lineTo(k, 64); g.stroke();
        g.beginPath(); g.moveTo(0, k); g.lineTo(64, k); g.stroke();
      }
      const tex = new THREE.CanvasTexture(cv);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(3, 6);
      const malla = new THREE.InstancedMesh(
        geoCaja,
        new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide, depthWrite: false }),
        enrejadas.length,
      );
      enrejadas.forEach(([r, p], i) => {
        const inf = infos[r][p];
        const hn = inf.enrejadoHasta && inf.enrejadoHasta <= inf.niveles ? inf.enrejadoHasta : null;
        const alto = (hn ? inf.bases[hn - 1] + inf.alturas[hn - 1] : inf.altura) * H; // hasta el nivel indicado
        tmp.position.set(xRack[r] + F / 2, alto / 2, (filaDe(cfg, r, p) - 0.5) * A);
        tmp.scale.set(F + 0.08, alto, A - 0.02);
        tmp.updateMatrix();
        malla.setMatrixAt(i, tmp.matrix);
      });
      grupo.add(malla);
    }

    // ---------- Columnas del edificio (cortan el rack) ----------
    const matColumna = new THREE.MeshStandardMaterial({ color: '#6b7280', metalness: 0.5, roughness: 0.5 });
    m.matsEstructura.push(matColumna);
    const altoTecho = Math.max(altoMax + 2, 7);
    racks.forEach((r) => {
      const [pD, pH] = rangoProfundidades(cfg, r);
      columnasDeRack(cfg, r).forEach((k) => {
        if (k.desde > filaDe(cfg, r, pH) || pD > pH) return; // fuera del rack
        const z0 = inicioColumna(cfg, r, k) * A;
        const lz = k.ocupa * A;
        if (k.tipo === 'muro') {
          // muro: corta todo el fondo del rack
          grupo.add(caja(F + 0.1, altoTecho, lz - 0.05, '#cbd5e1', xRack[r] + F / 2, altoTecho / 2, z0 + lz / 2));
          return;
        }
        const col3 = new THREE.Mesh(new THREE.BoxGeometry(Math.min(F * 0.6, 0.7), altoTecho, Math.min(lz * 0.6, 0.8)), matColumna);
        col3.position.set(xRack[r] + F / 2, altoTecho / 2, z0 + lz / 2);
        grupo.add(col3);
        m.columnas3d.push({ x0: col3.position.x - col3.geometry.parameters.width / 2, x1: col3.position.x + col3.geometry.parameters.width / 2, z0: col3.position.z - col3.geometry.parameters.depth / 2, z1: col3.position.z + col3.geometry.parameters.depth / 2 });
        // base naranja como en la foto
        grupo.add(caja(Math.min(F * 0.6, 0.7) + 0.12, 0.5, Math.min(lz * 0.6, 0.7) + 0.12, '#f97316', xRack[r] + F / 2, 0.25, z0 + lz / 2));
      });
    });

    // ---------- Rótulos de rack (cartel con flecha hacia el pasillo) ----------
    if (cfg.rotulos?.activo) {
      const geoRot = new THREE.PlaneGeometry(Math.min(F * 0.95, 1.1), Math.min(F * 0.95, 1.1) * 0.625);
      const hRot = Math.max(+cfg.rotulos.altura || 4.5, 1);
      racks.forEach((r) => {
        const [pD, pH] = rangoProfundidades(cfg, r);
        const lado = ladoDe(cfg, dist, r);
        const x = xRack[r] + F / 2;
        const alto = Math.max(infos[r][pD]?.altura ?? 1, 1) * H;
        const y = Math.min(hRot, alto - 0.4);
        const caras = [{ z: (filaDe(cfg, r, pD) - 1) * A - 0.06, frente: true }];
        if (cfg.rotulos.atras) caras.push({ z: filaDe(cfg, r, pH) * A + 0.06, frente: false });
        caras.forEach(({ z, frente }) => {
          // Al frente se mira hacia +Z: la derecha es X menor. Atrás es al revés.
          const flechaDerecha = frente ? lado < 0 : lado > 0;
          const mat = new THREE.MeshBasicMaterial({ map: texturaRotulo(codRack(r), flechaDerecha), side: THREE.FrontSide });
          const cartel = new THREE.Mesh(geoRot, mat);
          cartel.position.set(x, y, z);
          if (frente) cartel.rotation.y = Math.PI;
          grupo.add(cartel);
          // reverso gris
          const reverso = new THREE.Mesh(geoRot, new THREE.MeshBasicMaterial({ color: '#94a3b8' }));
          reverso.position.set(x, y, z + (frente ? 0.01 : -0.01));
          if (!frente) reverso.rotation.y = Math.PI;
          grupo.add(reverso);
        });
      });
    }

    // ---------- Apiladores en los pasillos ----------
    dist.apiladores.forEach((a) => {
      const ap = crearApilador();
      ap.position.set(a.x, 0, a.z);
      if (a.mira < 0) ap.rotation.y = Math.PI;
      grupo.add(ap);
      const t = etiqueta(`Apilador ${a.numero}`, { escala: 0.55, fondo: 'rgba(180,83,9,0.92)' });
      t.position.set(a.x, 3.2, a.z);
      grupo.add(t);
    });

    // ---------- Etiquetas de rack y de puentes ----------
    racks.forEach((r) => {
      const x = xRack[r] + F / 2;
      const [pD, pH] = rangoProfundidades(cfg, r);
      const pel = esRackPeligrosos(r);
      const yEt = (pel ? infos[r][pD].altura * H : altoMax) + 2.2; // bien arriba del rack
      [(filaDe(cfg, r, pD) - 1) * A - 1.2, filaDe(cfg, r, pH) * A + 1.2].forEach((z) => {
        const zona = zonaDe(cfg, r);
        const s = etiqueta(codRack(r), zona === 'peligrosos' ? { fondo: 'rgba(185,28,28,0.92)' } : zona === 'medicos' ? { fondo: 'rgba(3,105,161,0.92)' } : undefined);
        s.position.set(x, Math.max(yEt, 2.5), z);
        grupo.add(s);
      });
    });
    cfg.puentes.forEach((b) => {
      const t = b.desde === b.hasta ? `Puente ${codProf(b.desde)}` : `Puente ${codProf(b.desde)}-${codProf(b.hasta)}`;
      const s = etiqueta(t, { escala: 0.6, fondo: 'rgba(180,83,9,0.92)' });
      // racks a los que aplica: los nombrados, o todos los del almacén principal
      const aplica = b.racks?.length ? racks.filter((r) => b.racks.some((x) => String(x) === String(r))) : [];
      if (aplica.length) {
        const xs = aplica.map((r) => xRack[r] + F / 2);
        const r0 = aplica[0];
        const fD = esRackPeligrosos(r0) ? filaDe(cfg, r0, b.desde) : b.desde; // principal: posición física
        const fH = esRackPeligrosos(r0) ? filaDe(cfg, r0, b.hasta) : b.hasta;
        const zc = ((fD + fH) / 2 - 0.5) * A;
        s.position.set((Math.min(...xs) + Math.max(...xs)) / 2, Math.max(b.nivelesLibres * H - 0.3, 0.5), zc);
      } else {
        const p0 = dist.pasillos[0];
        s.position.set((p0.x0 + p0.x1) / 2, 1.4, ((b.desde + b.hasta) / 2 - 0.5) * A);
      }
      grupo.add(s);
    });

    fusionarEstaticos(grupo);
    m.scene.add(grupo);
    congelar(grupo);
    m.grupo = grupo;
    m.clic = clic;
    m.codigos = catalogo.map((u) => u.codigo);
    m.indice = Object.fromEntries(catalogo.map((u, i) => [u.codigo, i]));
    m.dims = { F, H, A, xRack, cajas, dist };
    m.walk.limites = { x0: dist.xMin - 4, x1: dist.xMax + 4, z0: dist.zMin - 4, z1: dist.zMax + 4 };
    if (m.enc.activo) m.enc.grilla = crearGrilla(m.dims, [...m.columnas3d, ...m.muros3d], m.walk.limites); // cambió el almacén

    // Cámara inicial: desde el frente (lado del stage), mirando hacia el fondo
    const centro = new THREE.Vector3((dist.xMin + dist.xMax) / 2, 0, (dist.zMin + dist.zMax) / 2);
    if (!m.camaraLista || m.centro.distanceTo(centro) > 5) {
      m.centro.copy(centro);
      const d = Math.max(anchoTotal, largoTotal);
      m.camera.position.set(centro.x + d * 0.1, d * 0.5, dist.zMin - d * 0.35);
      m.controls.target.copy(centro);
      m.camaraLista = true;
    }
  }, [cfg, ocupacion, clientes, modoColor]);

  // ---- Lleva la cámara (a pie) al pasillo frente a una ubicación ----
  const pararseFrente = (m, cod) => {
    const c = m.dims.cajas[cod];
    if (!c) return;
    const r = c.rack;
    const { F, xRack } = m.dims;
    const P = cfg.medidas.pasillo;
    const lado = ladoPasillo(m, r);
    const xPasillo = lado < 0 ? xRack[r] - P / 2 : xRack[r] + F + P / 2;
    m.camera.position.set(xPasillo, ALTURA_OJOS, c.z - 2.2);
    m.walk.yaw = Math.atan2(-lado * (P / 2 + F / 2), 2.2); // mirando a la posición en diagonal
    m.walk.pitch = 0;
  };

  const ladoPasillo = (m, r) => ladoDe(cfg, m.dims.dist, r);

  // ---- Marcar la ubicación seleccionada y llevar la cámara ----
  useEffect(() => {
    const m = motor.current;
    if (!m || !m.dims) return;
    if (!seleccion || m.indice?.[seleccion] == null) {
      m.marca.visible = false;
      return;
    }
    const { F, xRack, cajas } = m.dims;
    const c = cajas[seleccion];
    const r = c.rack;
    const pos = new THREE.Vector3(c.x, c.y0 + c.h / 2, c.z);
    m.marca.position.copy(pos);
    m.marca.scale.set(c.f + 0.1, c.h + 0.05, c.l + 0.05);
    m.marca.visible = true;
    if (m.ultimaSel === seleccion) return;
    m.ultimaSel = seleccion;
    if (m.walk.activo) {
      pararseFrente(m, seleccion);
      return;
    }
    const P = cfg.medidas.pasillo;
    const xPasillo = ladoPasillo(m, r) < 0 ? xRack[r] - P / 2 : xRack[r] + F + P / 2;
    m.controls.target.copy(pos);
    m.camera.position.set(xPasillo, Math.max(pos.y + 0.6, ALTURA_OJOS), pos.z - Math.max(4, c.h * 2.5));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seleccion, cfg, ocupacion]);

  // ---- Contadores (actividad Cíclico): operario en el pasillo frente a la ubicación que cuenta ----
  // Dónde se para una persona para una ubicación: pegado a la cara del rack, del lado de su pasillo.
  const posPersona = (m, cod) => {
    const { F, xRack, cajas, dist } = m.dims;
    const c = cajas[cod];
    const r = c?.rack;
    if (!c || xRack[r] == null) return null;
    const lado = ladoDe(cfg, dist, r);
    return {
      x: lado < 0 ? xRack[r] - 0.65 : xRack[r] + F + 0.65,
      z: c.z,
      lado,
      caja: c,
      xCaja: c.x,
    };
  };

  useEffect(() => {
    const m = motor.current;
    if (!m || !m.dims) return;
    if (m.grupoPersonas) {
      m.scene.remove(m.grupoPersonas);
      liberar(m.grupoPersonas);
      m.grupoPersonas = null;
      m.anillos = [];
    }
    m.trabajadores = [];
    m.personaHover = null;
    if (!personas?.length) return;
    const grupo = new THREE.Group();
    const anillos = [];
    const trabajadores = [];
    const porUbic = {};
    personas.forEach((pe) => {
      const pos = posPersona(m, pe.ubic);
      if (!pos) return;
      const k = (porUbic[pe.ubic] = (porUbic[pe.ubic] ?? -1) + 1); // varias personas en el mismo sitio
      const z = pos.z + k * 0.75;
      const color = pe.inactivo ? '#94a3b8' : '#22c55e';

      const t = crearTrabajador({ mujer: !!pe.mujer, uniforme: pe.uniforme, env: m.envTrab });
      t.position.set(pos.x, 0, z);
      t.rotation.y = (-pos.lado * Math.PI) / 2; // mirando al rack
      if (pe.inactivo) atenuarTrabajador(t);
      grupo.add(t);
      trabajadores.push(t);
      // Si hay un .glb real para su uniforme, reemplaza al modelo procedural cuando termine de cargar
      cargarModeloTrabajador(pe.uniforme, !!pe.mujer).then((gltf) => {
        if (!gltf || m.grupoPersonas !== grupo) return;
        montarModeloGlb(t, gltf, m.envTrab);
        if (pe.inactivo) atenuarTrabajador(t);
        m.sucio = true;
      });

      // anillo en el piso que late
      const anillo = new THREE.Mesh(
        new THREE.RingGeometry(0.38, 0.5, 32),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }),
      );
      anillo.rotation.x = -Math.PI / 2;
      anillo.position.set(pos.x, 0.03, z);
      grupo.add(anillo);
      if (!pe.inactivo) anillos.push(anillo);

      // ubicación que está contando, resaltada en el rack (nivel exacto)
      if (k === 0) {
        const c = pos.caja;
        const marca = new THREE.Mesh(
          new THREE.BoxGeometry(c.f + 0.12, c.h + 0.06, (c.l ?? m.dims.A) + 0.06),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false }),
        );
        marca.position.set(pos.xCaja, c.y0 + c.h / 2, pos.z);
        marca.add(new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.BoxGeometry(c.f + 0.14, c.h + 0.08, (c.l ?? m.dims.A) + 0.08)),
          new THREE.LineBasicMaterial({ color: pe.inactivo ? '#475569' : '#15803d' }),
        ));
        grupo.add(marca);
      }

      const cartel = cartelPersona(pe.nombre, pe.sub, color, pe.etiqueta, UNIFORMES[pe.uniforme]?.etiqueta);
      cartel.position.set(pos.x, 2.05 + k * 1.1, z);
      grupo.add(cartel);
      t.userData.cartel = cartel;
      t.userData.escalaCartel = cartel.scale.clone();
    });
    m.scene.add(grupo);
    m.grupoPersonas = grupo;
    m.anillos = anillos;
    m.trabajadores = trabajadores;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [personas, cfg, ocupacion, clientes, modoColor]);

  // ---- Mapa de calor de anomalías: bloque translúcido del color de calor sobre cada ubicación con tarjetas ----
  useEffect(() => {
    const m = motor.current;
    if (!m || !m.dims) return;
    if (m.grupoCalor) {
      m.scene.remove(m.grupoCalor);
      liberar(m.grupoCalor);
      m.grupoCalor = null;
    }
    // con el mapa de calor activo los parantes y vigas pasan a ser translúcidos para ver los bloques
    (m.matsEstructura || []).forEach((mat) => {
      mat.transparent = !!calor;
      mat.opacity = calor ? 0.4 : 1;
      mat.depthWrite = !calor;
      mat.needsUpdate = true;
    });
    // con el mapa de calor activo solo quedan la carga y el pallet de las ubicaciones con anomalías
    const cu = m.cargasUbic;
    if (cu) {
      cu.cargas.instanceMatrix.array.set(cu.matC);
      cu.pallets.instanceMatrix.array.set(cu.matP);
      if (calor) {
        const ac = cu.cargas.instanceMatrix.array;
        const ap = cu.pallets.instanceMatrix.array;
        const cero = new THREE.Matrix4().makeScale(0, 0, 0).elements;
        const esStock = calor.modo === 'stock' || calor.modo === 'abc';
        Object.entries(cu.rangos).forEach(([cod, r]) => {
          // en stock la caja de color reemplaza a la carga (queda el pallet debajo)
          if (esStock && calor.ubic[cod]) {
            for (let k = r.c0; k < r.c1; k++) ac.set(cero, k * 16);
            return;
          }
          if (calor.ubic[cod]) return;
          for (let k = r.c0; k < r.c1; k++) ac.set(cero, k * 16);
          for (let k = r.p0; k < r.p1; k++) ap.set(cero, k * 16);
        });
      }
      cu.cargas.instanceMatrix.needsUpdate = true;
      cu.pallets.instanceMatrix.needsUpdate = true;
    }
    const lista = calor ? Object.entries(calor.ubic).filter(([cod]) => m.dims.cajas[cod]) : [];
    if (!lista.length) return;
    const grupo = new THREE.Group();
    const esStock = calor.modo === 'stock' || calor.modo === 'abc'; // ABC usa las mismas cajas sólidas
    // stock: caja sólida del color del SKU sobre el pallet (con sombreado para que se vea el volumen)
    const bloques = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      esStock
        // en celular un material más simple (menos cálculo de luz por píxel)
        ? (ES_MOVIL ? new THREE.MeshLambertMaterial() : new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05 }))
        : new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false }),
      lista.length,
    );
    const tmp = new THREE.Object3D();
    const col = new THREE.Color();
    lista.forEach(([cod, n], i) => {
      const c = m.dims.cajas[cod];
      if (esStock) {
        // la caja apoya sobre el pallet y deja aire arriba (como una carga real)
        const base = c.y0 < 0.01 ? 0.16 : 0.22;
        const alto = Math.max(Math.min(c.h - base - 0.18, c.h * 0.8), 0.15);
        tmp.position.set(c.x, c.y0 + base + alto / 2, c.z);
        tmp.scale.set(c.f * 0.86, alto, (c.l ?? m.dims.A) * 0.86);
      } else {
        tmp.position.set(c.x, c.y0 + c.h / 2, c.z);
        tmp.scale.set(c.f + 0.1, Math.max(c.h - 0.04, 0.1), (c.l ?? m.dims.A) + 0.04);
      }
      tmp.updateMatrix();
      bloques.setMatrixAt(i, tmp.matrix);
      bloques.setColorAt(i, col.set(calor.colores?.[cod] || colorCalor(n, calor.max)));
    });
    bloques.frustumCulled = false;
    bloques.renderOrder = 5;
    grupo.add(bloques);
    if (esStock && ES_MOVIL) {
      // en celular sin bordes: miles de líneas extra pesan en la GPU del teléfono
      m.scene.add(grupo);
      congelar(grupo);
      m.grupoCalor = grupo;
      return;
    }
    if (esStock) {
      // borde oscuro de cada caja para distinguir cajas vecinas del mismo color
      const geoCubo = new THREE.BoxGeometry(1, 1, 1);
      const geoBordes = new THREE.EdgesGeometry(geoCubo);
      const pos = geoBordes.attributes.position.array;
      const todo = new Float32Array(pos.length * lista.length);
      const v = new THREE.Vector3();
      const mat = new THREE.Matrix4();
      lista.forEach((_, i) => {
        bloques.getMatrixAt(i, mat);
        for (let k = 0; k < pos.length; k += 3) {
          v.set(pos[k], pos[k + 1], pos[k + 2]).applyMatrix4(mat);
          todo.set([v.x, v.y, v.z], i * pos.length + k);
        }
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(todo, 3));
      geoBordes.dispose();
      geoCubo.dispose();
      const lineas = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: '#0f172a', transparent: true, opacity: 0.45 }));
      lineas.frustumCulled = false;
      grupo.add(lineas);
      m.scene.add(grupo);
      congelar(grupo);
      m.grupoCalor = grupo;
      return;
    }
    // las que más tienen llevan su número flotando encima
    lista.sort((a, b) => b[1] - a[1]).slice(0, 25).forEach(([cod, n]) => {
      const c = m.dims.cajas[cod];
      const et = etiqueta(`${n}`, { escala: 0.55, fondo: 'rgba(153,27,27,0.92)' });
      et.position.set(c.x, c.y0 + c.h - 0.15, c.z);
      grupo.add(et);
    });
    m.scene.add(grupo);
    congelar(grupo);
    m.grupoCalor = grupo;
  }, [calor, cfg, ocupacion, clientes, modoColor]);

  // ---- Ir con la cámara hasta un contador (clic en la lista) ----
  useEffect(() => {
    const m = motor.current;
    if (!m || !m.dims || !enfoque?.ubic) return;
    const pos = posPersona(m, enfoque.ubic);
    if (!pos) return;
    if (m.walk.activo) {
      m.camera.position.set(pos.x + pos.lado * 1.2, ALTURA_OJOS, pos.z - 4);
      m.walk.yaw = Math.atan2(-pos.lado * 1.2, 4);
      m.walk.pitch = 0;
      return;
    }
    m.controls.target.set(pos.x, 1, pos.z);
    m.camera.position.set(pos.x + pos.lado * 5, 6, pos.z - 7);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enfoque]);

  // ---- Entrar / salir del modo caminar ----
  useEffect(() => {
    const m = motor.current;
    if (!m || !m.dims) return;
    const w = m.walk;
    if (w.activo === caminando) return; // al montar no hay cambio de modo
    w.activo = caminando;
    w.teclas.clear();
    m.controls.enabled = !caminando;
    if (caminando) {
      m.scene.fog = new THREE.Fog('#eef2f7', 25, 110);
      if (seleccion && m.indice?.[seleccion] != null) pararseFrente(m, seleccion);
      else {
        // entrada del primer pasillo, desde el stage, mirando al fondo
        const p0 = m.dims.dist.pasillos[0];
        m.camera.position.set((p0.x0 + p0.x1) / 2, ALTURA_OJOS, -3);
        w.yaw = 0;
        w.pitch = 0;
      }
    } else {
      m.scene.fog = null;
      const dirV = new THREE.Vector3(Math.sin(w.yaw), 0, Math.cos(w.yaw));
      m.controls.target.copy(m.camera.position).addScaledVector(dirV, 8);
      m.controls.target.y = 0;
      m.controls.update();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caminando]);

  // ---- Encuentro: mi personaje + los demás en tiempo real ----
  useEffect(() => {
    const m = motor.current;
    if (!encuentro || !m || !m.dims) return undefined;
    const e = m.enc;
    const perfil = perfilSesion();
    e.activo = true;
    e.teclas.clear();
    e.remotos.clear();
    m.controls.enabled = false;
    m.scene.fog = new THREE.Fog('#eef2f7', 30, 120);
    e.grilla = crearGrilla(m.dims, [...m.columnas3d, ...m.muros3d], m.walk.limites);

    // aparece en la entrada del primer pasillo (desde el stage), un poco al azar para no encimarse
    const p0 = m.dims.dist.pasillos[0];
    const inicio = puntoLibre(e.grilla, (p0.x0 + p0.x1) / 2 + (Math.random() - 0.5) * 1.2, -3 + (Math.random() - 0.5) * 2);
    e.pos.set(inicio.x, 0, inicio.z);
    e.vy = 0;
    e.aire = false;
    e.ag = 0;
    e.yaw = 0;
    e.camYaw = 0;
    e.camPitch = 0.32;

    const conNombre = (o, p, color, sub) => {
      const cartel = cartelPersona(p.nombre, sub, color, p.etiqueta, UNIFORMES[p.uniforme]?.etiqueta);
      cartel.position.y = 2.15;
      o.add(cartel);
    };
    const yo = crearTrabajador({ mujer: perfil.mujer, uniforme: perfil.uniforme, env: m.envTrab, articulado: true });
    conNombre(yo, perfil, COLOR_YO, 'Tú');
    // El cartel propio queda pegado a la cámara: más chico para que no tape la vista.
    yo.children[yo.children.length - 1].scale.multiplyScalar(0.45);
    m.scene.add(yo);
    e.avatar = yo;
    camaraTerceraPersona(e, m.camera, 0, true);

    const grupoOtros = new THREE.Group();
    m.scene.add(grupoOtros);
    const pendientes = new Map(); // posiciones que llegaron antes que su presencia
    const sincronizar = (lista) => {
      const ids = new Set(lista.map((p) => p.id));
      e.remotos.forEach((r, id) => {
        if (ids.has(id)) return;
        grupoOtros.remove(r.objeto);
        liberar(r.objeto);
        e.remotos.delete(id);
      });
      lista.forEach((p) => {
        if (e.remotos.has(p.id)) return;
        const o = crearTrabajador({ mujer: p.mujer, uniforme: p.uniforme, env: m.envTrab, articulado: true });
        conNombre(o, p, COLOR_OTRO, 'En el almacén');
        o.visible = false; // hasta que llegue su primera posición
        grupoOtros.add(o);
        const r = { objeto: o, poses: [], ultima: 0, saludoHasta: 0, golpeT0: 0, mano: 1, golpeadoHasta: 0 };
        e.remotos.set(p.id, r);
        if (pendientes.has(p.id)) {
          recibirPose(r, pendientes.get(p.id));
          pendientes.delete(p.id);
        }
      });
      setGente(lista);
    };
    const sala = crearSala({
      perfil,
      onEstado: setSalaEstado,
      onPresencia: sincronizar,
      onPosicion: (id, pose) => {
        const r = e.remotos.get(id);
        if (r) recibirPose(r, pose);
        else pendientes.set(id, pose);
      },
      onSaludo: (id) => {
        const r = e.remotos.get(id);
        if (r) r.saludoHasta = performance.now() + 2500;
      },
      onGolpe: (id, { mano, a, aMi }) => {
        const r = e.remotos.get(id);
        if (!r) return;
        r.golpeT0 = performance.now();
        r.mano = mano;
        if (aMi) recibirGolpe(e, r.objeto.position.x, r.objeto.position.z);
        else if (a && e.remotos.has(a)) e.remotos.get(a).golpeadoHasta = performance.now() + 400;
      },
    });
    m.salaEnc = sala;
    // posición de partida: se manda al conectar aunque la pestaña no esté dibujando
    sala.enviar({ x: e.pos.x, y: 0, z: e.pos.z, yaw: e.yaw, vel: 0, ag: 0, aire: false });

    // Ctrl + W cierra la pestaña en el navegador: se pide confirmar antes de salir
    const antesDeSalir = (ev) => {
      ev.preventDefault();
      ev.returnValue = '';
    };
    window.addEventListener('beforeunload', antesDeSalir);
    // en pantalla completa el navegador deja capturar Ctrl + W (Keyboard Lock, Chrome/Edge)
    navigator.keyboard?.lock?.(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyC', 'Space', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight']).catch(() => {});

    return () => {
      window.removeEventListener('beforeunload', antesDeSalir);
      navigator.keyboard?.unlock?.();
      sala.salir();
      m.salaEnc = null;
      e.activo = false;
      e.teclas.clear();
      e.avatar = null;
      e.remotos.clear();
      m.scene.remove(yo, grupoOtros);
      liberar(yo);
      liberar(grupoOtros);
      m.scene.fog = null;
      m.controls.enabled = true;
      // la vista aérea sigue mirando donde estaba el personaje
      m.controls.target.set(e.pos.x, 0, e.pos.z);
      m.controls.update();
      m.sucio = true;
      setGente([]);
      setSalaEstado('conectando');
    };
  }, [encuentro]);

  const alternarEncuentro = () => {
    setCaminando(false);
    setEncuentro((v) => !v);
  };

  // Botones táctiles del Encuentro: mantener apretado = mantener la tecla
  const botonEnc = (accion, texto, titulo) => (
    <button type="button" title={titulo}
      onPointerDown={(ev) => { ev.preventDefault(); motor.current?.enc.teclas.add(accion); }}
      onPointerUp={() => motor.current?.enc.teclas.delete(accion)}
      onPointerLeave={() => motor.current?.enc.teclas.delete(accion)}
      onPointerCancel={() => motor.current?.enc.teclas.delete(accion)}>{texto}</button>
  );
  const saludarTactil = () => {
    const m = motor.current;
    if (!m?.enc.activo) return;
    m.enc.saludo = 2.5;
    m.salaEnc?.saludar();
  };

  // Botones táctiles: mantener apretado = mantener la tecla
  const boton = (accion, texto, titulo) => (
    <button type="button" title={titulo}
      onPointerDown={(e) => { e.preventDefault(); motor.current?.walk.teclas.add(accion); }}
      onPointerUp={() => motor.current?.walk.teclas.delete(accion)}
      onPointerLeave={() => motor.current?.walk.teclas.delete(accion)}>{texto}</button>
  );

  return (
    <div ref={marcoRef} className={`alm-3d-cont ${completo ? 'completo' : ''}`}>
      <div ref={contRef} className="alm-3d" />
      {completo && (
        <button type="button" className="alm-3d-salir" onClick={alternarCompleto} aria-label="Salir de solo almacén" title="Salir">✕</button>
      )}
      <div className="alm-3d-barra">
        {!encuentro && (
          <button type="button" className={`alm-btn ${caminando ? '' : 'alm-btn-sec'}`} onClick={() => setCaminando((v) => !v)}>
            {caminando ? '🛩 Vista aérea' : '🚶 Caminar'}
          </button>
        )}
        <button type="button" className={`alm-btn ${encuentro ? '' : 'alm-btn-sec'}`} onClick={alternarEncuentro}
          title={encuentro ? 'Salir del encuentro' : 'Entrar al almacén con tu personaje y encontrarte con los demás'}>
          {encuentro ? '✕ Salir del encuentro' : '🎮 Encuentro'}
        </button>
        <button type="button" className={`alm-btn ${completo ? '' : 'alm-btn-sec'}`} onClick={alternarCompleto}
          title={completo ? 'Volver a la página' : 'Ver solo el almacén, a pantalla completa'}>
          {completo ? '✕ Salir' : '⛶ Solo almacén'}
        </button>
      </div>
      {encuentro && (
        <div className="alm-enc-sala">
          <div className={`alm-enc-estado alm-enc-${salaEstado}`}>
            {salaEstado === 'conectado' ? '● En línea' : salaEstado === 'reconectando' ? '● Reconectando…' : '● Conectando…'}
          </div>
          <div className="alm-enc-titulo">En el almacén · {gente.length + 1}</div>
          <ul>
            <li className="yo">Tú</li>
            {gente.map((p) => <li key={p.id} title={p.etiqueta}>{p.nombre}</li>)}
          </ul>
        </div>
      )}
      {encuentro ? (
        <>
          <div className="alm-3d-pad">
            <span />{botonEnc('adelante', '▲', 'Avanzar (W)')}<span />
            {botonEnc('izq', '◀', 'Izquierda (A)')}{botonEnc('atras', '▼', 'Atrás (S)')}{botonEnc('der', '▶', 'Derecha (D)')}
          </div>
          <div className="alm-3d-pad alm-3d-pad-alt alm-enc-acciones">
            {botonEnc('correr', '🏃', 'Correr (Shift)')}{botonEnc('saltar', '⤒', 'Saltar (Espacio)')}
            {botonEnc('agachar', '⤓', 'Agacharse (Ctrl o C)')}
            <button type="button" title="Saludar (G)" onClick={saludarTactil}>👋</button>
            <button type="button" title="Puñete (clic o F)" onClick={() => motor.current?.golpearYo?.()}>👊</button>
          </div>
          <div className="alm-3d-ayuda">
            <span className="alm-solo-mouse">WASD moverse · Shift correr · Ctrl o C agacharse · Espacio saltar · G saludar · clic o F puñete · arrastra para girar la cámara · rueda acercar/alejar</span>
            <span className="alm-solo-tactil">▲▼◀▶ moverse · 🏃 correr · ⤒ saltar · ⤓ agacharse · 👊 puñete · arrastra para girar la cámara</span>
          </div>
        </>
      ) : caminando ? (
        <>
          <div className="alm-3d-pad">
            <span />{boton('adelante', '▲', 'Avanzar (↑ / W)')}<span />
            {boton('izq', '◀', 'Girar izquierda (← / A)')}{boton('atras', '▼', 'Retroceder (↓ / S)')}{boton('der', '▶', 'Girar derecha (→ / D)')}
          </div>
          <div className="alm-3d-pad alm-3d-pad-alt">
            {boton('subir', '⤒', 'Subir (E)')}{boton('bajar', '⤓', 'Bajar (Q)')}
          </div>
          <div className="alm-3d-ayuda">
            <span className="alm-solo-mouse">↑↓ / W S caminar (mantén para acelerar) · ←→ / A D girar · arrastra para mirar · E/Q subir y bajar · clic en una ubicación para verla</span>
            <span className="alm-solo-tactil">Mantén ▲▼ para caminar · ◀▶ girar · arrastra para mirar</span>
          </div>
        </>
      ) : (
        <div className="alm-3d-ayuda">
          <span className="alm-solo-mouse">Arrastra para girar · rueda para zoom · clic derecho para mover · “Caminar” para recorrer a pie</span>
          <span className="alm-solo-tactil">1 dedo girar · pellizca zoom · 2 dedos mover</span>
        </div>
      )}
    </div>
  );
}

// memo: no se vuelve a procesar cuando la página cambia por otra cosa (tooltip, paneles…)
export default memo(Vista3D);
