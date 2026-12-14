import { useEffect, useRef, useState } from 'react';
import { FaTrashAlt, FaExclamationTriangle } from 'react-icons/fa';

const MIN_MOTIVO = 10;
const normalizar = (v) => String(v || '').trim().toUpperCase();

/**
 * Confirmación a prueba de errores (poka-yoke) para eliminar una inspección MHE:
 *   1. Muestra el detalle del checklist para que se vea QUÉ se va a borrar.
 *   2. Exige un motivo (queda guardado junto con la copia del checklist).
 *   3. Exige escribir la serie del equipo: el botón no se activa hasta que coincida.
 */
export default function EliminarInspeccionModal({ inspeccion, formatearFecha, onCancelar, onConfirmar }) {
  const [motivo, setMotivo] = useState('');
  const [serieEscrita, setSerieEscrita] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const motivoRef = useRef(null);

  const serie = inspeccion.equipos?.serie || '';
  // Sin serie (dato incompleto) se pide escribir ELIMINAR
  const textoConfirmacion = serie || 'ELIMINAR';
  const motivoOk = motivo.trim().length >= MIN_MOTIVO;
  const serieOk = normalizar(serieEscrita) === normalizar(textoConfirmacion);
  const puedeEliminar = motivoOk && serieOk && !enviando;
  const yaAprobada = inspeccion.estado_proceso === 'APROBADO';

  useEffect(() => {
    motivoRef.current?.focus();
    const onKey = (e) => e.key === 'Escape' && !enviando && onCancelar();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enviando, onCancelar]);

  const confirmar = async () => {
    if (!puedeEliminar) return;
    setEnviando(true);
    setError('');
    try {
      await onConfirmar(motivo.trim());
    } catch (err) {
      setError(err.message || 'No se pudo eliminar la inspección.');
      setEnviando(false);
    }
  };

  return (
    <div className="eliminar-insp-overlay" role="alertdialog" aria-modal="true" aria-labelledby="eliminar-insp-titulo">
      <div className="eliminar-insp-box">
        <div className="eliminar-insp-header">
          <FaTrashAlt />
          <h3 id="eliminar-insp-titulo">Eliminar inspección</h3>
        </div>

        <p className="eliminar-insp-aviso">
          <FaExclamationTriangle /> Esta acción <strong>no se puede deshacer</strong> desde la app. El checklist
          desaparecerá del tracking en todos los dispositivos (queda una copia de respaldo con el motivo).
        </p>

        <dl className="eliminar-insp-detalle">
          <dt>Fecha y hora</dt><dd>{formatearFecha(inspeccion.fecha_hora)}</dd>
          <dt>Equipo (serie)</dt><dd><strong>{serie || 'N/A'}</strong></dd>
          <dt>Categoría</dt><dd>{inspeccion.equipos?.categorias_equipos?.nombre || 'N/A'}</dd>
          <dt>Área</dt><dd>{inspeccion.areas?.nombre || inspeccion.area?.nombre || '-'}</dd>
          <dt>Registrado por</dt><dd>{inspeccion.registrado_por_nombre || '-'}</dd>
          <dt>Estado</dt><dd>{inspeccion.estado_proceso || 'PENDIENTE'} · {inspeccion.estado_mhe || '-'}</dd>
        </dl>

        {yaAprobada && (
          <p className="eliminar-insp-aprobada">Ojo: esta inspección ya está <strong>APROBADA</strong>.</p>
        )}

        <label className="eliminar-insp-label" htmlFor="eliminar-insp-motivo">
          1. Motivo de la eliminación
        </label>
        <textarea
          id="eliminar-insp-motivo"
          ref={motivoRef}
          rows={2}
          value={motivo}
          disabled={enviando}
          maxLength={300}
          placeholder="Ej.: Checklist registrado con el usuario de otra persona"
          onChange={(e) => setMotivo(e.target.value)}
        />
        <small className={motivoOk ? 'ok' : ''}>
          {motivoOk ? '✓ Motivo registrado' : `Mínimo ${MIN_MOTIVO} caracteres (${motivo.trim().length}/${MIN_MOTIVO})`}
        </small>

        <label className="eliminar-insp-label" htmlFor="eliminar-insp-serie">
          2. Para confirmar, escribe <strong>{textoConfirmacion}</strong>
        </label>
        <input
          id="eliminar-insp-serie"
          type="text"
          autoComplete="off"
          value={serieEscrita}
          disabled={enviando}
          placeholder={textoConfirmacion}
          className={serieEscrita && !serieOk ? 'no-coincide' : ''}
          onChange={(e) => setSerieEscrita(e.target.value)}
          onPaste={(e) => e.preventDefault()}
          onKeyDown={(e) => e.key === 'Enter' && confirmar()}
        />
        {serieEscrita && !serieOk && <small className="error">No coincide con la serie del equipo</small>}

        {error && <p className="eliminar-insp-error">{error}</p>}

        <div className="eliminar-insp-botones">
          <button type="button" className="btn-cancelar" onClick={onCancelar} disabled={enviando}>
            Cancelar
          </button>
          <button type="button" className="btn-eliminar" onClick={confirmar} disabled={!puedeEliminar}>
            <FaTrashAlt /> {enviando ? 'Eliminando…' : 'Eliminar definitivamente'}
          </button>
        </div>
      </div>
    </div>
  );
}
