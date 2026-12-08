import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import "./ListaPlatillo.css";
import { fechaCorta, guardarMenu, lunesDe, obtenerMenu, sumarDias } from "../../services/almuerzosService";

const DIAS = ["Lunes", "Martes", "Miercoles", "Jueves", "Viernes"];
const ESTRUCTURA_FILAS = [
    { id: "entrada", label: "ENTRADA 1", calId: "calEntrada" },
    { id: "fondo1", label: "FONDO 1", calId: "calFondo1" },
    { id: "fondo2", label: "FONDO 2", calId: "calFondo2" },
    { id: "dieta", label: "DIETA", calId: "calDieta" }
];

function menuVacio() {
    const inicial = {};
    DIAS.forEach((dia) => {
        inicial[dia] = { entrada: "", calEntrada: "", fondo1: "", calFondo1: "", fondo2: "", calFondo2: "", dieta: "", calDieta: "" };
    });
    return inicial;
}

// Viernes, sábado y domingo se edita por defecto la semana siguiente (la que se va a pedir)
function semanaPorDefecto() {
    const dow = new Date().getDay(); // 0 domingo … 6 sábado
    const lunes = lunesDe(new Date());
    return dow === 0 || dow >= 5 ? sumarDias(lunes, 7) : lunes;
}

const esCalValida = (v) => /^\d{1,4}$/.test(String(v ?? "").trim()) && Number(v) <= 3000;
const esNombreValido = (v) => String(v ?? "").trim().length >= 2;

