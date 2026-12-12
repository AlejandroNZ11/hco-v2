import { useEffect, useRef, useState } from 'react';
import CampoEscaner from '../../components/escaner/CampoEscaner';
import { buscarSkuMaestro, normalizarVencimiento, validarCantidad, nombreConteo } from '../../services/ciclicoService';

const VACIO = { ubicacion: '', codigo: '', descripcion: '', um: '', factor: '', lote: '-', fechaVencimiento: '', cantidad: '' };

/**
 * Solo presentación: ajusta el fondo del modal al área visible real (visualViewport), que se achica
 * cuando sale el teclado en pantalla (Chrome Android no achica 100dvh por el teclado). Así el cuerpo
 * hace scroll dentro de lo visible, y el campo enfocado se vuelve a mostrar si el teclado lo tapó.
 */
function useAjusteTeclado(ref) {
  useEffect(() => {
    const vv = window.visualViewport;
    const el = ref.current;
    if (!vv || !el) return undefined;
    let raf = 0;
    const ajustar = () => {
      el.style.setProperty('--cc-vv-alto', `${vv.height}px`);
      el.style.setProperty('--cc-vv-top', `${vv.offsetTop}px`);
      const activo = document.activeElement;
      if (activo && activo !== document.body && el.contains(activo)) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => activo.closest('.cc-campo')?.scrollIntoView({ block: 'nearest' }));
      }
    };
    ajustar();
    vv.addEventListener('resize', ajustar);
    vv.addEventListener('scroll', ajustar);
    return () => {
      cancelAnimationFrame(raf);
      vv.removeEventListener('resize', ajustar);
      vv.removeEventListener('scroll', ajustar);
    };
  }, [ref]);
}

/**
 * Agrega una línea que no estaba en la ficha (línea N). Poka-yokes:
 *  - El SKU debe existir en el maestro: descripción, UM y factor se completan solos (no se escriben).
 *  - Cantidad > 0, fecha de vencimiento DD/MM/AAAA (o MM/AAAA, o "-"), sin duplicar ubicación + SKU + lote.
 */
