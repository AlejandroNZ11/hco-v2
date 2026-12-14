import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  alturaMaxima, codProf, codRack, codigoRackbay, codigoUbicacion, colorCalor, colorCliente, colorOcupacion, distribucion,
  columnasDeRack, esProfundidadDePuente, esRackPeligrosos, filaDe, infoProfundidad, inicioColumna, ladoDe, leerRack, maxProfundidades, puentesSoloVigas,
  ocupacionProfundidad, rangoProfundidades, zonaDe,
} from './almacenModelo';

// =========================================================================
// PLANTA (vista desde arriba): un rectángulo por profundidad de cada rack.
// =========================================================================
const PX = 20; // píxeles por metro en el ancho (racks y pasillos)
const FILA = 16; // alto de cada profundidad en px
const MARGEN = { izq: 44, arr: 30 };

// Arrastrar con la mano para moverse (sin usar las barras de scroll).
// Si el mouse se movió, el clic que viene después no selecciona nada.
const useArrastre = () => {
  const ref = useRef(null);
  const estado = useRef(null);
  const movio = useRef(false);
  const [arrastrando, setArrastrando] = useState(false);
  useEffect(() => {
    const mover = (e) => {
      const s = estado.current;
      if (!s || !ref.current) return;
      const dx = e.clientX - s.x;
      const dy = e.clientY - s.y;
      if (!movio.current && Math.abs(dx) + Math.abs(dy) > 4) {
        movio.current = true;
        setArrastrando(true);
      }
      if (movio.current) {
        ref.current.scrollLeft = s.left - dx;
        ref.current.scrollTop = s.top - dy;
      }
    };
    const soltar = () => {
      estado.current = null;
      setArrastrando(false);
    };
    window.addEventListener('mousemove', mover);
    window.addEventListener('mouseup', soltar);
    return () => {
      window.removeEventListener('mousemove', mover);
      window.removeEventListener('mouseup', soltar);
    };
  }, []);
  return {
    ref,
    className: `alm-scroll alm-arrastre ${arrastrando ? 'arrastrando' : ''}`,
    onMouseDown: (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); // que no seleccione texto
      movio.current = false;
      estado.current = { x: e.clientX, y: e.clientY, left: ref.current.scrollLeft, top: ref.current.scrollTop };
    },
    onClickCapture: (e) => {
      if (movio.current) {
        e.stopPropagation();
        movio.current = false;
      }
    },
  };
};

