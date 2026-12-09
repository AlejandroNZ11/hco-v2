/**
 * Visor de apuntado del lector OCR, encima del video: recuadro con esquinas, láser rojo (modo
 * Código) o cruz (modo Texto), fondo oscurecido fuera del recuadro, botón rojo de captura,
 * zoom y linterna cuando la cámara los soporta. Lo que queda dentro del marco es lo que se lee.
 */
import { useEffect, useRef, useState } from 'react';
import { FaBarcode, FaFont, FaLightbulb } from 'react-icons/fa';
import type { NormBox } from '../core/types';
import { visorBox, type OcrApuntado } from '../modules/ocrVisor';

interface Props {
  aspect: number;
  /** «Zona de lectura» dibujada para esta cámara (manda sobre el visor central). */
  customRoi: NormBox | null;
  modo: OcrApuntado;
  onModo: (m: OcrApuntado) => void;
  onShoot: () => void;
  summary: Record<string, unknown> | undefined;
  /** true cuando la cámara está transmitiendo (para leer zoom / linterna). */
  live: boolean;
  getTrack: () => MediaStreamTrack | null;
  manual: boolean;
}

interface Ultima {
  codigos?: { text: string; format: string }[];
  lote?: string | null;
  vencimiento?: string | null;
  texto?: string;
}

type ZoomCaps = { min: number; max: number; step: number };
type TrackCaps = MediaTrackCapabilities & { zoom?: ZoomCaps; torch?: boolean };

const isIOS = typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent);

function resultado(u: Ultima | null | undefined): string | null {
  if (!u) return null;
  const parts = [u.codigos?.[0]?.text, u.lote ? `Lote ${u.lote}` : null, u.vencimiento ? `Venc. ${u.vencimiento}` : null].filter(Boolean);
  if (parts.length) return parts.join(' · ');
  return u.texto ? u.texto : null;
}

