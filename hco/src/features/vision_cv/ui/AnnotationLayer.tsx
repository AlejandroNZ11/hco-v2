/**
 * Canvas que pinta anotaciones a la resolución real del contenedor (ResizeObserver + devicePixelRatio).
 * Se usa para mostrar la línea con la cámara apagada y como vista previa al editarla, con el
 * mismo dibujo (`drawAnnotations`) que el overlay en vivo y la foto de evidencia.
 */
import { useEffect, useRef } from 'react';
import type { Annotation } from '../core/types';
import { drawAnnotations } from '../engine/draw';

export default function AnnotationLayer({ annotations, className = 'vcv-overlay' }: { annotations: Annotation[]; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const paint = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(c.clientWidth * dpr));
      const h = Math.max(1, Math.round(c.clientHeight * dpr));
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      // escala visual en px CSS: drawAnnotations usa max(W,H)/640 → se compensa el dpr
      ctx.save();
      ctx.scale(dpr, dpr);
      drawAnnotations(ctx, w / dpr, h / dpr, annotations);
      ctx.restore();
    };
    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(c);
    return () => ro.disconnect();
  }, [annotations]);

  return <canvas ref={ref} className={className} />;
}
