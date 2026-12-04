import { createContext, useContext, useState, useEffect, useRef, useCallback } from "react";
import { api } from "../services/api";
import { useApp } from "./AppContext";
import { useCart } from "./CartContext";
import AperturaCajaModal from "../components/AperturaCajaModal";
import CierreCajaModal from "../components/CierreCajaModal";

// Turno de caja de quien trabaja, en la sucursal en que trabaja. Uno solo para toda la app.
//
// Antes vivía dentro de la caja (useCobroSession) y solo se preguntaba al cargarla. Dos cosas
// salían mal (04-12-2026):
//   - La cajera cerró su turno en una ventana y siguió vendiendo en otra pestaña que lo creía
//     abierto: esas ventas y cobros no cayeron en ningún cierre.
//   - Quien cobra desde Contabilidad o Clientes no tenía cómo abrir turno sin ir a la caja, así
//     que cobraba sin él (171 cobros así en 30 días, casi todos de administradores).
// Ahora el servidor exige el turno para facturar y cobrar (backend services/cashSessions/
// turnoCaja.js), y el turno se ve, se abre y se cierra desde la barra superior en cualquier
// pantalla (BotonTurno). La caja usa este mismo estado.

const TurnoContext = createContext(null);

// Cada cuánto, como mucho, se vuelve a preguntar por el turno al volver a la ventana.
const REVISAR_CADA_MS = 30_000;

export function TurnoProvider({ children }) {
    const { employee, can, notify, sucursales = [], sucursalActual } = useApp();
    const { activeWarehouse, employeeWarehouses, switchWarehouse } = useCart();

    // La sucursal del turno: la de la caja si ya la cargó (es la que factura), si no la sucursal
    // de trabajo elegida al entrar. Normalmente son la misma.
    const sucursalTrabajo = sucursalActual || (sucursales.length === 1 ? sucursales[0] : null);
    const warehouse = activeWarehouse || sucursalTrabajo;
    const warehouseId = warehouse?.id || null;
    const habilitado = !!employee?.id && !!warehouseId && can?.("sales.cash");

    const [cashSession, setCashSession] = useState(null);
    const [checkingSession, setCheckingSession] = useState(true);
    const [showApertura, setShowApertura] = useState(false);
    const [showCierre, setShowCierre] = useState(false);

    const sesionRef = useRef(null);
    useEffect(() => { sesionRef.current = cashSession; }, [cashSession]);
    const notifyRef = useRef(notify);
    useEffect(() => { notifyRef.current = notify; }, [notify]);
    const ultimaRevision = useRef(0);

    // El turno se cerró fuera de esta pantalla. `mensaje` null = la pantalla que chocó con el
    // rechazo ya mostró el error: no se repite.
    const turnoPerdido = useCallback((mensaje) => {
        if (!sesionRef.current) return;
        setCashSession(null);
        setShowCierre(false);
        if (mensaje) notifyRef.current?.(mensaje, "err");
    }, []);

    useEffect(() => {
        if (!habilitado) { setCashSession(null); setCheckingSession(false); return; }

        // Al cambiar de sucursal puede haber una consulta anterior en vuelo: la de la sucursal
        // recién resuelta la pisa.
        let cancelled = false;
        setCheckingSession(true);
        ultimaRevision.current = Date.now();

        api.cashSessions.current({ employee_id: employee.id, warehouse_id: warehouseId })
            .then(r => { if (!cancelled) setCashSession(r.data || null); })
            // Un fallo de red no prueba que no haya caja abierta: se deja sin turno y decide el
            // servidor al facturar.
            .catch(() => { if (!cancelled) setCashSession(null); })
            .finally(() => { if (!cancelled) setCheckingSession(false); });

        // Al volver a esta ventana se pregunta otra vez, como mucho cada 30 s: es cuando el turno
        // pudo haberse abierto o cerrado en otra.
        const revisar = () => {
            if (document.visibilityState !== "visible") return;
            if (Date.now() - ultimaRevision.current < REVISAR_CADA_MS) return;
            ultimaRevision.current = Date.now();
            api.cashSessions.current({ employee_id: employee.id, warehouse_id: warehouseId })
                .then(r => {
                    if (cancelled) return;
                    if (r.data) { if (r.data.id !== sesionRef.current?.id) setCashSession(r.data); return; }
                    turnoPerdido("Tu turno de caja se cerró en otra ventana. Ábrelo de nuevo para seguir facturando y cobrando.");
                })
                .catch(() => { /* sin red no se sabe: se deja como está */ });
        };
        // El servidor rechazó una venta, un cobro o un cierre porque el turno no está abierto.
        // El cierre rechazado se veía dentro de su modal, que se cierra: ese sí se avisa aquí.
        const alRechazo = (e) => turnoPerdido(e.detail?.code === "TURNO_YA_CERRADO" ? e.detail.message : null);

        window.addEventListener("focus", revisar);
        document.addEventListener("visibilitychange", revisar);
        window.addEventListener("nxus:turno-cerrado", alRechazo);
        return () => {
            cancelled = true;
            window.removeEventListener("focus", revisar);
            document.removeEventListener("visibilitychange", revisar);
            window.removeEventListener("nxus:turno-cerrado", alRechazo);
        };
    }, [habilitado, employee?.id, warehouseId, turnoPerdido]);

    // La apertura ofrece las sucursales de la caja si están cargadas; si no, la de trabajo.
    const sucursalesApertura = employeeWarehouses?.length ? employeeWarehouses : (warehouse ? [warehouse] : []);

    const value = {
        habilitado, warehouse,
        cashSession, setCashSession,
        checkingSession,
        showApertura, setShowApertura,
        showCierre, setShowCierre,
    };

    return (
        <TurnoContext.Provider value={value}>
            {children}
            {habilitado && showApertura && !checkingSession && !cashSession && (
                <AperturaCajaModal
                    employee={employee}
                    warehouses={sucursalesApertura}
                    initialWarehouse={warehouse}
                    onWarehouseChange={val => {
                        const wh = employeeWarehouses?.find(w => w.id === parseInt(val));
                        if (wh) switchWarehouse(wh);
                    }}
                    onOpened={s => {
                        setCashSession(s);
                        setShowApertura(false);
                        const wh = employeeWarehouses?.find(w => w.id === s.warehouse_id);
                        if (wh && wh.id !== activeWarehouse?.id) switchWarehouse(wh);
                        notify?.("Turno abierto");
                    }}
                    onSkip={() => setShowApertura(false)}
                />
            )}
            {showCierre && cashSession && (
                <CierreCajaModal
                    session={cashSession}
                    onClosed={() => { setCashSession(null); setShowCierre(false); }}
                    onCancel={() => setShowCierre(false)}
                />
            )}
        </TurnoContext.Provider>
    );
}

export function useTurno() {
    return useContext(TurnoContext);
}