export default function OcrVisor({ aspect, customRoi, modo, onModo, onShoot, summary, live, getTrack, manual }: Props) {
  const box = customRoi ?? visorBox(aspect, modo);
  const [x1, y1, x2, y2] = box;
  const estado = String(summary?.estado ?? '');
  const lecturas = Number(summary?.lecturas ?? 0);
  const texto = resultado(summary?.ultima as Ultima | null);

  // Destello verde + vibración corta cuando entra una lectura nueva
  const [flash, setFlash] = useState(false);
  const prevReads = useRef(lecturas);
  useEffect(() => {
    if (lecturas > prevReads.current) {
      setFlash(true);
      navigator.vibrate?.(40);
      const t = setTimeout(() => setFlash(false), 700);
      prevReads.current = lecturas;
      return () => clearTimeout(t);
    }
    prevReads.current = lecturas;
    return undefined;
  }, [lecturas]);

  // Zoom y linterna (Android Chrome; iPhone según versión). Si no hay soporte no se muestran.
  const [zoomCaps, setZoomCaps] = useState<ZoomCaps | null>(null);
  const [zoom, setZoom] = useState(1);
  const [torchOk, setTorchOk] = useState(false);
  const [torch, setTorch] = useState(false);
  useEffect(() => {
    if (!live) return;
    const track = getTrack();
    const caps = (track?.getCapabilities?.() ?? {}) as TrackCaps;
    const settings = (track?.getSettings?.() ?? {}) as MediaTrackSettings & { zoom?: number; torch?: boolean };
    if (caps.zoom && caps.zoom.max > caps.zoom.min) {
      setZoomCaps(caps.zoom);
      setZoom(settings.zoom ?? caps.zoom.min);
    } else setZoomCaps(null);
    setTorchOk(!!caps.torch);
    setTorch(!!settings.torch);
  }, [live, getTrack]);

  const apply = (c: Record<string, unknown>) => {
    const track = getTrack();
    track?.applyConstraints({ advanced: [c as MediaTrackConstraintSet] }).catch(() => undefined);
  };

  const tono = flash ? 'ok' : modo === 'codigo' && !customRoi ? 'scan' : 'aim';
  const hint = customRoi
    ? ['Pon la etiqueta dentro de la zona de lectura.', manual ? 'Pulsa el botón rojo para leer.' : 'El botón rojo lo toma al instante.']
    : modo === 'codigo'
      ? ['Códigos de barras / QR se leen solos.', 'Para texto usa el modo «Texto».']
      : ['Pon la cruz sobre el lote: se captura solo cuando varias lecturas coinciden.', 'El botón rojo lo toma al instante.'];
  if (manual && !customRoi) hint[0] = modo === 'codigo' ? 'Centra el código y pulsa el botón rojo.' : 'Pon la cruz sobre el lote y pulsa el botón rojo.';
  const tip = isIOS ? 'iPhone: no acerques demasiado (desenfoca). Aleja ~25 cm y ajusta el zoom.' : 'Si se ve borroso, aleja ~20–25 cm y usa el zoom.';
  const estadoTxt = estado === 'en movimiento' ? 'Mantén quieto…' : estado === 'leyendo' && modo === 'texto' ? 'Leyendo…' : null;

  return (
    <div className={`vcv-ocr${aspect >= 1 ? ' land' : ''}`}>
      {!customRoi && (
        <div className="vcv-ocr-modes" role="group" aria-label="Qué leer">
          <button type="button" className={modo === 'codigo' ? 'active' : ''} onClick={() => onModo('codigo')}>
            <FaBarcode /> Código
          </button>
          <button type="button" className={modo === 'texto' ? 'active' : ''} onClick={() => onModo('texto')}>
            <FaFont /> Texto
          </button>
        </div>
      )}

      <div
        className={`vcv-ocr-win ${tono}`}
        style={{ left: `${x1 * 100}%`, top: `${y1 * 100}%`, width: `${(x2 - x1) * 100}%`, height: `${(y2 - y1) * 100}%` }}
      >
        <i className="c tl" />
        <i className="c tr" />
        <i className="c bl" />
        <i className="c br" />
        {modo === 'codigo' && !customRoi ? <span className="laser" /> : <span className="cross" />}
        {estadoTxt && <span className="state">{estadoTxt}</span>}
      </div>

      <div className="vcv-ocr-hint" style={{ top: `calc(${y2 * 100}% + 10px)` }}>
        {texto && (
          <div className={`vcv-ocr-result${flash ? ' new' : ''}`} title={texto}>
            ✓ {texto.length > 60 ? `${texto.slice(0, 60)}…` : texto}
          </div>
        )}
        {hint.map((h) => (
          <p key={h}>{h}</p>
        ))}
        <p className="tip">{tip}</p>
      </div>

      {zoomCaps && (
        <label className="vcv-ocr-zoom">
          <span>{zoom.toFixed(1)}×</span>
          <input
            type="range"
            min={zoomCaps.min}
            max={Math.min(zoomCaps.max, zoomCaps.min * 8)}
            step={zoomCaps.step || 0.1}
            value={zoom}
            onChange={(e) => {
              const z = Number(e.target.value);
              setZoom(z);
              apply({ zoom: z });
            }}
            aria-label="Zoom"
          />
        </label>
      )}
      <div className="vcv-ocr-controls">
        <div className="vcv-ocr-buttons">
          {torchOk ? (
            <button
              type="button"
              className={`vcv-ocr-torch${torch ? ' on' : ''}`}
              onClick={() => {
                apply({ torch: !torch });
                setTorch(!torch);
              }}
              title="Linterna"
              aria-label="Linterna"
            >
              <FaLightbulb />
            </button>
          ) : (
            <span className="vcv-ocr-spacer" />
          )}
          <button type="button" className="vcv-ocr-shoot" onClick={onShoot} title="Leer ahora" aria-label="Leer ahora" />
          <span className="vcv-ocr-spacer" />
        </div>
      </div>
    </div>
  );
}
