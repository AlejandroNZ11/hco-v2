import { useNavigate } from 'react-router-dom';
import IlustracionOperario from './IlustracionOperario';
import { horaLegible } from '../utils/horarioModulos';
import './errorBoundary.css';

/** Aviso al entrar a un módulo desactivado o fuera de horario. Mismo diseño que ErrorBoundary. */
export default function PantallaMantenimiento({ titulo, config }) {
  const navigate = useNavigate();
  const conHorario = config?.activo && config.inicio && config.fin;

  return (
    <div className="eb-pantalla-error" role="alert">
      <div className="eb-tarjeta eb-ambar">
        <div className="eb-arte">
          <IlustracionOperario />
        </div>
        <div className="eb-contenido">
          <span className="eb-etiqueta">Mantenimiento</span>
          <h2 className="eb-titulo">Estamos en mantenimiento</h2>
          <p className="eb-texto">
            “{titulo}” no está disponible en este momento.
            {conHorario && ` Podrás ingresar de ${horaLegible(config.inicio)} a ${horaLegible(config.fin)}`}
          </p>
          <div className="eb-botones">
            <button type="button" className="eb-btn eb-btn-principal" onClick={() => navigate('/menu')}>
              Ir al menú
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
