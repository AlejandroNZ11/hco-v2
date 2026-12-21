import { useEffect, useState } from 'react';

/** Celular: tarjetas en vez de tabla (mismo ancho que el @media de ciclico.css). */
export function useEsMovil(ancho = 680) {
  const consulta = `(max-width: ${ancho}px)`;
  const [movil, setMovil] = useState(() => window.matchMedia(consulta).matches);
  useEffect(() => {
    const mq = window.matchMedia(consulta);
    const cambio = () => setMovil(mq.matches);
    mq.addEventListener('change', cambio);
    return () => mq.removeEventListener('change', cambio);
  }, [consulta]);
  return movil;
}
