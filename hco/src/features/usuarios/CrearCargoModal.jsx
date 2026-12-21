import { useEffect, useRef, useState } from 'react';
import { crearCargo, obtenerCargos } from '../../services/empleadosService';

const MAX_NOMBRE = 80;
const limpiar = (v) => String(v || '').trim().replace(/\s+/g, ' ');
// "Operário " y "operario" son el mismo cargo: se compara sin tildes, mayúsculas ni espacios de más
const normalizar = (v) => limpiar(v).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/**
 * Crea un cargo que no existe en la lista. Si ya hay uno con el mismo nombre, no lo duplica:
 * ofrece usar el existente. `onListo(cargo)` recibe el cargo creado (o el existente elegido).
 */
export default function CrearCargoModal({ isOnline, onCancelar, onListo }) {
  const [nombre, setNombre] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const [existente, setExistente] = useState(null);
  const inputRef = useRef(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && !enviando && onCancelar();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enviando, onCancelar]);

  const nombreLimpio = limpiar(nombre);
  const puedeGuardar = Boolean(nombreLimpio) && isOnline && !enviando && !existente;

  const guardar = async (e) => {
    e.preventDefault();
    if (!puedeGuardar) return;
    setEnviando(true);
    setError('');
    try {
      // Se compara con la lista del servidor: otro usuario pudo crearlo hace un momento
      const cargos = await obtenerCargos();
      const repetido = (cargos || []).find((c) => normalizar(c.nombre) === normalizar(nombreLimpio));
      if (repetido) {
        setExistente(repetido);
        setEnviando(false);
        return;
      }
      await onListo(await crearCargo(nombreLimpio));
    } catch (err) {
      setError(err.message || 'No se pudo crear el cargo.');
      setEnviando(false);
    }
  };

  return (
    <div className="crear-cargo-overlay" role="dialog" aria-modal="true" aria-labelledby="crear-cargo-titulo">
      <form className="crear-cargo-box" onSubmit={guardar} noValidate>
        <h3 id="crear-cargo-titulo">Crear cargo</h3>
        <p>El cargo nuevo quedará disponible en la lista y seleccionado para este usuario.</p>

        <div className="field">
          <label htmlFor="crear-cargo-nombre">Nombre del cargo</label>
          <input
            id="crear-cargo-nombre"
            ref={inputRef}
            type="text"
            autoComplete="off"
            maxLength={MAX_NOMBRE}
            value={nombre}
            disabled={enviando}
            onChange={(e) => { setNombre(e.target.value); setExistente(null); setError(''); }}
          />
        </div>

        {!isOnline && <div className="crear-cargo-aviso">Necesitas conexión a internet para crear un cargo.</div>}
        {existente && (
          <div className="crear-cargo-aviso">
            Ya existe el cargo <strong>{existente.nombre}</strong>.{' '}
            <button type="button" className="link-crear-cargo" onClick={() => onListo(existente)}>Usar este cargo</button>
          </div>
        )}
        {error && <div className="crear-cargo-aviso error" role="alert">{error}</div>}

        <div className="crear-cargo-botones">
          <button type="button" className="secondary-btn" onClick={onCancelar} disabled={enviando}>Cancelar</button>
          <button type="submit" className="primary-btn" disabled={!puedeGuardar}>
            {enviando ? 'Guardando…' : 'Guardar cargo'}
          </button>
        </div>
      </form>
    </div>
  );
}
