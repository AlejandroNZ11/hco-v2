import { useEffect, useMemo, useRef, useState } from 'react';
import { FaTachometerAlt } from 'react-icons/fa';
import { obtenerHorometros } from '../../services/mheService';
import { HOROMETRO_MAXIMO, redondear, topeHorometro, explicarSaltoHorometro } from './horometro';

const MIN_MOTIVO = 10;
const MAX_POSTERIORES = 40;
const MAX_ANTERIORES = 5; // de referencia: con qué valor correcto continuar

const aNumero = (v) => {
  const n = Number(v);
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};

/**
 * Corrección de horómetros de un equipo (solo SUPERADMIN). Se abre desde un checklist y muestra
 * también los siguientes (y algunos anteriores) para regularizar la secuencia de una sola vez.
 * Marca los que no cuadran, pero deja guardar por partes.
 */
export default function CorregirHorometrosModal({ inspeccion, inspecciones, itemsContador, formatearFecha, onCancelar, onConfirmar }) {
  // Lista fija mientras la ventana está abierta (el tiempo real no debe mover las filas). Más reciente arriba.
  const [{ filas, hayMas }] = useState(() => {
    const delEquipo = inspecciones.filter(
      (i) => String(i.equipo_id) === String(inspeccion.equipo_id) && !String(i.id).startsWith('local_')
    );
    const idx = delEquipo.findIndex((i) => i.id === inspeccion.id);
    const inicio = Math.max(0, idx - MAX_POSTERIORES);
    return { filas: delEquipo.slice(inicio, idx + 1 + MAX_ANTERIORES), hayMas: inicio > 0 };
  });

  const [originales, setOriginales] = useState(null);
  const [valores, setValores] = useState({});
  const [motivo, setMotivo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const inputs = useRef({});

  useEffect(() => {
    let activo = true;
    obtenerHorometros(filas.map((f) => f.id), itemsContador.map((p) => p.id))
      .then((datos) => {
        if (!activo) return;
        setOriginales(datos);
        setValores(datos);
      })
      .catch((err) => activo && setError(err.message));
    return () => { activo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!originales) return;
    const input = inputs.current[inspeccion.id];
    input?.focus();
    input?.select();
    input?.scrollIntoView({ block: 'center' });
  }, [originales, inspeccion.id]);

  const cambiadas = useMemo(
    () => (originales ? filas.filter((f) => f.id in originales && aNumero(valores[f.id]) !== aNumero(originales[f.id])) : []),
    [filas, originales, valores]
  );
  const hayCambios = cambiadas.length > 0;

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && !enviando && !hayCambios && onCancelar();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enviando, hayCambios, onCancelar]);

  // Problema de cada fila comparada con el checklist anterior que tenga horómetro
  const problemas = useMemo(() => {
    const mapa = {};
    if (!originales) return mapa;
    filas.forEach((f, i) => {
      if (!(f.id in originales)) return;
      const n = aNumero(valores[f.id]);
      if (n === null || n <= 0 || n > HOROMETRO_MAXIMO) {
        mapa[f.id] = { invalido: true, texto: 'Escriba un número mayor a 0, de máximo 5 dígitos' };
        return;
      }
      const previa = filas.slice(i + 1).find((x) => aNumero(valores[x.id]) !== null);
      if (!previa) return;
      const ant = aNumero(valores[previa.id]);
      if (n < ant) {
        mapa[f.id] = { texto: `Debe ser igual o mayor al anterior (${ant})` };
      } else {
        const tope = topeHorometro(ant, previa.fecha_hora, f.fecha_hora);
        if (n > tope) {
          mapa[f.id] = { texto: `Máximo ${tope}: ${explicarSaltoHorometro(ant, previa.fecha_hora, f.fecha_hora)}` };
        }
      }
    });
    return mapa;
  }, [filas, originales, valores]);

  const porRegularizar = Object.keys(problemas).length;
  const motivoOk = motivo.trim().length >= MIN_MOTIVO;
  const cambiosValidos = cambiadas.every((f) => !problemas[f.id]?.invalido);
  const puedeGuardar = hayCambios && cambiosValidos && motivoOk && !enviando;

  const cambiar = (id, valor) => setValores((prev) => ({ ...prev, [id]: valor }));

  // Error arrastrado: suma/resta a los checklists posteriores la misma diferencia de esta fila
  const aplicarDiferencia = (indice) => {
    const id = filas[indice].id;
    const diferencia = aNumero(valores[id]) - aNumero(originales[id]);
    setValores((prev) => {
      const nuevo = { ...prev };
      filas.slice(0, indice).forEach((f) => {
        const base = aNumero(originales[f.id]);
        if (base !== null) nuevo[f.id] = String(redondear(base + diferencia));
      });
      return nuevo;
    });
  };

  // Enter pasa al checklist siguiente en el tiempo (la fila de arriba)
  const irAlSiguiente = (indice) => {
    for (let i = indice - 1; i >= 0; i--) {
      const input = inputs.current[filas[i].id];
      if (input) {
        input.focus();
        input.select();
        return;
      }
    }
  };

  const guardar = async () => {
    if (!puedeGuardar) return;
    setEnviando(true);
    setError('');
    try {
      await onConfirmar(
        cambiadas.map((f) => ({ inspeccion_id: f.id, horometro: aNumero(valores[f.id]) })),
        motivo.trim()
      );
    } catch (err) {
      setError(err.message || 'No se pudieron corregir los horómetros.');
      setEnviando(false);
    }
  };

  return (
    <div className="eliminar-insp-overlay" role="dialog" aria-modal="true" aria-labelledby="corregir-horo-titulo">
      <div className="eliminar-insp-box corregir-horo-box">
        <div className="eliminar-insp-header">
          <FaTachometerAlt />
          <h3 id="corregir-horo-titulo">Corregir horómetros · {inspeccion.equipos?.serie || 'N/A'}</h3>
        </div>

        <p className="corregir-horo-ayuda">
          El más reciente está arriba. Corrija desde el valor equivocado y siga hacia arriba (con Enter pasa al siguiente).
          {hayMas && ` Se muestran los ${MAX_POSTERIORES} checklists siguientes; los más nuevos se corrigen abriendo desde uno de ellos.`}
        </p>

        {!originales && !error && <p className="corregir-horo-ayuda">Cargando horómetros…</p>}

        {originales && (
          <div className="corregir-horo-lista">
            {filas.map((f, i) => {
              const editable = f.id in originales;
              const original = aNumero(originales[f.id]);
              const actual = aNumero(valores[f.id]);
              const cambio = editable && actual !== original;
              const diferencia = cambio && actual !== null && original !== null ? redondear(actual - original) : 0;
              // Checklists posteriores a los que todavía les falta esa misma diferencia
              const faltanDiferencia = diferencia === 0 ? 0 : filas.slice(0, i).filter((x) => {
                const base = aNumero(originales[x.id]);
                return base !== null && aNumero(valores[x.id]) !== redondear(base + diferencia);
              }).length;
              return (
                <div
                  key={f.id}
                  className={`corregir-horo-fila ${f.id === inspeccion.id ? 'elegida' : ''} ${cambio ? 'cambiada' : ''}`}
                >
                  <div className="corregir-horo-datos">
                    <strong>{formatearFecha(f.fecha_hora)}</strong>
                    <span>{f.registrado_por_nombre || '-'}</span>
                  </div>
                  <div className="corregir-horo-valor">
                    {editable ? (
                      <input
                        ref={(el) => { inputs.current[f.id] = el; }}
                        type="number"
                        step="any"
                        min="0"
                        max={HOROMETRO_MAXIMO}
                        value={valores[f.id] ?? ''}
                        disabled={enviando}
                        className={problemas[f.id] ? 'no-coincide' : ''}
                        aria-label={`Horómetro del ${formatearFecha(f.fecha_hora)}`}
                        onChange={(e) => cambiar(f.id, e.target.value)}
                        onWheel={(e) => e.currentTarget.blur()}
                        onKeyDown={(e) => e.key === 'Enter' && irAlSiguiente(i)}
                      />
                    ) : (
                      <span className="corregir-horo-vacio">Sin horómetro</span>
                    )}
                    {cambio && <small>Antes: {originales[f.id] || 'vacío'}</small>}
                  </div>
                  {problemas[f.id] && <small className="error corregir-horo-nota">{problemas[f.id].texto}</small>}
                  {faltanDiferencia > 0 && (
                    <button
                      type="button"
                      className="corregir-horo-arrastrar"
                      disabled={enviando}
                      onClick={() => aplicarDiferencia(i)}
                    >
                      Aplicar {diferencia > 0 ? '+' : ''}{diferencia} también a los siguientes ({faltanDiferencia})
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {originales && (
          <>
            <p className={`corregir-horo-resumen ${porRegularizar ? 'pendiente' : 'ok'}`}>
              {porRegularizar
                ? `Por regularizar: ${porRegularizar}. Puede guardar por partes.`
                : '✓ La secuencia está regularizada.'}
            </p>

            <label className="eliminar-insp-label" htmlFor="corregir-horo-motivo">Motivo de la corrección</label>
            <textarea
              id="corregir-horo-motivo"
              rows={2}
              value={motivo}
              disabled={enviando}
              maxLength={300}
              placeholder="Ej.: El operador digitó mal el horómetro"
              onChange={(e) => setMotivo(e.target.value)}
            />
            <small className={motivoOk ? 'ok' : ''}>
              {motivoOk ? '✓ Motivo registrado' : `Mínimo ${MIN_MOTIVO} caracteres (${motivo.trim().length}/${MIN_MOTIVO})`}
            </small>
          </>
        )}

        {error && <p className="eliminar-insp-error">{error}</p>}

        <div className="eliminar-insp-botones">
          <button type="button" className="btn-cancelar" onClick={onCancelar} disabled={enviando}>
            Cancelar
          </button>
          <button type="button" className="btn-guardar-horo" onClick={guardar} disabled={!puedeGuardar}>
            {enviando ? 'Guardando…' : `Guardar${hayCambios ? ` (${cambiadas.length})` : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