export default function ModalAgregarLinea({ conteo, onCerrar, onGuardar }) {
  const [d, setD] = useState(VACIO);
  const [buscando, setBuscando] = useState(false);
  const [skuOk, setSkuOk] = useState(null); // null: sin buscar · true · false
  const [errores, setErrores] = useState({});
  const [guardando, setGuardando] = useState(false);
  const fondoRef = useRef(null);
  useAjusteTeclado(fondoRef);

  const set = (campo, valor) => {
    setD((x) => ({ ...x, [campo]: valor }));
    setErrores((e) => ({ ...e, [campo]: undefined }));
  };

  const buscarSku = async (valor = d.codigo) => {
    const sku = String(valor || '').trim().toUpperCase();
    if (!sku) return;
    setBuscando(true);
    try {
      const m = await buscarSkuMaestro(sku);
      if (m) {
        setD((x) => ({ ...x, codigo: sku, descripcion: m.sku_desc || '', um: m.sku_um || '', factor: m.sku_fac != null ? String(m.sku_fac) : '' }));
        setSkuOk(true);
        setErrores((e) => ({ ...e, codigo: undefined }));
      } else {
        setD((x) => ({ ...x, descripcion: '', um: '', factor: '' }));
        setSkuOk(false);
        setErrores((e) => ({ ...e, codigo: navigator.onLine ? 'Código no encontrado en el maestro' : 'No está en el maestro guardado (sin internet)' }));
      }
    } finally {
      setBuscando(false);
    }
  };

  const validar = () => {
    const e = {};
    if (!d.ubicacion.trim()) e.ubicacion = 'Requerido';
    if (!d.codigo.trim()) e.codigo = 'Requerido';
    else if (!skuOk) e.codigo = 'Busque un código válido del maestro';
    if (skuOk && !d.um) e.codigo = 'El SKU no tiene UM en el maestro';
    if (skuOk && !(Number(d.factor) > 0)) e.codigo = 'El SKU no tiene factor válido en el maestro';
    if (d.fechaVencimiento.trim()) {
      const v = normalizarVencimiento(d.fechaVencimiento);
      if (!v.ok) e.fechaVencimiento = 'Use DD/MM/AAAA o "-"';
    }
    const q = validarCantidad(d.cantidad);
    if (!d.cantidad.trim()) e.cantidad = 'Requerido';
    else if (!q.ok) e.cantidad = q.mensaje;
    else if (Number(q.valor) <= 0) e.cantidad = 'Debe ser mayor a 0';
    setErrores(e);
    return Object.keys(e).length === 0;
  };

  const guardar = async (ev) => {
    ev.preventDefault();
    if (guardando || !validar()) return;
    setGuardando(true);
    try {
      const fv = d.fechaVencimiento.trim() ? normalizarVencimiento(d.fechaVencimiento).valor : '';
      await onGuardar({ ...d, fechaVencimiento: fv, cantidad: validarCantidad(d.cantidad).valor, lote: d.lote.trim() || '-' });
    } finally {
      setGuardando(false);
    }
  };

  const Campo = ({ nombre, label, children, full, escaner }) => (
    <div className={`cc-campo ${errores[nombre] ? 'invalido' : ''} ${full ? 'full' : ''} ${escaner ? 'escaner' : ''}`}>
      <label>{label}</label>
      {children}
      {errores[nombre] && <small className="error">{errores[nombre]}</small>}
    </div>
  );

  return (
    <div ref={fondoRef} className="cc-modal-fondo" onMouseDown={(e) => e.target === e.currentTarget && !guardando && onCerrar()}>
      <form className="cc-modal" onSubmit={guardar}>
        <div className="cc-modal-head">
          <span>Agregar línea · {nombreConteo(conteo)}</span>
          <button type="button" onClick={onCerrar} disabled={guardando} aria-label="Cerrar">×</button>
        </div>
        <div className="cc-modal-body">
          {Campo({
            nombre: 'ubicacion',
            label: 'Ubicación',
            escaner: true,
            children: <CampoEscaner value={d.ubicacion} onChange={(v) => set('ubicacion', v)} placeholder="Escanee o escriba" invalido={!!errores.ubicacion} />,
          })}
          {Campo({
            nombre: 'codigo',
            label: buscando ? 'Código (buscando…)' : 'Código SKU',
            escaner: true,
            children: (
              <CampoEscaner
                value={d.codigo}
                onChange={(v) => {
                  set('codigo', v);
                  setSkuOk(null);
                }}
                onCapture={(c) => buscarSku(c.valor)}
                onBlur={() => buscarSku()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    buscarSku();
                  }
                }}
                placeholder="Escanee o escriba"
                invalido={!!errores.codigo}
              />
            ),
          })}
          {Campo({ nombre: 'descripcion', label: 'Descripción', full: true, children: <input value={d.descripcion} readOnly placeholder="Se completa con el código" /> })}
          {Campo({ nombre: 'um', label: 'UM', children: <input value={d.um} readOnly /> })}
          {Campo({ nombre: 'factor', label: 'Factor', children: <input value={d.factor} readOnly /> })}
          {Campo({ nombre: 'lote', label: 'Lote', children: <input value={d.lote} onChange={(e) => set('lote', e.target.value.toUpperCase())} autoCapitalize="characters" /> })}
          {Campo({
            nombre: 'fechaVencimiento',
            label: 'F. vencimiento',
            children: <input value={d.fechaVencimiento} onChange={(e) => set('fechaVencimiento', e.target.value)} placeholder="DD/MM/AAAA" inputMode="numeric" />,
          })}
          {Campo({
            nombre: 'cantidad',
            label: 'Cantidad contada',
            full: true,
            children: (
              <input
                className="cc-input-qty"
                value={d.cantidad}
                onChange={(e) => set('cantidad', e.target.value)}
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
              />
            ),
          })}
        </div>
        <div className="cc-modal-foot">
          <button type="button" className="cc-btn secundario" onClick={onCerrar} disabled={guardando}>Cancelar</button>
          <button type="submit" className="cc-btn primario" disabled={guardando || buscando}>
            {guardando ? 'Guardando…' : 'Confirmar línea'}
          </button>
        </div>
      </form>
    </div>
  );
}