function ListaPlatilloContenido() {
    const navigate = useNavigate();
    const semanaActual = useMemo(() => lunesDe(new Date()), []);
    const semanaSiguiente = useMemo(() => sumarDias(semanaActual, 7), [semanaActual]);

    const [semana, setSemana] = useState(semanaPorDefecto);
    const [menu, setMenu] = useState(menuVacio);
    const [loading, setLoading] = useState(false);
    const [intentoGuardar, setIntentoGuardar] = useState(false);
    const [status, setStatus] = useState({ type: "info", message: "Cargando menú semanal..." });
    const [toast, setToast] = useState({ show: false, message: "", type: "success" });

    const mostrarToast = useCallback((mensaje, tipo = "success") => {
        setToast({ show: true, message: mensaje, type: tipo });
        setTimeout(() => setToast({ show: false, message: "", type: "success" }), 4500);
    }, []);

    const faltantes = useMemo(() => {
        let n = 0;
        DIAS.forEach((dia) => ESTRUCTURA_FILAS.forEach((f) => {
            if (!esNombreValido(menu[dia]?.[f.id])) n++;
            if (!esCalValida(menu[dia]?.[f.calId])) n++;
        }));
        return n;
    }, [menu]);

    const cargarMenu = useCallback(async (semanaElegida) => {
        setLoading(true);
        setIntentoGuardar(false);
        setStatus({ type: "info", message: "Cargando..." });
        try {
            const result = await obtenerMenu(semanaElegida);
            const cargado = menuVacio();
            DIAS.forEach((dia) => {
                const d = result.menu?.[dia] || {};
                Object.keys(cargado[dia]).forEach((k) => {
                    if (d[k] !== null && d[k] !== undefined) cargado[dia][k] = String(d[k]);
                });
            });
            setMenu(cargado);
            setStatus(result.completo
                ? { type: "success", message: "Menú completo" }
                : { type: "warning", message: "Menú sin publicar" });
        } catch (error) {
            console.error(error);
            setStatus({ type: "danger", message: "Error de conexión" });
            mostrarToast(error.message || "No se pudo cargar el menú.", "danger");
        } finally {
            setLoading(false);
        }
    }, [mostrarToast]);

    useEffect(() => {
        const raw = localStorage.getItem("authUser") || sessionStorage.getItem("authUser");
        let user = null;
        try {
            user = raw ? JSON.parse(raw) : null;
        } catch (e) {
            console.error("Error leyendo usuario", e);
        }
        if (!user) {
            navigate("/");
            return;
        }
        if (String(user.rol || "").toUpperCase() !== "SUPERADMIN") {
            alert("Acceso denegado.");
            navigate("/almuerzos/pedidos");
            return;
        }
        cargarMenu(semana);
    }, [navigate, semana, cargarMenu]);

    const guardar = async () => {
        setIntentoGuardar(true);
        if (faltantes > 0) {
            mostrarToast(`Faltan ${faltantes} dato(s): completa todos los platos y calorías (0–3000).`, "danger");
            return;
        }
        setLoading(true);
        setStatus({ type: "info", message: "Guardando..." });
        try {
            const result = await guardarMenu(semana, menu);
            setStatus({ type: "success", message: "Menú completo" });
            const abierto = String(result.apertura || "").startsWith("abierto");
            mostrarToast(abierto
                ? `Menú publicado. Pedidos ABIERTOS para el Lunes ${fechaCorta(result.config?.fechaActiva)}: ya se envían los recordatorios.`
                : "Menú semanal guardado correctamente.");
            localStorage.setItem("almuerzos_actualizado", Date.now().toString());
        } catch (error) {
            console.error(error);
            setStatus({ type: "danger", message: "Error al guardar" });
            mostrarToast(error.message || "Error al guardar el menú.", "danger");
        } finally {
            setLoading(false);
        }
    };

    const handleInputChange = (dia, campo, valor) => {
        setMenu((prev) => ({ ...prev, [dia]: { ...prev[dia], [campo]: valor } }));
    };

    // Pegado tipo Excel: si se pega un bloque copiado del Sheet (varias celdas), se reparte
    // desde la celda donde se pegó hacia la derecha y hacia abajo.
    const pegarBloque = (e, filaInicio, colInicio) => {
        const texto = e.clipboardData?.getData("text/plain") || "";
        if (!/[\t\n]/.test(texto.replace(/\r?\n$/, ""))) return; // una sola celda: pegado normal

        e.preventDefault();
        let filas = texto.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((f) => f.split("\t"));

        // Se ignoran la fila de títulos (LUNES / CAL_LUN…) y la columna de tipo (ENTRADA_1, FONDO_1…)
        filas = filas.filter((f) => !f.some((c) => /^CAL_/i.test(c.trim())));
        filas = filas.map((f) => (/^(ENTRADA|FONDO|DIETA)/i.test((f[0] || "").trim()) && f.length > 1 ? f.slice(1) : f));

        const cambios = [];
        filas.forEach((celdas, r) => {
            const fila = ESTRUCTURA_FILAS[filaInicio + r];
            if (!fila) return;
            celdas.forEach((valor, c) => {
                const col = colInicio + c;
                const dia = DIAS[Math.floor(col / 2)];
                if (!dia) return;
                const esCal = col % 2 === 1;
                cambios.push({
                    dia,
                    campo: esCal ? fila.calId : fila.id,
                    valor: esCal ? valor.replace(/\D/g, "").slice(0, 4) : valor.trim().slice(0, 200),
                });
            });
        });
        if (!cambios.length) return;

        setMenu((prev) => {
            const next = { ...prev };
            cambios.forEach(({ dia, campo, valor }) => {
                next[dia] = { ...next[dia], [campo]: valor };
            });
            return next;
        });
        mostrarToast(`Se pegaron ${cambios.length} celdas. Revisa y presiona "Guardar cambios".`);
    };

    const claseError = (ok) => (intentoGuardar && !ok ? " is-invalid" : "");

    const inputPlato = (dia, diaIdx, fila, filaIdx) => (
        <input
            type="text"
            maxLength={200}
            placeholder="Nombre del plato"
            title={menu[dia]?.[fila.id] || ""}
            className={"menu-input input-platillo form-control" + claseError(esNombreValido(menu[dia]?.[fila.id]))}
            disabled={loading}
            value={menu[dia]?.[fila.id] || ""}
            onChange={(e) => handleInputChange(dia, fila.id, e.target.value)}
            onPaste={(e) => pegarBloque(e, filaIdx, diaIdx * 2)}
        />
    );

    const inputCal = (dia, diaIdx, fila, filaIdx) => (
        <input
            type="text"
            inputMode="numeric"
            maxLength={4}
            className={"menu-input input-calorias form-control" + claseError(esCalValida(menu[dia]?.[fila.calId]))}
            disabled={loading}
            placeholder="---"
            value={menu[dia]?.[fila.calId] || ""}
            onChange={(e) => handleInputChange(dia, fila.calId, e.target.value.replace(/\D/g, ""))}
            onPaste={(e) => pegarBloque(e, filaIdx, diaIdx * 2 + 1)}
        />
    );

    return (
        <main className="menu-editor-main">
            <div className="menu-editor-card">
                <div className="editor-header-section">
                    <div className="editor-title">
                        <h2>Editar Menú Semanal</h2>
                        <p>
                            Completa los 5 días con sus 4 platos y calorías. Al guardar el menú de la próxima semana
                            (sábado o domingo), los pedidos del Lunes se abren solos y empiezan los recordatorios.
                            {" "}Puedes copiar celdas del Excel/Sheet y pegarlas (Ctrl+V) en la primera casilla: se reparten solas.
                        </p>
                        <div className="d-flex gap-2 flex-wrap mt-2">
                            {[
                                { valor: semanaActual, texto: "Semana actual" },
                                { valor: semanaSiguiente, texto: "Próxima semana" },
                            ].map((op) => (
                                <button
                                    key={op.valor}
                                    type="button"
                                    disabled={loading}
                                    className={`btn btn-sm fw-bold ${semana === op.valor ? "btn-dark" : "btn-outline-dark"}`}
                                    onClick={() => setSemana(op.valor)}
                                >
                                    {op.texto} ({fechaCorta(op.valor)} – {fechaCorta(sumarDias(op.valor, 4))})
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="editor-actions">
                        {status.message && (
                            <span className={`status-text text-${status.type}`}>{status.message}</span>
                        )}
                        <button onClick={() => cargarMenu(semana)} disabled={loading} className="btn-action btn-reload">
                            Recargar
                        </button>
                        <button onClick={guardar} disabled={loading} className="btn-action btn-save">
                            {loading ? "Guardando..." : "Guardar cambios"}
                        </button>
                    </div>
                </div>

                {/* PC / tablet: tabla tipo Excel */}
                <div className="editor-table-wrap">
                    <table className="custom-modern-table">
                        <thead>
                            <tr>
                                <th>Tipo</th>
                                {DIAS.map((dia, i) => (
                                    <React.Fragment key={dia}>
                                        <th>{dia} {fechaCorta(sumarDias(semana, i))}</th>
                                        <th className="text-center th-cal">Cal</th>
                                    </React.Fragment>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {ESTRUCTURA_FILAS.map((fila, filaIdx) => (
                                <tr key={fila.id}>
                                    <th>{fila.label}</th>
                                    {DIAS.map((dia, diaIdx) => (
                                        <React.Fragment key={`${dia}-${fila.id}`}>
                                            <td>{inputPlato(dia, diaIdx, fila, filaIdx)}</td>
                                            <td className="td-cal">{inputCal(dia, diaIdx, fila, filaIdx)}</td>
                                        </React.Fragment>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                {/* Celular: una tarjeta por día, sin scroll horizontal */}
                <div className="editor-cards">
                    {DIAS.map((dia, diaIdx) => {
                        const completo = ESTRUCTURA_FILAS.every(
                            (f) => esNombreValido(menu[dia]?.[f.id]) && esCalValida(menu[dia]?.[f.calId])
                        );
                        return (
                            <section key={dia} className="dia-card">
                                <header className="dia-card-header">
                                    <span>{dia} {fechaCorta(sumarDias(semana, diaIdx))}</span>
                                    <span className={`dia-card-badge ${completo ? "ok" : "falta"}`}>
                                        {completo ? "Completo" : "Falta"}
                                    </span>
                                </header>
                                {ESTRUCTURA_FILAS.map((fila, filaIdx) => (
                                    <div key={fila.id} className="dia-card-fila">
                                        <label className="dia-card-tipo">{fila.label}</label>
                                        <div className="dia-card-inputs">
                                            {inputPlato(dia, diaIdx, fila, filaIdx)}
                                            <div className="dia-card-cal">
                                                {inputCal(dia, diaIdx, fila, filaIdx)}
                                                <small>cal</small>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </section>
                        );
                    })}
                </div>
            </div>

            {toast.show && (
                <div className="toast-container custom-toast-container position-fixed bottom-0 end-0 p-4">
                    <div className={`toast show align-items-center text-white bg-${toast.type} border-0 shadow-lg`}>
                        <div className="d-flex">
                            <div className="toast-body fw-bold">{toast.message}</div>
                            <button
                                type="button"
                                className="btn-close btn-close-white me-2 m-auto"
                                onClick={() => setToast({ ...toast, show: false })}
                            ></button>
                        </div>
                    </div>
                </div>
            )}
        </main>
    );
}

// Envoltorio: los estilos de este módulo solo aplican dentro de este div
export default function ListaPlatillo(props) {
    return (
        <div className="hco-scope hco-almuerzos-lista-platillo">
            <ListaPlatilloContenido {...props} />
        </div>
    );
}
