import React from 'react';
import './Loading.css';

// texto opcional: <Loading texto="Procesando auditoría..." /> (por defecto "Cargando datos...")
const Loading = ({ texto = 'Cargando datos...' }) => {
  return (
    <div className="loading-overlay">
      <div className="loading-card">
        
        {/* Spinner HCO Corporativo */}
        <div className="hco-spinner-wrapper">
          <div className="hco-spinner-circle"></div>
          <div className="hco-spinner-logo">
            <span className="text-dark">H</span>
            <span className="text-blue">C</span>
            <span className="text-dark">O</span>
          </div>
        </div>

        <p>{texto}</p>
      </div>
    </div>
  );
};

export default Loading;
