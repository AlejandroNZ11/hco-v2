import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { FaTimes, FaUsers, FaSyncAlt, FaPause } from 'react-icons/fa';
import { animarTrabajadores, crearTrabajador, resaltarTrabajador } from './trabajador3d';

// Galería del personal: los uniformes del almacén (hombre y mujer) en una escena aparte, para ver
// cómo quedaron los modelos 3D. Se gira con el mouse/dedo, rueda = zoom, y al pasar el mouse
// (o tocar) se resalta la persona.

const MODELOS = [
  { uniforme: 'operario', titulo: 'Operario', detalle: 'Blue · Usuario' },
  { uniforme: 'admin', titulo: 'Admin', detalle: 'White · Admin' },
  { uniforme: 'supervisor', titulo: 'Supervisor', detalle: 'White · Supervisor' },
  { uniforme: 'superadmin', titulo: 'Superadmin', detalle: 'White · Superadmin' },
];
const FILTROS = [['todos', 'Todos'], ['hombre', 'Hombres'], ['mujer', 'Mujeres']];
const SEPARACION = 0.8;

export default function GaleriaPersonal({ onCerrar }) {
  const contRef = useRef(null);
  const etiquetasRef = useRef([]);
  const motor = useRef(null);
  const [filtro, setFiltro] = useState('todos');
  const [girar, setGirar] = useState(true);
  const [hover, setHover] = useState(-1);

  const lista = MODELOS.flatMap((m) =>
    [false, true]
      .filter((mujer) => filtro === 'todos' || (filtro === 'mujer') === mujer)
      .map((mujer) => ({ ...m, mujer, clave: `${m.uniforme}-${mujer ? 'm' : 'h'}` })),
  );
  const claveLista = lista.map((p) => p.clave).join(',');

  // Motor: se crea una vez
  useEffect(() => {
    const cont = contRef.current;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(cont.clientWidth, cont.clientHeight);
    cont.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#e9eef5');
    scene.add(new THREE.HemisphereLight('#ffffff', '#94a3b8', 1.5));
    const sol = new THREE.DirectionalLight('#ffffff', 1.6);
    sol.position.set(3, 6, 5);
    scene.add(sol);
    const contra = new THREE.DirectionalLight('#dbeafe', 0.6);
    contra.position.set(-4, 3, -5);
    scene.add(contra);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // piso: disco claro con una cuadrícula suave
    const piso = new THREE.Mesh(new THREE.CircleGeometry(6, 64), new THREE.MeshStandardMaterial({ color: '#d5dde8', roughness: 0.95 }));
    piso.rotation.x = -Math.PI / 2;
    scene.add(piso);
    const grilla = new THREE.GridHelper(12, 24, '#b8c4d4', '#c8d2df');
    grilla.position.y = 0.002;
    scene.add(grilla);

    const camera = new THREE.PerspectiveCamera(32, cont.clientWidth / cont.clientHeight, 0.05, 100);
    camera.position.set(0, 1.5, 7);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 1, 0);
    controls.enableDamping = true;
    controls.minDistance = 1.2;
    controls.maxDistance = 12;
    controls.maxPolarAngle = Math.PI / 2 - 0.03;
    controls.autoRotateSpeed = 0.8;

    const m = { renderer, scene, camera, controls, env, grupo: null, trabajadores: [], hover: null };
    motor.current = m;

    const v = new THREE.Vector3();
    const reloj = new THREE.Timer();
    let raf;
    const loop = () => {
      reloj.update();
      const dt = Math.min(reloj.getDelta(), 0.05);
      controls.update();
      animarTrabajadores(m.trabajadores, performance.now() / 1000, dt);
      renderer.render(scene, camera);
      // etiquetas HTML siguiendo a cada persona (a los pies)
      const w = cont.clientWidth;
      const h = cont.clientHeight;
      m.trabajadores.forEach((t, i) => {
        const el = etiquetasRef.current[i];
        if (!el) return;
        t.getWorldPosition(v);
        v.y = -0.05;
        v.project(camera);
        const visible = v.z < 1 && Math.abs(v.x) < 1.2 && Math.abs(v.y) < 1.2;
        el.style.opacity = visible ? '1' : '0';
        el.style.transform = `translate(-50%, 0) translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px)`;
      });
      raf = requestAnimationFrame(loop);
    };
    loop();

    const ro = new ResizeObserver(() => {
      if (!cont.clientWidth || !cont.clientHeight) return;
      renderer.setSize(cont.clientWidth, cont.clientHeight);
      camera.aspect = cont.clientWidth / cont.clientHeight;
      camera.updateProjectionMatrix();
    });
    ro.observe(cont);

    // hover / toque: resaltar persona
    const ray = new THREE.Raycaster();
    const p = new THREE.Vector2();
    const elegir = (e) => {
      const r = renderer.domElement.getBoundingClientRect();
      p.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(p, camera);
      let o = ray.intersectObjects(m.trabajadores, true)[0]?.object;
      while (o && !o.userData.esTrabajador) o = o.parent;
      const nuevo = o || null;
      if (nuevo === m.hover) return;
      if (m.hover) resaltarTrabajador(m.hover, false);
      if (nuevo) resaltarTrabajador(nuevo, true);
      m.hover = nuevo;
      renderer.domElement.style.cursor = nuevo ? 'pointer' : 'grab';
      setHover(nuevo ? m.trabajadores.indexOf(nuevo) : -1);
    };
    const el = renderer.domElement;
    el.addEventListener('pointermove', elegir);
    el.addEventListener('pointerdown', elegir);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener('pointermove', elegir);
      el.removeEventListener('pointerdown', elegir);
      controls.dispose();
      scene.traverse((o) => {
        o.geometry?.dispose?.();
        (Array.isArray(o.material) ? o.material : o.material ? [o.material] : []).forEach((mt) => {
          mt.map?.dispose?.();
          mt.dispose?.();
        });
      });
      env.dispose();
      renderer.dispose();
      cont.removeChild(el);
      motor.current = null;
    };
  }, []);

  // Personas según el filtro
  useEffect(() => {
    const m = motor.current;
    if (!m) return;
    if (m.grupo) {
      m.scene.remove(m.grupo);
      m.grupo.traverse((o) => {
        o.geometry?.dispose?.();
        (Array.isArray(o.material) ? o.material : o.material ? [o.material] : []).forEach((mt) => {
          mt.map?.dispose?.();
          mt.dispose?.();
        });
      });
    }
    const grupo = new THREE.Group();
    const trabajadores = claveLista.split(',').map((clave, i, arr) => {
      const [uniforme, s] = clave.split('-');
      const t = crearTrabajador({ uniforme, mujer: s === 'm', env: m.env });
      t.position.x = (i - (arr.length - 1) / 2) * SEPARACION;
      grupo.add(t);
      return t;
    });
    m.scene.add(grupo);
    m.grupo = grupo;
    m.trabajadores = trabajadores;
    m.hover = null;
    setHover(-1);
    // encuadre: que entren todos
    const ancho = trabajadores.length * SEPARACION;
    const dist = Math.max(3.2, (ancho / 2 + 0.6) / Math.tan(THREE.MathUtils.degToRad(m.camera.fov / 2)) / Math.max(1, m.camera.aspect) + 0.5);
    m.camera.position.set(0, 1.45, dist);
    m.controls.target.set(0, 1, 0);
  }, [claveLista]);

  useEffect(() => {
    if (motor.current) motor.current.controls.autoRotate = girar;
  }, [girar]);

  useEffect(() => {
    const tecla = (e) => e.key === 'Escape' && onCerrar();
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, [onCerrar]);

  return (
    <div className="alm-galeria-fondo" onClick={onCerrar}>
      <div className="alm-galeria" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Personal del almacén">
        <div className="alm-galeria-cab">
          <h3><FaUsers /> Personal · uniformes 3D</h3>
          <div className="alm-galeria-filtros">
            {FILTROS.map(([k, t]) => (
              <button key={k} type="button" className={filtro === k ? 'activo' : ''} onClick={() => setFiltro(k)}>{t}</button>
            ))}
            <button type="button" onClick={() => setGirar((g) => !g)} title={girar ? 'Detener giro' : 'Girar'}>
              {girar ? <FaPause /> : <FaSyncAlt />}
            </button>
          </div>
          <button type="button" className="alm-galeria-cerrar" onClick={onCerrar} title="Cerrar"><FaTimes /></button>
        </div>
        <div className="alm-galeria-lienzo" ref={contRef}>
          {lista.map((p, i) => (
            <div key={p.clave} ref={(el) => (etiquetasRef.current[i] = el)} className={`alm-galeria-etiqueta u-${p.uniforme} ${hover === i ? 'activa' : ''}`}>
              <b>{p.titulo}</b>
              <span>{p.mujer ? 'Mujer' : 'Hombre'}</span>
              {hover === i && <small>{p.detalle}</small>}
            </div>
          ))}
        </div>
        <p className="alm-galeria-ayuda">Arrastra para girar · rueda o pellizco para acercar · pasa el mouse sobre una persona para resaltarla</p>
      </div>
    </div>
  );
}
