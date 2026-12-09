/**
 * Dibujo de anotaciones (recuadros, líneas, polígonos, esqueletos) sobre un canvas.
 * Se usa igual para el overlay en vivo y para la foto de evidencia, así lo que ve el operador es
 * exactamente lo que queda guardado.
 */
import type { Annotation, NormBox, NormPoint, Tone } from '../core/types';

export const TONE_COLOR: Record<Tone, string> = {
  ok: '#16a34a',
  warn: '#f59e0b',
  alert: '#dc2626',
  info: '#2563eb',
  neutral: '#94a3b8',
  count: '#7c3aed',
};

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, font: number) {
  ctx.font = `600 ${font}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width + 10;
  const top = Math.max(0, y - font - 8);
  ctx.fillStyle = color;
  ctx.fillRect(x, top, w, font + 8);
  ctx.fillStyle = '#fff';
  ctx.fillText(text, x + 5, top + font + 2);
}

function arrowHead(ctx: CanvasRenderingContext2D, a: [number, number], b: [number, number], size: number) {
  const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
  ctx.beginPath();
  ctx.moveTo(b[0], b[1]);
  ctx.lineTo(b[0] - size * Math.cos(ang - 0.45), b[1] - size * Math.sin(ang - 0.45));
  ctx.lineTo(b[0] - size * Math.cos(ang + 0.45), b[1] - size * Math.sin(ang + 0.45));
  ctx.closePath();
  ctx.fill();
}

export function drawAnnotations(ctx: CanvasRenderingContext2D, W: number, H: number, list: Annotation[]) {
  const font = Math.max(12, Math.round(Math.max(W, H) / 70));
  const lw = Math.max(2, Math.round(Math.max(W, H) / 450));
  const P = (p: NormPoint): [number, number] => [p[0] * W, p[1] * H];
  ctx.save();
  ctx.lineJoin = 'round';
  list.forEach((a) => {
    const color = TONE_COLOR[a.tone];
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lw;
    ctx.setLineDash([]);
    switch (a.kind) {
      case 'box': {
        const [x1, y1, x2, y2] = [a.box[0] * W, a.box[1] * H, a.box[2] * W, a.box[3] * H];
        ctx.lineWidth = a.thick ? lw * 2 : lw;
        ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
        if (a.label) label(ctx, a.label, x1, y1, color, font);
        break;
      }
      case 'line': {
        const pa = P(a.a);
        const pb = P(a.b);
        if (a.dashed) ctx.setLineDash([lw * 4, lw * 3]);
        ctx.beginPath();
        ctx.moveTo(pa[0], pa[1]);
        ctx.lineTo(pb[0], pb[1]);
        ctx.stroke();
        ctx.setLineDash([]);
        if (a.arrow) arrowHead(ctx, pa, pb, lw * 6);
        if (a.label) label(ctx, a.label, (pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, color, font);
        break;
      }
      case 'polygon': {
        if (a.points.length < 2) break;
        ctx.beginPath();
        a.points.forEach((p, i) => {
          const q = P(p);
          if (i === 0) ctx.moveTo(q[0], q[1]);
          else ctx.lineTo(q[0], q[1]);
        });
        ctx.closePath();
        if (a.fill) {
          ctx.globalAlpha = 0.18;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        ctx.stroke();
        if (a.label) {
          const q = P(a.points[0]);
          label(ctx, a.label, q[0], q[1] + font + 8, color, font);
        }
        break;
      }
      case 'points': {
        const r = a.radius ?? lw * 1.6;
        a.points.forEach((p) => {
          const q = P(p);
          ctx.beginPath();
          ctx.arc(q[0], q[1], r, 0, Math.PI * 2);
          ctx.fill();
        });
        break;
      }
      case 'skeleton': {
        a.edges.forEach(([i, j]) => {
          const p = a.points[i];
          const q = a.points[j];
          if (!p || !q) return;
          const pp = P(p);
          const qq = P(q);
          ctx.beginPath();
          ctx.moveTo(pp[0], pp[1]);
          ctx.lineTo(qq[0], qq[1]);
          ctx.stroke();
        });
        a.points.forEach((p) => {
          if (!p) return;
          const q = P(p);
          ctx.beginPath();
          ctx.arc(q[0], q[1], lw * 1.3, 0, Math.PI * 2);
          ctx.fill();
        });
        break;
      }
      case 'text': {
        const q = P(a.at);
        label(ctx, a.text, q[0], q[1], color, font);
        break;
      }
    }
  });
  ctx.restore();
}

/** Recorta una caja (con margen) de un canvas. */
export function cropCanvas(src: HTMLCanvasElement, box: NormBox, pad = 0.15, maxSide = 640): HTMLCanvasElement {
  const W = src.width;
  const H = src.height;
  const w = (box[2] - box[0]) * W;
  const h = (box[3] - box[1]) * H;
  const x = Math.max(0, box[0] * W - w * pad);
  const y = Math.max(0, box[1] * H - h * pad);
  const cw = Math.max(16, Math.min(W - x, w * (1 + 2 * pad)));
  const ch = Math.max(16, Math.min(H - y, h * (1 + 2 * pad)));
  const k = Math.min(1, maxSide / Math.max(cw, ch));
  const out = document.createElement('canvas');
  out.width = Math.round(cw * k);
  out.height = Math.round(ch * k);
  out.getContext('2d')?.drawImage(src, x, y, cw, ch, 0, 0, out.width, out.height);
  return out;
}
