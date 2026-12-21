import { useEffect, useRef, useState } from 'react';
import { FaBatteryThreeQuarters, FaTachometerAlt } from 'react-icons/fa';
import { obtenerRespuestasDeItems } from '../../services/mheService';

// Valores ya consultados. La clave incluye actualizado_el: si se edita el checklist, se vuelve a pedir.
const cacheValores = new Map();

const leerValor = (respuestas, items) => {
  const ids = items.map((p) => String(p.id));
  const texto = respuestas
    .filter((r) => ids.includes(String(r.item_id)))
    .map((r) => String(r.respuesta_texto ?? '').trim())
    .find(Boolean);
  return texto || null;
};

/**
 * Serie del equipo. Si su categoría tiene preguntas de batería y/u horómetro, al pasar el mouse
 * (o tocar en el celular) muestra los valores registrados en ESE checklist.
 */
export default function SerieEquipoTooltip({ insp, itemsBateria = [], itemsContador = [] }) {
  const serie = insp.equipos?.serie || 'N/A';
  const clave = `${insp.id}|${insp.actualizado_el || ''}`;

  const [posicion, setPosicion] = useState(null); // null = oculto
  const [resultado, setResultado] = useState(null); // { clave, bateria, horometro, error }
  const ancla = useRef(null);
  const abierto = posicion !== null;

  // La posición es fija en pantalla: al desplazar la página o la tabla se oculta
  useEffect(() => {
    if (!abierto) return undefined;
    const ocultar = () => setPosicion(null);
    window.addEventListener('scroll', ocultar, true);
    return () => window.removeEventListener('scroll', ocultar, true);
  }, [abierto]);

  if (itemsBateria.length === 0 && itemsContador.length === 0) return serie;

  const mostrar = async () => {
    const r = ancla.current.getBoundingClientRect();
    const abajo = r.top < 100;
    setPosicion({ left: r.left + r.width / 2, top: abajo ? r.bottom + 8 : r.top - 8, abajo });

    if (cacheValores.has(clave)) {
      setResultado(cacheValores.get(clave));
      return;
    }
    try {
      const respuestas = await obtenerRespuestasDeItems(
        insp.id,
        [...itemsBateria, ...itemsContador].map((p) => p.id)
      );
      const valores = {
        clave,
        bateria: leerValor(respuestas, itemsBateria),
        horometro: leerValor(respuestas, itemsContador)
      };
      // Sin datos no se guarda: las respuestas pueden llegar segundos después que la inspección
      if (valores.bateria || valores.horometro) cacheValores.set(clave, valores);
      setResultado(valores);
    } catch (err) {
      console.warn('No se pudo leer batería/horómetro:', err);
      setResultado({ clave, error: true });
    }
  };

  const ocultar = () => setPosicion(null);

  const datos = resultado?.clave === clave ? resultado : null;
  const textoValor = (valor, sufijo = '') => {
    if (!datos) return 'Cargando…';
    if (datos.error) return 'No disponible';
    return valor ? `${valor}${sufijo}` : 'Sin dato';
  };
  const bateriaBaja = datos?.bateria && parseFloat(datos.bateria) < 30;
  const idTooltip = `serie-tooltip-${insp.id}`;

  return (
    <span
      ref={ancla}
      className="serie-con-tooltip"
      tabIndex={0}
      aria-describedby={abierto ? idTooltip : undefined}
      onMouseEnter={mostrar}
      onMouseLeave={ocultar}
      onFocus={mostrar}
      onBlur={ocultar}
    >
      {serie}
      {abierto && (
        <span
          id={idTooltip}
          role="tooltip"
          className={`serie-tooltip ${posicion.abajo ? 'abajo' : ''}`}
          style={{ left: posicion.left, top: posicion.top }}
        >
          {itemsBateria.length > 0 && (
            <span className="serie-tooltip-fila">
              <FaBatteryThreeQuarters aria-hidden="true" />
              Batería: <b className={bateriaBaja ? 'baja' : ''}>{textoValor(datos?.bateria, '%')}</b>
            </span>
          )}
          {itemsContador.length > 0 && (
            <span className="serie-tooltip-fila">
              <FaTachometerAlt aria-hidden="true" />
              Horómetro: <b>{textoValor(datos?.horometro)}</b>
            </span>
          )}
        </span>
      )}
    </span>
  );
}