// Zoom de la planta: Ctrl + rueda del mouse, pellizco (touchpad o dos dedos en el celular) y botones
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 4;
const limitarZoom = (z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
const useZoom = (refScroll, clave) => {
  // Sin zoom guardado: en celular arranca más lejos para ver más del almacén
  const [zoom, setZoom] = useState(() => limitarZoom(+localStorage.getItem(clave) || (window.innerWidth < 680 ? 0.5 : 1)));
  const zoomRef = useRef(zoom);
  const scrollPendiente = useRef(null);

  // Cambia el zoom dejando quieto el punto (mx, my) del contenedor (el mouse, o el centro)
  const zoomEn = (nuevo, mx, my) => {
    const el = refScroll.current;
    const z = zoomRef.current;
    const nz = limitarZoom(nuevo);
    if (!el || nz === z) return;
    if (mx == null) [mx, my] = [el.clientWidth / 2, el.clientHeight / 2];
    const k = nz / z;
    scrollPendiente.current = { left: (el.scrollLeft + mx) * k - mx, top: (el.scrollTop + my) * k - my };
    zoomRef.current = nz;
    setZoom(nz);
  };

  // El scroll se ajusta justo después de redibujar con el tamaño nuevo
  useLayoutEffect(() => {
    const el = refScroll.current;
    const s = scrollPendiente.current;
    if (el && s) {
      el.scrollTo({ left: s.left, top: s.top });
      scrollPendiente.current = null;
    }
    try {
      localStorage.setItem(clave, String(zoom));
    } catch { /* ignorar */ }
  }, [zoom, refScroll, clave]);

  // La rueda de React es pasiva y no deja cancelar el zoom del navegador: se escucha a mano
  useEffect(() => {
    const el = refScroll.current;
    if (!el) return undefined;
    const alRodar = (e) => {
      if (!e.ctrlKey && !e.metaKey) return; // sin Ctrl la rueda desplaza como siempre
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomEn(zoomRef.current * Math.exp(-e.deltaY * 0.0018), e.clientX - r.left, e.clientY - r.top);
    };
    // Pellizco con dos dedos (celular / tablet): se amplía el mapa, no toda la página
    let pellizco = null;
    let cuadro = 0;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const alTocar = (e) => {
      if (e.touches.length !== 2) return;
      pellizco = { d0: dist(e.touches), z0: zoomRef.current };
    };
    const alMover = (e) => {
      if (!pellizco || e.touches.length !== 2) return;
      e.preventDefault();
      const [a, b] = e.touches;
      const d = dist(e.touches);
      const r = el.getBoundingClientRect();
      const mx = (a.clientX + b.clientX) / 2 - r.left;
      const my = (a.clientY + b.clientY) / 2 - r.top;
      cancelAnimationFrame(cuadro); // un redibujo por cuadro, no por cada evento
      cuadro = requestAnimationFrame(() => zoomEn((pellizco?.z0 ?? zoomRef.current) * (d / (pellizco?.d0 || d)), mx, my));
    };
    const alSoltar = (e) => {
      if (e.touches.length < 2) pellizco = null;
    };
    el.addEventListener('wheel', alRodar, { passive: false });
    el.addEventListener('touchstart', alTocar, { passive: true });
    el.addEventListener('touchmove', alMover, { passive: false });
    el.addEventListener('touchend', alSoltar);
    el.addEventListener('touchcancel', alSoltar);
    return () => {
      cancelAnimationFrame(cuadro);
      el.removeEventListener('wheel', alRodar);
      el.removeEventListener('touchstart', alTocar);
      el.removeEventListener('touchmove', alMover);
      el.removeEventListener('touchend', alSoltar);
      el.removeEventListener('touchcancel', alSoltar);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ajustar: todo el ancho del almacén entra en la pantalla
  const ajustar = (anchoBase) => {
    const el = refScroll.current;
    if (!el) return;
    zoomEn((el.clientWidth - 16) / anchoBase, 0, 0);
    requestAnimationFrame(() => el.scrollTo({ left: 0 }));
  };

  return { zoom, zoomEn, ajustar };
};

const colorNiveles = (n, min, max) => {
  // más niveles = azul más oscuro
  const t = max === min ? 0.5 : (n - min) / (max - min);
  const l = 82 - t * 40;
  return `hsl(215 70% ${l}%)`;
};

// memo: no se vuelve a dibujar (miles de celdas) cuando la página cambia por otra cosa, como el tooltip
export const Planta = memo(function Planta({ cfg, ocupacion, seleccionProf, onSeleccionarProf, onHover, personas, enfoque, calor = null }) {
  const dist = useMemo(() => distribucion(cfg), [cfg]);
  const arrastre = useArrastre();
  const { zoom, zoomEn, ajustar } = useZoom(arrastre.ref, 'almacen3d.zoomPlanta');
  // "Como el plano": 001 abajo y el almacén girado 180° (igual que el plano en papel)
  const [comoPlano, setComoPlano] = useState(() => localStorage.getItem('almacen3d.comoPlano') !== '0');
  const cambiarOrientacion = () => {
    const v = !comoPlano;
    setComoPlano(v);
    try {
      localStorage.setItem('almacen3d.comoPlano', v ? '1' : '0');
    } catch { /* ignorar */ }
  };
  const hayOcupacion = Object.keys(ocupacion).length > 0;
  const A = cfg.medidas.anchoPosicion;
  const F = cfg.medidas.fondoRack;
  const escZ = FILA / A; // px por metro a lo largo de la profundidad
  const maxP = maxProfundidades(cfg);
  const nivelesUsados = [cfg.nivelesBase, ...Object.values(cfg.racksDetalle).map((d) => d.niveles), ...Object.values(cfg.posiciones).map((d) => d.niveles)].filter(Boolean);
  const maxN = Math.max(...nivelesUsados);
  const minN = Math.min(...nivelesUsados);
  const zMin = Math.min(dist.stage ? dist.stage.z0 - 1.6 : -1, dist.peligrosos ? dist.peligrosos.z0 - 1 : 0) - 1.5;
  const zMax = dist.zMax - 0.5;
  const xMin = dist.xMin - 0.5;
  const xMax = dist.xMax + 0.5;
  // metros → px (con o sin giro)
  const X = (x) => MARGEN.izq + (comoPlano ? xMax - x : x - xMin) * PX;
  const Y = (z) => MARGEN.arr + (comoPlano ? zMax - z : z - zMin) * escZ;
  // rectángulo de [x0,x1] × [z0,z1] en px
  const R = (x0, x1, z0, z1) => {
    const [a, b] = [X(x0), X(x1)];
    const [c, d] = [Y(z0), Y(z1)];
    return { x: Math.min(a, b), y: Math.min(c, d), width: Math.abs(b - a), height: Math.abs(d - c) };
  };
  const ancho = MARGEN.izq + (xMax - xMin) * PX + 10;

  // ---- Contadores (actividad Cíclico): punto en el pasillo frente a la ubicación que cuentan ----
  const marcasPersonas = useMemo(() => {
    if (!personas?.length) return [];
    const porUbic = {};
    return personas
      .map((pe) => {
        const [a, b] = String(pe.ubic || '').split('-');
        const r = leerRack(a);
        const p = +b;
        const rk = dist.racks.find((x) => x.rack === r);
        if (!rk || !p) return null;
        const span = infoProfundidad(cfg, r, p).span;
        const lado = ladoDe(cfg, dist, r);
        const k = (porUbic[`${r}-${p}`] = (porUbic[`${r}-${p}`] ?? -1) + 1); // varias personas en el mismo sitio
        return {
          ...pe,
          clave: `${codRack(r)}-${codProf(p)}`,
          celda: { x0: rk.x0, z0: span.inicio * A, z1: (span.inicio + span.ancho) * A },
          x: lado < 0 ? rk.x0 - 0.65 : rk.x0 + F + 0.65,
          z: (span.inicio + span.ancho / 2) * A,
          k,
        };
      })
      .filter(Boolean);
  }, [personas, cfg, dist, A, F]);

  // Clic en un contador de la lista: se desplaza el plano hasta su punto
  useEffect(() => {
    if (!enfoque?.ubic) return;
    const [a, b] = String(enfoque.ubic).split('-');
    const el = arrastre.ref.current?.querySelector(`[data-persona="${codRack(leerRack(a))}-${codProf(+b)}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enfoque]);
  const alto = MARGEN.arr + (zMax - zMin) * escZ + 10;

  const celdas = [];
  dist.racks.forEach(({ rack: r, x0 }) => {
    const pel = esRackPeligrosos(r);
    const zona = zonaDe(cfg, r);
    const [pD, pH] = rangoProfundidades(cfg, r);
    for (let p = pD; p <= pH; p++) {
      const info = infoProfundidad(cfg, r, p);
      const zb = info.span.inicio * A;
      const rc = R(x0, x0 + F, zb, zb + info.span.ancho * A);
      const clave = `${codRack(r)}-${codProf(p)}`;
      let fill;
      let titulo = `${clave} · ${info.niveles} nivel${info.niveles === 1 ? '' : 'es'}`;
      const nAnom = calor ? calor.prof[clave] || 0 : 0;
      if (info.inactiva) fill = '#f1f5f9';
      else if (calor) {
        // mapa de calor de anomalías: suma de todas las ubicaciones (niveles) de la profundidad
        fill = nAnom ? (calor.coloresProf?.[clave] || colorCalor(nAnom, calor.maxProf)) : '#eef2f7';
        titulo += calor.modo === 'abc' ? ` · ${nAnom} ubicaci${nAnom === 1 ? 'ón' : 'ones'} clasificada${nAnom === 1 ? '' : 's'}` : calor.modo === 'stock' ? ` · ${nAnom} ubicaci${nAnom === 1 ? 'ón' : 'ones'} con stock` : ` · ${nAnom} anomalía${nAnom === 1 ? '' : 's'}`;
      } else if (hayOcupacion) {
        const o = ocupacionProfundidad(cfg, ocupacion, r, p);
        fill = colorOcupacion(o.total ? o.ocupadas / o.total : null);
        titulo += ` · ocupadas ${o.ocupadas}/${o.total}`;
      } else fill = zona === 'peligrosos' ? '#fecaca' : zona === 'medicos' ? '#bae6fd' : colorNiveles(info.niveles, minN, maxN);
      if (info.pallets > 1) titulo += ` · ${info.pallets} pallets c/u`;
      if (info.sinArriba) titulo += ' · puente: solo paso (sin ubicaciones arriba)';
      else if (info.puente) titulo += ` · puente (desde nivel ${info.desde})${info.span.n > 1 ? ` · ubicación ancha ${info.span.k + 1} de ${info.span.n}` : ''}`;
      if (info.enrejado) titulo += info.enrejadoHasta ? ` · enrejado hasta el nivel ${info.enrejadoHasta}` : ' · enrejado';
      if (info.inactiva) titulo += ' · inactiva';
      const sel = seleccionProf === clave;
      celdas.push(
        <g key={clave} onClick={() => onSeleccionarProf(r, p)} onMouseMove={(e) => onHover?.(titulo, e.clientX, e.clientY)} onMouseLeave={() => onHover?.(null)} className="alm-celda">
          <rect x={rc.x} y={rc.y + 1} width={rc.width} height={rc.height - 2} rx={2} fill={fill}
            stroke={sel ? '#db2777' : info.inactiva ? '#cbd5e1' : '#64748b'}
            strokeWidth={sel ? 2.5 : 0.6} strokeDasharray={info.inactiva ? '3 2' : undefined} />
          {info.puente && !info.inactiva && <rect x={rc.x} y={rc.y + 1} width={rc.width} height={rc.height - 2} fill="url(#alm-rayas)" pointerEvents="none" />}
          {info.enrejado && !info.inactiva && <rect x={rc.x} y={rc.y + 1} width={rc.width} height={rc.height - 2} fill="url(#alm-reja)" pointerEvents="none" />}
          {info.pallets > 1 && !info.inactiva && Array.from({ length: info.pallets - 1 }, (_, k) => {
            const yy = rc.y + ((k + 1) * rc.height) / info.pallets;
            return <line key={k} x1={rc.x + 1} x2={rc.x + 4} y1={yy} y2={yy} stroke="#0f172a" strokeWidth="1" pointerEvents="none" />;
          })}
          {info.cambiada && !info.inactiva && <circle cx={rc.x + rc.width - 4} cy={rc.y + 5} r={2.2} fill="#db2777" pointerEvents="none" />}
          {calor && nAnom > 0 && !info.inactiva && (
            <text x={rc.x + rc.width / 2} y={rc.y + rc.height / 2 + 3.5} textAnchor="middle" className="alm-txt-n"
              style={{ fill: calor.modo === 'stock' || calor.modo === 'abc' || nAnom / Math.max(calor.maxProf, 1) > 0.45 ? '#fff' : '#422006' }}>{nAnom}</text>
          )}
          {!calor && !hayOcupacion && !info.inactiva && (
            <text x={rc.x + rc.width / 2} y={rc.y + rc.height / 2 + 3.5} textAnchor="middle" className="alm-txt-n">{info.sinArriba ? '—' : pel ? codProf(p) : info.niveles}</text>
          )}
        </g>,
      );
    }
    // puentes sin ubicaciones (solo vigas): el paso queda vacío, con las vigas marcadas
    puentesSoloVigas(cfg, r).forEach((v, i) => {
      const rc = R(x0, x0 + F, v.inicio * A, (v.inicio + v.ancho) * A);
      celdas.push(
        <g key={`vig-${codRack(r)}-${i}`} onMouseMove={(e) => onHover?.(`Puente solo vigas en rack ${codRack(r)} · posiciones ${codProf(v.puente.desde)}–${codProf(v.puente.hasta)} · sin ubicaciones`, e.clientX, e.clientY)} onMouseLeave={() => onHover?.(null)}>
          <rect x={rc.x} y={rc.y + 0.5} width={rc.width} height={Math.max(rc.height - 1, 1)} fill="#fff7ed" stroke="#f97316" strokeDasharray="3 2" />
          <line x1={rc.x + 1} x2={rc.x + rc.width - 1} y1={rc.y + 2} y2={rc.y + 2} stroke="#f97316" strokeWidth="1.5" />
          <line x1={rc.x + 1} x2={rc.x + rc.width - 1} y1={rc.y + rc.height - 2} y2={rc.y + rc.height - 2} stroke="#f97316" strokeWidth="1.5" />
        </g>,
      );
    });
    // columnas del edificio que cortan el rack
    columnasDeRack(cfg, r).forEach((k, i) => {
      if (pD > pH || k.desde > filaDe(cfg, r, pH)) return;
      const z0 = inicioColumna(cfg, r, k) * A;
      const rc = R(x0, x0 + F, z0, z0 + k.ocupa * A);
      const muro = k.tipo === 'muro';
      celdas.push(
        <g key={`col-${codRack(r)}-${i}`} onMouseMove={(e) => onHover?.(`${muro ? 'Muro' : 'Columna'} en rack ${codRack(r)} · ocupa ${k.ocupa} profundidad${k.ocupa > 1 ? 'es' : ''}`, e.clientX, e.clientY)} onMouseLeave={() => onHover?.(null)}>
          {muro
            ? <rect x={rc.x} y={rc.y + 1} width={rc.width} height={Math.max(rc.height - 2, 2)} fill="#94a3b8" stroke="#475569" />
            : <rect x={rc.x + rc.width * 0.15} y={rc.y + 1} width={rc.width * 0.7} height={Math.max(rc.height - 2, 2)} fill="#111827" rx={1} />}
        </g>,
      );
    });
  });

  const s = dist.stage;
  const pel = dist.peligrosos;
  const PUERTA = 2.4;
  const topeRack = (r) => {
    // etiqueta del rack en el extremo de arriba de la pantalla
    const [pD, pH] = rangoProfundidades(cfg, r);
    const z0 = (filaDe(cfg, r, pD) - 1) * A;
    const z1 = filaDe(cfg, r, pH) * A;
    return Math.min(Y(z0), Y(z1)) - 6;
  };

  return (
    <div className="alm-planta">
      <div className="alm-planta-barra">
        <label className="alm-check-linea">
          <input type="checkbox" checked={comoPlano} onChange={cambiarOrientacion} /> Ver como el plano (001 abajo)
        </label>
        <span className="alm-zoom-ayuda">Zoom: Ctrl + rueda del mouse</span>
      </div>
      <div className="alm-planta-mapa">
      {/* Controles de zoom flotando sobre el mapa (como en una app de mapas) */}
      <div className="alm-zoom">
        <button type="button" onClick={() => zoomEn(zoom * 1.25)} disabled={zoom >= ZOOM_MAX} aria-label="Acercar" title="Acercar">+</button>
        <button type="button" className="alm-zoom-valor" onClick={() => zoomEn(1)} title="Volver al 100%">{Math.round(zoom * 100)}%</button>
        <button type="button" onClick={() => zoomEn(zoom / 1.25)} disabled={zoom <= ZOOM_MIN} aria-label="Alejar" title="Alejar">−</button>
        <button type="button" className="alm-zoom-ajustar" onClick={() => ajustar(ancho)} aria-label="Ver todo el ancho" title="Ver todo el ancho">⤢</button>
      </div>
      <div {...arrastre}>
        <svg width={ancho * zoom} height={alto * zoom} viewBox={`0 0 ${ancho} ${alto}`} className="alm-svg">
          <defs>
            <pattern id="alm-rayas" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="6" stroke="#0f172a" strokeWidth="1.6" opacity="0.45" />
            </pattern>
            <pattern id="alm-reja" width="4" height="4" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="0.9" fill="#0f172a" opacity="0.55" />
            </pattern>
          </defs>

          {/* Stage y rampas */}
          {s && (
            <g>
              <rect {...R(s.x0, s.x1, s.z0, s.z1)} fill="#d1fae5" stroke="#059669" />
              <text x={X((s.x0 + s.x1) / 2)} y={Y((s.z0 + s.z1) / 2) + 6} textAnchor="middle" className="alm-txt-zona" fill="#047857">STAGE</text>
              {s.rampas.map((r) => {
                const puerta = R(r.xc - r.ancho / 2, r.xc + r.ancho / 2, s.z0 - 1.2, s.z0);
                return (
                  <g key={r.numero}>
                    <rect {...R(r.xc - r.ancho / 2, r.xc + r.ancho / 2, s.z0, s.z0 + Math.min(8, s.z1 - s.z0 - 1))} fill="#a7f3d0" />
                    <rect {...puerta} rx={2} fill="#334155" />
                    <text x={puerta.x + puerta.width / 2} y={puerta.y + puerta.height / 2 + 3.5} textAnchor="middle" className="alm-txt-rampa">R{r.numero}</text>
                  </g>
                );
              })}
            </g>
          )}

          {/* Pasillo al frente de los racks (entre el stage y el 001) */}
          {dist.frente && (() => {
            const rc = R(dist.frente.x0, dist.frente.x1, dist.frente.z0, dist.frente.z1);
            return (
              <g>
                <rect {...rc} fill="#cbd5e1" />
                <line x1={rc.x} x2={rc.x + rc.width} y1={rc.y + 0.5} y2={rc.y + 0.5} stroke="#facc15" strokeWidth="1.5" />
                <line x1={rc.x} x2={rc.x + rc.width} y1={rc.y + rc.height - 0.5} y2={rc.y + rc.height - 0.5} stroke="#facc15" strokeWidth="1.5" />
                {rc.height >= 10 && <text x={rc.x + rc.width / 2} y={rc.y + rc.height / 2 + 3.5} textAnchor="middle" className="alm-txt-eje alm-txt-mini">Pasillo {cfg.pasilloFrente} m</text>}
              </g>
            );
          })()}

          {/* Pasillos de atrás y túneles */}
          {dist.pasillosAtras.map((f, i) => (
            <rect key={`at${i}`} {...R(f.x0, f.x1, f.z0, f.z1)} fill="#cbd5e1" />
          ))}
          {dist.tuneles.map((t, i) => {
            const rc = R(t.x0, t.x1, t.z0, t.z1);
            return (
              <g key={`tu${i}`}>
                <rect {...rc} fill="#cbd5e1" stroke="#facc15" strokeWidth="1" />
                <text x={rc.x + 4} y={rc.y - 2} className="alm-txt-eje alm-txt-mini">{t.texto}</text>
              </g>
            );
          })}

          {/* Médicos: recinto, pasillos, cuarto y puertas */}
          {dist.medicos && (() => {
            const md = dist.medicos;
            const c = md.cuarto;
            const puerta = (xc, z, t, abajo, ancho = 2.4, color = '#facc15', borde = '#854d0e') => {
              const rc = R(xc - ancho / 2, xc + ancho / 2, z - 0.25, z + 0.25);
              return (
                <g key={t}>
                  <rect {...rc} fill={color} stroke={borde} />
                  <text x={rc.x + rc.width / 2} y={abajo ? rc.y + rc.height + 9 : rc.y - 3} textAnchor="middle" className="alm-txt-mini alm-txt-eje">{t}</text>
                </g>
              );
            };
            return (
              <g>
                <rect {...R(md.x0, md.x1, md.z0, md.z1)} fill="#f0f9ff" stroke="#0284c7" strokeWidth="2" />
                {md.pasillos.map((p, i) => <rect key={i} {...R(p.x0, p.x1, p.z0, p.z1)} fill="#e0f2fe" />)}
                {c && <rect {...R(c.x0, c.x1, c.z0, c.z1)} fill="none" stroke="#0284c7" strokeWidth="2" />}
                {puerta(md.xPuerta, md.z0, 'Ingreso a médicos', !comoPlano, md.anchoPuerta, '#1e88e5', '#0c4a6e')}
                {md.xPuertaPersonas != null && puerta(md.xPuertaPersonas, md.z0, 'Personas', comoPlano, md.anchoPuertaPersonas, '#9ca3af', '#374151')}
                {c && puerta(c.xPuerta, md.z0, 'Puerta 1', !comoPlano)}
                {c && puerta(c.xPuerta, c.z1, 'Puerta', comoPlano)}
                <text x={X((md.x0 + md.x1) / 2)} y={Math.min(Y(md.z0), Y(md.z1)) - 22} textAnchor="middle" className="alm-txt-zona" fill="#0369a1">MÉDICOS</text>
              </g>
            );
          })()}

          {/* Peligrosos: recinto, pasillos y puertas */}
          {pel && (
            <g>
              {/* entre el almacén y peligrosos: aire libre, sin techo */}
              <text x={X((pel.ingreso.x0 + pel.ingreso.x1) / 2)} y={Y((pel.z0 + pel.z1) / 2)} textAnchor="middle" className="alm-txt-eje alm-txt-aire">Aire libre</text>
              {pel.pasilloIngreso && (() => {
                const pi = pel.pasilloIngreso;
                const rc = R(pi.x0, pi.x1, pi.z0, pi.z1);
                return (
                  <g>
                    <rect {...rc} fill="#cbd5e1" />
                    <line x1={rc.x} x2={rc.x + rc.width} y1={rc.y + 1} y2={rc.y + 1} stroke="#facc15" strokeWidth="2" />
                    <line x1={rc.x} x2={rc.x + rc.width} y1={rc.y + rc.height - 1} y2={rc.y + rc.height - 1} stroke="#facc15" strokeWidth="2" />
                    <text x={rc.x + rc.width / 2} y={rc.y + rc.height / 2 + 3.5} textAnchor="middle" className="alm-txt-eje alm-txt-mini">{X(pel.lineaIngreso) > X(pel.pared) ? 'Pasillo →' : '← Pasillo'}</text>
                  </g>
                );
              })()}
              <rect {...R(pel.rojo.x0, pel.rojo.x1, pel.z0, pel.z1)} fill="#fef2f2" stroke="#dc2626" strokeWidth="2" />
              {pel.pasillos.map((p, i) => (
                <rect key={i} {...R(p.x0, p.x1, pel.z0 + 0.2, pel.z1 - 0.2)} fill="#fee2e2" />
              ))}
              {(() => {
                const zc = pel.zPuerta;
                return [[pel.pared, 'Salida'], [pel.lineaIngreso, 'Ingreso']].map(([xp, t]) => {
                  const rc = R(xp - 0.25, xp + 0.25, zc - PUERTA / 2, zc + PUERTA / 2);
                  return (
                    <g key={t}>
                      <rect {...rc} fill="#facc15" stroke="#854d0e" />
                      <text x={rc.x + rc.width / 2} y={rc.y - 3} textAnchor="middle" className="alm-txt-mini alm-txt-eje">{t}</text>
                    </g>
                  );
                });
              })()}
              <text x={X((pel.rojo.x0 + pel.rojo.x1) / 2)} y={Math.min(Y(pel.z0), Y(pel.z1)) - 8} textAnchor="middle" className="alm-txt-zona" fill="#b91c1c">PELIGROSOS</text>
            </g>
          )}

          {dist.pasillos.map((p, i) => (
            <rect key={i} {...R(p.x0, p.x1, -0.3, p.z1 ?? dist.largo + 0.3)} fill="#e2e8f0" />
          ))}

          {/* Líneas peatonales: cebra blanca sobre fondo azul en el borde de los pasillos del contorno */}
          {(dist.peatonales || []).map((f, i) => {
            const rc = R(f.x0, f.x1, f.z0, f.z1);
            const PASO = 0.5;
            const largo = f.eje === 'x' ? f.x1 - f.x0 : f.z1 - f.z0;
            const n = Math.floor(largo / PASO);
            const ini = (largo - n * PASO) / 2 + PASO / 2;
            const rayas = Array.from({ length: n }, (_, k) => {
              const t = ini + k * PASO;
              if (f.eje === 'x') {
                const x = X(f.x0 + t);
                return <line key={k} x1={x} x2={x} y1={rc.y + 1} y2={rc.y + rc.height - 1} />;
              }
              const y = Y(f.z0 + t);
              return <line key={k} x1={rc.x + 1} x2={rc.x + rc.width - 1} y1={y} y2={y} />;
            });
            return (
              <g key={`pt${i}`}>
                <rect {...rc} fill="#1e5f7e" />
                <g stroke="#ffffff" strokeWidth={Math.max(0.6, 0.25 * (f.eje === 'x' ? PX : escZ))}>{rayas}</g>
              </g>
            );
          })}
          {/* Lean Corner: módulos de trabajo, tableros, logo, grilla, pasillo peatonal y puerta */}
          {dist.lean && (() => {
            const ln = dist.lean;
            const rc = R(ln.x0, ln.x1, ln.z0, ln.z1);
            const hover = (t) => ({ onMouseMove: (e) => onHover?.(t, e.clientX, e.clientY), onMouseLeave: () => onHover?.(null) });
            // franja de cebra entre dos puntos (en px, porque la escala X y Z no es la misma)
            const cebra = (c, k) => {
              const [ax, ay, bx, by] = [X(c.a.x), Y(c.a.z), X(c.b.x), Y(c.b.z)];
              const lpx = Math.hypot(bx - ax, by - ay) || 1;
              const [ux, uy] = [(bx - ax) / lpx, (by - ay) / lpx];
              const medio = (c.ancho / 2) * (Math.abs(uy) * PX + Math.abs(ux) * escZ);
              const [nx, ny] = [-uy * medio, ux * medio];
              const largoM = Math.hypot(c.b.x - c.a.x, c.b.z - c.a.z);
              const n = Math.max(1, Math.floor(largoM / 0.5));
              const rayas = Array.from({ length: n }, (_, i) => {
                const t = ((i + 0.5) / n) * lpx;
                const [px, py] = [ax + ux * t, ay + uy * t];
                return <line key={i} x1={px - nx * 0.85} y1={py - ny * 0.85} x2={px + nx * 0.85} y2={py + ny * 0.85} />;
              });
              const puntos = [[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]].map((q) => q.join(',')).join(' ');
              return (
                <g key={k}>
                  <polygon points={puntos} fill="#1e5f7e" />
                  <g stroke="#ffffff" strokeWidth={Math.max(0.6, 0.12 * lpx / Math.max(largoM, 0.1))}>{rayas}</g>
                </g>
              );
            };
            const lg = ln.logo;
            const hx = [[0, -1], [1, -0.8], [1, 0.8], [0, 1], [-1, 0.8], [-1, -0.8]]
              .map(([a, b]) => `${X(lg.x + (a * lg.ancho) / 2)},${Y(lg.z + (b * lg.largo) / 2)}`).join(' ');
            const lgW = Math.abs(X(lg.x + lg.ancho / 2) - X(lg.x - lg.ancho / 2));
            const lgH = Math.abs(Y(lg.z + lg.largo / 2) - Y(lg.z - lg.largo / 2));
            const g = ln.grilla;
            const pu = R(ln.puerta.x0, ln.puerta.x1, ln.puerta.z0, ln.puerta.z1);
            return (
              <g>
                <rect {...rc} fill="#e5e7eb" stroke="#0f172a" strokeWidth="1.5" />
                <rect {...R(ln.franja.x0, ln.franja.x1, ln.franja.z0, ln.franja.z1)} fill="#dbe4ee" />
                {ln.cebras.map(cebra)}
                {/* logo pintado en el piso */}
                <g {...hover('Lean Corner · logo en el piso')}>
                  <polygon points={hx} fill={lg.fondo || '#ffffff'} stroke="#111827" strokeWidth="1.2" />
                  {lg.texto && (() => {
                    const ang = (comoPlano ? -90 : 90) + (lg.giro ?? 0);
                    const vertical = Math.abs(Math.sin((ang * Math.PI) / 180)) > 0.5;
                    const [aLo, aTr] = vertical ? [lgH, lgW] : [lgW, lgH];
                    return (
                      <text x={X(lg.x)} y={Y(lg.z)} textAnchor="middle" dominantBaseline="central" fill={lg.color || '#ef0000'} fontWeight="900"
                        fontSize={Math.min(aLo * 0.5 / Math.max(lg.texto.length, 1) * 1.6, aTr * 0.62)}
                        transform={`rotate(${ang} ${X(lg.x)} ${Y(lg.z)})`} fontFamily="Arial Black, Arial, sans-serif">{lg.texto}</text>
                    );
                  })()}
                </g>
                {/* tótem e impresora, con franja amarilla en el piso */}
                {ln.totem && (() => {
                  const tt = ln.totem;
                  const pieza = (c, w, d, props, titulo) => {
                    // w = a lo largo del muro (Z), d = desde el muro (X)
                    const r = R(c.x - d / 2, c.x + d / 2, c.z - w / 2, c.z + w / 2);
                    return <rect {...r} {...props} {...hover(titulo)} />;
                  };
                  return (
                    <g>
                      <rect {...R(tt.zona.x0, tt.zona.x1, tt.zona.z0, tt.zona.z1)} fill="none" stroke="#facc15" strokeWidth="1.4" />
                      {tt.totem && pieza(tt.totem, 0.7, 0.3, { fill: tt.color, stroke: '#7f1d1d', strokeWidth: 0.8 }, `Lean Corner · tótem ${tt.texto || 'HCO'}`)}
                      {tt.impresora && pieza(tt.impresora, 0.56, 0.6, { fill: '#f1f5f9', stroke: '#334155', strokeWidth: 0.8 }, 'Lean Corner · impresora')}
                    </g>
                  );
                })()}
                {ln.tableros.map((t, i) => (
                  <rect key={`tb${i}`} {...R(t.x0, t.x1, t.z0, t.z1)} fill="#1e5f7e" stroke="#0f172a" strokeWidth="0.6" {...hover(`Lean Corner · tablero ${i + 1}`)} />
                ))}
                {/* grilla amarilla en el piso */}
                <g stroke="#facc15" strokeWidth="1.4" fill="none">
                  <rect {...R(g.x0, g.x1, g.z0, g.z1)} />
                  {Array.from({ length: g.cols - 1 }, (_, i) => {
                    const x = X(g.x0 + ((g.x1 - g.x0) * (i + 1)) / g.cols);
                    return <line key={`gc${i}`} x1={x} x2={x} y1={Y(g.z0)} y2={Y(g.z1)} />;
                  })}
                  {Array.from({ length: g.filas - 1 }, (_, i) => {
                    const y = Y(g.z0 + ((g.z1 - g.z0) * (i + 1)) / g.filas);
                    return <line key={`gf${i}`} x1={X(g.x0)} x2={X(g.x1)} y1={y} y2={y} />;
                  })}
                </g>
                {/* módulos de los trabajadores: escritorio + silla */}
                {ln.modulos.map((m) => {
                  const d = R(m.x0, m.x1, m.z0, m.z1);
                  const sx = X(m.silla.x);
                  const sy = Y(m.silla.z);
                  const lado = 0.6 * Math.min(PX, escZ);
                  // la silla mira al escritorio; el respaldo va del otro lado (en px)
                  const [dx, dy] = [Math.sign(X(m.silla.x + m.silla.dx) - sx), Math.sign(Y(m.silla.z + m.silla.dz) - sy)];
                  const [rw, rh] = dx ? [lado * 0.28, lado] : [lado, lado * 0.28];
                  const [rx, ry] = [sx - dx * lado * 0.5, sy - dy * lado * 0.5];
                  return (
                    <g key={`md${m.numero}`} {...hover(`Lean Corner · módulo ${m.numero}`)} className="alm-celda">
                      <rect {...d} fill="#5ec8f2" stroke="#0f3b57" strokeWidth="1" />
                      <rect x={sx - lado / 2} y={sy - lado / 2} width={lado} height={lado} rx={lado * 0.25} fill="#4b5563" />
                      <rect x={rx - rw / 2} y={ry - rh / 2} width={rw} height={rh} rx={lado * 0.12} fill="#111827" />
                    </g>
                  );
                })}
                <rect {...pu} fill="#0f3b57" />
                <text x={pu.x + pu.width / 2} y={pu.y + pu.height / 2} dy={comoPlano ? -6 : 10} textAnchor="middle" className="alm-txt-mini alm-txt-eje" style={{ fill: '#0f3b57', fontWeight: 700 }}>PUERTA</text>
                <text x={X((g.x0 + g.x1) / 2)} y={Y(g.z0 - 1.5)} dy={comoPlano ? 6 : -2} textAnchor="middle" className="alm-txt-zona" style={{ fill: '#0f3b57', fontSize: 11 }}>LEAN CORNER</text>
              </g>
            );
          })()}

          {/* Profundidades del almacén principal */}
          {Array.from({ length: maxP }, (_, i) => i + 1).map((p) => (
            <text key={p} x={MARGEN.izq - 6} y={Y((p - 0.5) * A) + 4} textAnchor="end"
              className={`alm-txt-eje ${esProfundidadDePuente(cfg, p) ? 'alm-txt-puente' : ''}`}>{codProf(p)}</text>
          ))}
          {dist.racks.map(({ rack, x0 }) => (
            <text key={rack} x={X(x0 + F / 2)} y={topeRack(rack)} textAnchor="middle"
              className="alm-txt-rack" fill={{ peligrosos: '#b91c1c', medicos: '#0369a1' }[zonaDe(cfg, rack)]}>{codRack(rack)}</text>
          ))}
          {celdas}
          {/* Apiladores */}
          {dist.apiladores.map((a) => {
            const rc = R(a.x - 0.55, a.x + 0.55, a.z - 1.1, a.z + 1.1);
            return (
              <g key={a.numero} onMouseMove={(e) => onHover?.(`Apilador ${a.numero} · pasillo ${a.pasillo}`, e.clientX, e.clientY)} onMouseLeave={() => onHover?.(null)}>
                <rect {...rc} rx={3} fill="#f59e0b" stroke="#1f2937" strokeWidth="1.2" />
                <text x={rc.x + rc.width / 2} y={rc.y + rc.height / 2 + 3.5} textAnchor="middle" className="alm-txt-apilador">A{a.numero}</text>
              </g>
            );
          })}

          {/* Contadores: celda resaltada + punto que late + nombre */}
          {marcasPersonas.map((m) => {
            const color = m.inactivo ? '#94a3b8' : '#16a34a';
            const cx = X(m.x);
            const cy = Y(m.z) + m.k * 14 * (comoPlano ? -1 : 1);
            const izq = X(m.x) < X(m.celda.x0 + F / 2); // el nombre va hacia el lado del pasillo
            return (
              <g key={m.id} data-persona={m.clave} className="alm-persona-2d"
                onMouseMove={(e) => onHover?.(`${m.nombre} · ${m.sub}`, e.clientX, e.clientY)} onMouseLeave={() => onHover?.(null)}>
                {m.k === 0 && (
                  <rect {...R(m.celda.x0, m.celda.x0 + F, m.celda.z0, m.celda.z1)} fill={color} fillOpacity="0.35"
                    stroke={m.inactivo ? '#475569' : '#15803d'} strokeWidth="2" pointerEvents="none" />
                )}
                {!m.inactivo && (
                  <circle cx={cx} cy={cy} r="6" fill="none" stroke={color} strokeWidth="2">
                    <animate attributeName="r" values="6;15" dur="1.6s" repeatCount="indefinite" />
                    <animate attributeName="opacity" values="0.9;0" dur="1.6s" repeatCount="indefinite" />
                  </circle>
                )}
                <circle cx={cx} cy={cy} r="7" fill={color} stroke="#fff" strokeWidth="2" />
                <circle cx={cx} cy={cy - 1.8} r="1.8" fill="#fff" pointerEvents="none" />
                <path d={`M ${cx - 3} ${cy + 3.6} Q ${cx} ${cy - 0.4} ${cx + 3} ${cy + 3.6}`} fill="#fff" pointerEvents="none" />
                <g pointerEvents="none">
                  <text x={izq ? cx - 11 : cx + 11} y={cy + 4} textAnchor={izq ? 'end' : 'start'} className="alm-txt-persona" stroke="#fff" strokeWidth="3.5" paintOrder="stroke">
                    {m.nombre}
                  </text>
                </g>
              </g>
            );
          })}
        </svg>
      </div>
      </div>
    </div>
  );
});

// =========================================================================
// ALZADO de un rack (vista de frente): columnas = profundidad.
// La altura del rack es fija; los niveles de cada profundidad se reparten
// dentro de esa altura (ej. 6, 2, 6, 4, 6 niveles con la misma altura).
// =========================================================================
const CW = 34;
const UH = 26; // px por nivel base

export const AlzadoRack = memo(function AlzadoRack({ cfg, rack, ocupacion, clientes, seleccion, seleccionProf, onSeleccionar, onSeleccionarProf, onHover, calor = null }) {
  const arrastre = useArrastre();
  const [pD, pH] = rangoProfundidades(cfg, rack);
  const profs = Math.max(0, pH - pD + 1);
  // x de cada profundidad (las columnas del edificio dejan un hueco)
  const f0 = pD <= pH ? filaDe(cfg, rack, pD) : 1;
  const centroDe = (p) => { const s = infoProfundidad(cfg, rack, p).span; return (s.inicio + s.ancho / 2 + 1 - f0) * CW; };
  const largoCols = profs ? filaDe(cfg, rack, pH) - f0 + 1 : 0;
  const altoMax = esRackPeligrosos(rack) ? Math.max(infoProfundidad(cfg, rack, pD).altura, 1) : alturaMaxima(cfg);
  const hayOcupacion = Object.keys(ocupacion).length > 0;
  const izq = 40;
  const arr = 10;
  const piso = arr + altoMax * UH;
  const ancho = izq + largoCols * CW + 10;
  const alto = piso + 30;

  const cols = [];
  for (let p = pD; p <= pH; p++) {
    const info = infoProfundidad(cfg, rack, p);
    const x = izq + (info.span.inicio + 1 - f0) * CW;
    const CWp = info.span.ancho * CW; // más ancho sobre un puente con ubicaciones anchas
    const clave = `${codRack(rack)}-${codProf(p)}`;
    if (info.inactiva) {
      cols.push(<rect key={`in${p}`} x={x + 1} y={piso - info.altura * UH} width={CWp - 2} height={info.altura * UH} fill="#f8fafc" stroke="#cbd5e1" strokeDasharray="3 2" />);
      continue;
    }
    if (info.puente && info.libres > 0) {
      cols.push(<rect key={`pu${p}`} x={x + 1} y={piso - info.libres * UH} width={CWp - 2} height={info.libres * UH} fill="url(#alm-rayas2)" />);
    }
    // sobre un puente con ubicaciones anchas, la ubicación ocupa su parte del ancho del puente
    const xU = izq + (info.span.inicio + 1 - f0) * CW;
    const wU = info.span.ancho * CW;
    for (let n = info.desde; n <= info.niveles; n++) {
      const h = info.alturas[n - 1] * UH;
      const y = piso - (info.bases[n - 1] + info.alturas[n - 1]) * UH;
      if (info.rackbay?.nivel === n) {
        // nivel ocupado por un rackbay: se dibuja la estantería con sus niveles propios
        const b = info.rackbay;
        const titRb = `Rackbay ${codigoRackbay(b.rack, b.primera, 1)} … ${codigoRackbay(b.rack, b.ultima, b.niveles)}`
          + (b.propio ? '' : ` (de la espalda del rack ${codRack(b.rack)})`);
        cols.push(
          <g key={`rb${p}-${n}`} className="alm-celda" onClick={() => onSeleccionarProf(b.rack, b.desde)}
            onMouseMove={(e) => onHover?.(titRb, e.clientX, e.clientY)} onMouseLeave={() => onHover?.(null)}>
            <rect x={xU + 1} y={y + 1} width={wU - 2} height={h - 2} rx={2} fill="#ede9fe" stroke="#7c3aed" strokeWidth={1.2} />
            {Array.from({ length: b.niveles - 1 }, (_, k) => (
              <line key={k} x1={xU + 3} x2={xU + wU - 3} y1={y + h - ((k + 1) * h) / b.niveles} y2={y + h - ((k + 1) * h) / b.niveles}
                stroke="#7c3aed" strokeWidth="0.8" pointerEvents="none" />
            ))}
            {/* carriles: las profundidades del rackbay van una al lado de la otra a lo largo del rack */}
            {(() => {
              const fila0 = infoProfundidad(cfg, rack, b.desde).span.inicio;
              const filaN = (() => { const s = infoProfundidad(cfg, rack, b.desde + b.ocupa - 1).span; return s.inicio + s.ancho; })();
              const lane = (filaN - fila0) / b.profundidades;
              const xs = [];
              for (let k = 1; k < b.profundidades; k++) {
                const f = fila0 + k * lane;
                if (f > info.span.inicio + 0.001 && f < info.span.inicio + info.span.ancho - 0.001) xs.push(izq + (f + 1 - f0) * CW);
              }
              return xs.map((xl) => <line key={`l${xl}`} x1={xl} x2={xl} y1={y + 3} y2={y + h - 3} stroke="#a78bfa" strokeWidth="0.7" pointerEvents="none" />);
            })()}
            {h >= 16 && <text x={xU + wU / 2} y={y + h / 2 + 3.5} textAnchor="middle" className="alm-txt-n" fill="#5b21b6">RB</text>}
          </g>,
        );
        continue;
      }
      const cod = codigoUbicacion(rack, p, n);
      const dato = ocupacion[cod];
      let fill = '#dbeafe';
      const nAnom = calor ? calor.ubic[cod] || 0 : 0;
      if (calor) fill = nAnom ? (calor.colores?.[cod] || colorCalor(nAnom, calor.max)) : '#f8fafc';
      else if (hayOcupacion) fill = dato ? colorCliente(clientes, dato.cliente) : '#ffffff';
      const sel = seleccion === cod;
      const titulo = (info.pallets > 1 ? `[${info.pallets} pallets] ` : '') + (dato ? `${cod} · ${dato.cliente || 'Sin cliente'} · ${dato.skus.length} SKU · ${dato.unidades} und` : `${cod}${hayOcupacion ? ' · vacía' : ''}`)
        + (calor?.modo === 'abc'
          ? (calor.lineas[cod] ? ` · ${calor.lineas[cod].map((l) => `${l.sku} [${l.cat}${l.asumida ? ' asumida' : ''}]`).slice(0, 4).join(', ')}` : ' · sin stock / filtrada')
          : calor?.modo === 'stock'
          ? (calor.lineas[cod] ? ` · ${calor.lineas[cod].map((l) => `${l.sku} (${l.qty_on_hand.toLocaleString()} ${l.um || ''})`).slice(0, 4).join(', ')}` : ' · sin stock')
          : calor ? ` · ${nAnom} anomalía${nAnom === 1 ? '' : 's'}` : '');
      cols.push(
        <g key={cod} className="alm-celda" onClick={() => onSeleccionar(cod)}
          onMouseMove={(e) => onHover?.(titulo, e.clientX, e.clientY)} onMouseLeave={() => onHover?.(null)}>
          <rect x={xU + 1} y={y + 1} width={wU - 2} height={h - 2} rx={2} fill={fill}
            stroke={sel ? '#db2777' : '#64748b'} strokeWidth={sel ? 2.5 : 0.6} />
          {info.pallets > 1 && Array.from({ length: info.pallets - 1 }, (_, k) => (
            <line key={k} x1={xU + ((k + 1) * wU) / info.pallets} x2={xU + ((k + 1) * wU) / info.pallets} y1={y + 3} y2={y + h - 3}
              stroke="#64748b" strokeWidth="0.8" strokeDasharray="2 2" pointerEvents="none" />
          ))}
          {h >= 16 && <text x={xU + wU / 2} y={y + h / 2 + 3.5} textAnchor="middle" className="alm-txt-n"
            style={calor && (calor.modo === 'stock' || calor.modo === 'abc' ? nAnom : nAnom / Math.max(calor.max, 1) > 0.45) ? { fill: '#fff' } : undefined}>{calor && nAnom ? (calor.modo === 'abc' ? n : calor.modo === 'stock' ? (nAnom > 1 ? `${n} · ${nAnom}` : n) : `${n} · ${nAnom}⚠`) : n}</text>}
        </g>,
      );
    }
    if (info.enrejado) {
      // la jaula llega hasta el nivel indicado (o toda la altura)
      const hn = info.enrejadoHasta && info.enrejadoHasta <= info.niveles ? info.enrejadoHasta : null;
      const hJ = hn ? info.bases[hn - 1] + info.alturas[hn - 1] : info.altura;
      cols.push(<rect key={`rj${p}`} x={x + 1} y={piso - hJ * UH} width={CWp - 2} height={hJ * UH} fill="url(#alm-reja2)" stroke="#334155" strokeWidth="1.2" pointerEvents="none" />);
    }
    // cantidad de niveles arriba de la columna (clic = editar la profundidad)
    cols.push(
      <text key={`c${p}`} x={x + CWp / 2} y={piso - info.altura * UH - 3} textAnchor="middle"
        className={`alm-txt-cuenta ${seleccionProf === clave ? 'sel' : ''} ${info.cambiada ? 'cambiada' : ''}`}
        onClick={() => onSeleccionarProf(rack, p)}>{info.sinArriba ? '·' : info.niveles}</text>,
    );
  }
  // puentes sin ubicaciones: solo vigas de amarre sobre el paso (no se cuentan como profundidades)
  puentesSoloVigas(cfg, rack).forEach((v, i) => {
    const x = izq + (v.inicio + 1 - f0) * CW;
    const w = v.ancho * CW;
    cols.push(
      <g key={`vig${i}`} pointerEvents="none">
        <rect x={x} y={piso - v.libres * UH} width={w} height={v.libres * UH} fill="url(#alm-rayas2)" opacity="0.35" />
        {v.alturas.map((h, j) => <rect key={j} x={x - 1} y={piso - h * UH - 2} width={w + 2} height={4} fill="#f97316" />)}
        <text x={x + w / 2} y={piso - v.altura * UH - 3} textAnchor="middle" className="alm-txt-eje alm-txt-mini">vigas</text>
      </g>,
    );
  });
  columnasDeRack(cfg, rack).forEach((k, i) => {
    if (pD > pH || k.desde > filaDe(cfg, rack, pH)) return;
    const x = izq + (inicioColumna(cfg, rack, k) + 1 - f0) * CW;
    const w = k.ocupa * CW;
    if (k.tipo === 'muro') {
      cols.push(<rect key={`col${i}`} x={x + 1} y={arr - 6} width={w - 2} height={piso - arr + 6} fill="#cbd5e1" stroke="#475569" />);
      return;
    }
    cols.push(
      <g key={`col${i}`}>
        <rect x={x + w * 0.2} y={arr - 6} width={w * 0.6} height={piso - arr + 6} fill="#6b7280" />
        <rect x={x + w * 0.1} y={piso - 10} width={w * 0.8} height={10} fill="#f97316" />
        <text x={x + w / 2} y={arr + 14} textAnchor="middle" className="alm-txt-eje alm-txt-mini" fill="#fff">C</text>
      </g>,
    );
  });

  return (
    <div {...arrastre}>
      <svg width={ancho} height={alto + 14} className="alm-svg">
        <defs>
          <pattern id="alm-rayas2" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="#f59e0b" strokeWidth="2" />
          </pattern>
          <pattern id="alm-reja2" width="6" height="6" patternUnits="userSpaceOnUse">
            <path d="M0 0H6M0 0V6" stroke="#334155" strokeWidth="0.7" opacity="0.7" fill="none" />
          </pattern>
        </defs>
        <g transform="translate(0 14)">
          {Array.from({ length: altoMax + 1 }, (_, i) => i).map((u) => (
            <g key={u}>
              <line x1={izq - 4} x2={izq} y1={piso - u * UH} y2={piso - u * UH} stroke="#94a3b8" />
              {u > 0 && <text x={izq - 7} y={piso - u * UH + 12} textAnchor="end" className="alm-txt-eje alm-txt-mini">{u}</text>}
            </g>
          ))}
          <line x1={izq} x2={izq + largoCols * CW} y1={piso} y2={piso} stroke="#334155" strokeWidth="2" />
          {Array.from({ length: profs }, (_, i) => i + pD).map((p) => (
            <text key={p} x={izq + centroDe(p)} y={piso + 16} textAnchor="middle"
              className={`alm-txt-eje alm-txt-mini ${esProfundidadDePuente(cfg, p, rack) ? 'alm-txt-puente' : ''}`}>{codProf(p)}</text>
          ))}
          {cols}
        </g>
      </svg>
    </div>
  );
});
