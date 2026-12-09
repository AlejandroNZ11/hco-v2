/**
 * Vista 3D (three.js) del CD: piso, racks del Almacén 3D, zonas y cámaras con su cono de visión,
 * coloreadas por estado en vivo (en línea / sin señal / desconectada / error).
 * Clic en una cámara la selecciona.
 */
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SiteConfig } from '../../config/schema';
import type { CameraLive } from '../hooks';
import type { PlanBase } from './almacenLayout';

const LIVE_COLOR: Record<string, number> = { online: 0x16a34a, stale: 0xf59e0b, offline: 0x94a3b8, paused: 0x64748b, error: 0xdc2626 };

function labelSprite(text: string, color = '#0f172a') {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  const font = 48;
  ctx.font = `600 ${font}px system-ui, sans-serif`;
  c.width = Math.ceil(ctx.measureText(text).width + 24);
  c.height = font + 20;
  ctx.font = `600 ${font}px system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = color;
  ctx.fillText(text, 12, font);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  sp.scale.set(c.width / 40, c.height / 40, 1);
  return sp;
}

interface Props {
  site: SiteConfig;
  base: PlanBase;
  statuses: Map<string, CameraLive>;
  selected: string | null;
  onSelect: (id: string | null) => void;
}

export default function Plano3D({ site, base, statuses, selected, onSelect }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onSelectRef = useRef(onSelect);
  const viewRef = useRef<{ camera: THREE.PerspectiveCamera; controls: OrbitControls } | null>(null);

  useEffect(() => {
    onSelectRef.current = onSelect;
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const W = host.clientWidth || 800;
    const H = host.clientHeight || 500;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.setSize(W, H);
    host.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf1f5f9);
    const b = base.source === 'almacen' ? base.bounds : { xMin: 0, xMax: site.sitio.ancho_m, zMin: 0, zMax: site.sitio.largo_m };
    const cx = (b.xMin + b.xMax) / 2;
    const cz = (b.zMin + b.zMax) / 2;
    const span = Math.max(b.xMax - b.xMin, b.zMax - b.zMin);
    const prev = viewRef.current;
    const camera = new THREE.PerspectiveCamera(50, W / H, 0.1, span * 10);
    const controls = new OrbitControls(camera, renderer.domElement);
    if (prev) {
      camera.position.copy(prev.camera.position);
      controls.target.copy(prev.controls.target);
    } else {
      camera.position.set(cx + span * 0.35, span * 0.75, cz + span * 0.85);
      controls.target.set(cx, 0, cz);
    }
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2.05;
    controls.update();
    viewRef.current = { camera, controls };

    scene.add(new THREE.HemisphereLight(0xffffff, 0x94a3b8, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 0.8);
    sun.position.set(cx + span, span, cz + span / 2);
    scene.add(sun);

    const disposables: { dispose(): void }[] = [];
    const track = <T extends { dispose(): void }>(x: T) => {
      disposables.push(x);
      return x;
    };

    // Piso
    const floor = new THREE.Mesh(
      track(new THREE.PlaneGeometry(b.xMax - b.xMin, b.zMax - b.zMin)),
      track(new THREE.MeshStandardMaterial({ color: 0xe2e8f0 })),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(cx, 0, cz);
    scene.add(floor);
    const grid = new THREE.GridHelper(span, Math.round(span / 2), 0xcbd5e1, 0xe2e8f0);
    grid.position.set(cx, 0.01, cz);
    scene.add(grid);

    // Racks del almacén
    const rackMat = track(new THREE.MeshStandardMaterial({ color: 0x64748b, transparent: true, opacity: 0.55 }));
    const rackH = Math.min(site.sitio.alto_m * 0.8, 9);
    base.racks.forEach((r) => {
      const g = track(new THREE.BoxGeometry(Math.max(0.2, r.x1 - r.x0), rackH, Math.max(0.2, r.z1 - r.z0)));
      const m = new THREE.Mesh(g, rackMat);
      m.position.set((r.x0 + r.x1) / 2, rackH / 2, (r.z0 + r.z1) / 2);
      scene.add(m);
    });

    // Zonas
    site.zonas.forEach((z) => {
      const shape = new THREE.Shape(z.poligono.map(([x, zz]) => new THREE.Vector2(x, zz)));
      const g = track(new THREE.ShapeGeometry(shape));
      const mat = track(new THREE.MeshBasicMaterial({ color: z.color, transparent: true, opacity: 0.35, side: THREE.DoubleSide }));
      const mesh = new THREE.Mesh(g, mat);
      // Shape está en (x, y): se acuesta para que y → z
      mesh.rotation.x = Math.PI / 2;
      mesh.position.y = 0.03;
      scene.add(mesh);
      const lbl = labelSprite(z.nombre, z.color);
      lbl.position.set(z.poligono[0][0], 0.8, z.poligono[0][1]);
      scene.add(lbl);
    });

    // Cámaras con cono de visión
    const pickables: THREE.Object3D[] = [];
    site.camaras.forEach((c) => {
      const live = statuses.get(c.id)?.live ?? 'offline';
      const color = LIVE_COLOR[live];
      const group = new THREE.Group();
      group.position.set(c.posicion.x, Math.max(0.5, c.posicion.y), c.posicion.z);
      const body = new THREE.Mesh(
        track(new THREE.BoxGeometry(0.5, 0.35, 0.7)),
        track(new THREE.MeshStandardMaterial({ color, emissive: c.id === selected ? 0x1e3a8a : 0x000000 })),
      );
      body.userData.cameraId = c.id;
      pickables.push(body);
      group.add(body);
      // cono: apunta hacia el rumbo y baja según la inclinación
      const len = c.alcance_m;
      const radius = Math.tan(((c.fov_deg / 2) * Math.PI) / 180) * len;
      const cone = new THREE.Mesh(
        track(new THREE.ConeGeometry(radius, len, 24, 1, true)),
        track(new THREE.MeshBasicMaterial({ color, transparent: true, opacity: c.id === selected ? 0.25 : 0.12, side: THREE.DoubleSide, depthWrite: false })),
      );
      cone.geometry.translate(0, -len / 2, 0); // vértice en el origen
      cone.rotation.x = -Math.PI / 2; // apunta a +z
      const aim = new THREE.Group();
      aim.add(cone);
      aim.rotation.y = (c.rumbo_deg * Math.PI) / 180;
      aim.rotateX((c.inclinacion_deg * Math.PI) / 180);
      group.add(aim);
      const lbl = labelSprite(`${c.nombre || c.id}`, live === 'online' ? '#166534' : '#334155');
      lbl.position.set(0, 0.9, 0);
      group.add(lbl);
      // poste hasta el piso
      const pole = new THREE.Mesh(track(new THREE.CylinderGeometry(0.04, 0.04, group.position.y)), track(new THREE.MeshBasicMaterial({ color: 0x475569 })));
      pole.position.y = -group.position.y / 2;
      group.add(pole);
      scene.add(group);
    });

    const ray = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    let downAt: [number, number] | null = null;
    const onDown = (e: PointerEvent) => {
      downAt = [e.clientX, e.clientY];
    };
    const onUp = (e: PointerEvent) => {
      if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return; // fue arrastre
      const r = renderer.domElement.getBoundingClientRect();
      mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(mouse, camera);
      const hit = ray.intersectObjects(pickables)[0];
      onSelectRef.current(hit ? (hit.object.userData.cameraId as string) : null);
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);

    const ro = new ResizeObserver(() => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    ro.observe(host);

    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      controls.dispose();
      scene.traverse((o) => {
        const sp = o as THREE.Sprite;
        if (sp.isSprite) {
          sp.material.map?.dispose();
          sp.material.dispose();
        }
      });
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      host.removeChild(renderer.domElement);
    };
  }, [site, base, statuses, selected]);

  return <div ref={hostRef} className="vcv-3d" />;
}
