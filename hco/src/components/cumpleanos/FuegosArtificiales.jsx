import { useEffect, useRef } from 'react';

// Fuegos artificiales en <canvas>: un cohete sube desde abajo dejando estela
// y al llegar arriba explota en chispas que caen con gravedad y se apagan.

const COLORES = ['#ffd43b', '#ff6b6b', '#74c0fc', '#69db7c', '#ffffff', '#b197fc', '#ff922b', '#63e6be', '#f783ac'];
const GRAVEDAD = 0.08;        // gravedad del cohete (px/cuadro² a 60 fps)
const GRAVEDAD_CHISPA = 0.045; // las chispas caen más suave
const MAX_COHETES = 5;

const azar = (min, max) => min + Math.random() * (max - min);
const colorAzar = () => COLORES[Math.floor(Math.random() * COLORES.length)];

export default function FuegosArtificiales({ className = '' }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    let ancho = 0;
    let alto = 0;
    let dpr = 1;

    const ajustar = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      ancho = canvas.clientWidth;
      alto = canvas.clientHeight;
      canvas.width = Math.floor(ancho * dpr);
      canvas.height = Math.floor(alto * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    ajustar();
    window.addEventListener('resize', ajustar);

    const cohetes = [];
    const chispas = [];
    const escala = () => Math.max(0.7, Math.min(1.3, ancho / 850)); // explosiones más chicas en celular

    // Tamaño de cada fuego: unos chicos, otros medianos y algunos GRANDES
    const tamanoAzar = () => {
      const r = Math.random();
      if (r < 0.3) return { tam: azar(0.55, 0.8), alto: [0.25, 0.5] };   // pequeño
      if (r < 0.7) return { tam: azar(1, 1.4), alto: [0.15, 0.4] };      // mediano
      return { tam: azar(1.9, 2.6), alto: [0.08, 0.28] };                // grande (explota más arriba)
    };

    const lanzar = () => {
      if (cohetes.length >= MAX_COHETES) return;
      const t = tamanoAzar();
      const x = azar(ancho * 0.12, ancho * 0.88);
      const destinoY = azar(alto * t.alto[0], alto * t.alto[1]);
      // velocidad necesaria para llegar justo a destinoY (v² = 2·g·h; el cohete frena con 0.95·g)
      const vy = -Math.sqrt(2 * GRAVEDAD * 0.95 * (alto + 10 - destinoY));
      cohetes.push({ x, y: alto + 10, vx: azar(-0.6, 0.6), vy, color: colorAzar(), estela: [], tam: t.tam });
    };

    const explotar = (c) => {
      // radio aprox. en escritorio: pequeño ~130px, mediano ~250px, grande ~500px
      const s = escala() * Math.min(1.6, c.tam * 0.75);
      const tipo = Math.random();
      // los grandes tienen muchas más chispas
      const cantidad = Math.round(azar(80, 120) * Math.min(2.2, Math.max(0.6, c.tam)) * escala());
      const color2 = colorAzar();
      for (let i = 0; i < cantidad; i += 1) {
        const ang = (Math.PI * 2 * i) / cantidad + azar(-0.05, 0.05);
        // tipo < 0.35: anillo perfecto; resto: peonía (velocidades variadas)
        const vel = (tipo < 0.35 ? 4.2 : azar(1.2, 5)) * s;
        chispas.push({
          x: c.x,
          y: c.y,
          vx: Math.cos(ang) * vel,
          vy: Math.sin(ang) * vel,
          vida: 1,
          decae: azar(0.008, 0.013) / Math.max(1, c.tam * 0.6), // los grandes duran más
          color: Math.random() < 0.7 ? c.color : color2,
          tam: azar(2, 3.2) * Math.min(1.5, Math.max(0.75, c.tam)) * escala(),
          brillo: Math.random() < 0.3
        });
      }
      // destello central
      chispas.push({ x: c.x, y: c.y, vx: 0, vy: 0, vida: 1, decae: 0.08, color: '#ffffff', tam: 18 * Math.min(2, s), flash: true });
    };

    let ultimoLanzamiento = 0;
    let siguiente = 300;
    let raf = 0;
    let tAnterior = 0;

    const cuadro = (t) => {
      raf = requestAnimationFrame(cuadro);
      // dt = 1 a 60 fps: la animación va a la misma velocidad en cualquier equipo
      const dt = tAnterior ? Math.min(3, (t - tAnterior) / 16.67) : 1;
      tAnterior = t;

      if (t - ultimoLanzamiento > siguiente) {
        lanzar();
        if (Math.random() < 0.3) lanzar(); // a veces salen dos juntos
        ultimoLanzamiento = t;
        siguiente = azar(700, 1500);
      }

      ctx.clearRect(0, 0, ancho, alto);
      ctx.globalCompositeOperation = 'lighter';

      // Cohetes subiendo con estela
      for (let i = cohetes.length - 1; i >= 0; i -= 1) {
        const c = cohetes[i];
        c.estela.push({ x: c.x, y: c.y });
        if (c.estela.length > 10) c.estela.shift();
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.vy += GRAVEDAD * 0.95 * dt;

        ctx.beginPath();
        c.estela.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.lineTo(c.x, c.y);
        ctx.strokeStyle = 'rgba(255, 220, 150, 0.55)';
        ctx.lineWidth = c.tam > 1.5 ? 3 : 2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(c.x, c.y, c.tam > 1.5 ? 3.4 : 2.4, 0, Math.PI * 2);
        ctx.fillStyle = '#fff6d5';
        ctx.fill();

        if (c.vy >= -0.6) { // llegó a la cima: ¡boom!
          explotar(c);
          cohetes.splice(i, 1);
        }
      }

      // Chispas de la explosión
      for (let i = chispas.length - 1; i >= 0; i -= 1) {
        const p = chispas[i];
        p.vida -= p.decae * dt;
        if (p.vida <= 0) { chispas.splice(i, 1); continue; }

        if (p.flash) {
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.tam * 2);
          g.addColorStop(0, `rgba(255,255,255,${p.vida * 0.9})`);
          g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.tam * 2, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }

        const px = p.x;
        const py = p.y;
        const roce = Math.pow(0.985, dt);
        p.vx *= roce;
        p.vy = p.vy * roce + GRAVEDAD_CHISPA * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;

        const parpadeo = p.brillo && p.vida < 0.5 ? (Math.random() < 0.5 ? 0.2 : 1) : 1;
        ctx.globalAlpha = Math.max(0, p.vida) * parpadeo;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.tam;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      ctx.globalCompositeOperation = 'source-over';
    };

    raf = requestAnimationFrame(cuadro);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', ajustar);
    };
  }, []);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
