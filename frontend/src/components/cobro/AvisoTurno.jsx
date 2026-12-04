import { useEffect, useState } from "react";
import { api } from "../../services/api";
import { useTurno } from "../../context/TurnoContext";

// Turno de caja de quien cobra, en las sucursales de las facturas que va a cobrar.
//
// Sin turno abierto nadie cobra, tampoco el administrador: el cobro no entraría en ningún
// cierre (ver backend services/cashSessions/turnoCaja.js). El servidor lo rechaza; esta pantalla
// lo dice ANTES de que se llene el cobro y ofrece abrir el turno ahí mismo.
// `omitir`: la pantalla ya sabe que hay turno (la caja con su turno abierto): no se pregunta.
export function useTurnoCobro(warehouseIds, { omitir = false } = {}) {
    const ids = [...new Set((warehouseIds || []).map(n => parseInt(n, 10)).filter(Number.isInteger))].sort((a, b) => a - b);
    const clave = ids.join(",");
    // Al abrir (o cerrar) el turno desde la barra o desde este mismo aviso, se vuelve a preguntar.
    const sesionId = useTurno()?.cashSession?.id ?? null;
    const [estado, setEstado] = useState({ tipo: omitir ? "ok" : "cargando", sucursales: [] });

    useEffect(() => {
        if (omitir || !clave) { setEstado({ tipo: "ok", sucursales: [] }); return; }
        let cancelado = false;
        setEstado(e => (e.tipo === "bloqueado" ? e : { tipo: "cargando", sucursales: [] }));
        api.cashSessions.turnoCobro(clave.split(","))
            .then(r => {
                if (cancelado) return;
                const d = r.data || {};
                setEstado(!d.exige || !d.sin_turno?.length
                    ? { tipo: "ok", sucursales: [] }
                    : { tipo: "bloqueado", sucursales: d.sin_turno });
            })
            // Sin respuesta no se sabe: decide el servidor al enviar.
            .catch(() => { if (!cancelado) setEstado({ tipo: "ok", sucursales: [] }); });
        return () => { cancelado = true; };
    }, [clave, omitir, sesionId]);

    return {
        ...estado,
        bloqueado: estado.tipo === "bloqueado",
        // El servidor rechazó el cobro por el turno (se cerró con el modal abierto, o no se pudo
        // preguntar antes): el aviso pasa a la pantalla.
        alRechazo: (e) => {
            if (e?.code !== "TURNO_CERRADO") return false;
            setEstado({ tipo: "bloqueado", sucursales: e.data?.sin_turno || [] });
            return true;
        },
    };
}

export function AvisoTurno({ turno, className = "" }) {
    const global = useTurno();
    if (turno.tipo !== "bloqueado") return null;
    const donde = turno.sucursales.map(s => s.name).join(", ");
    // Abrir desde aquí sirve si falta el turno en la sucursal en que se trabaja; el de otra
    // sucursal se abre cambiando de sucursal en la barra.
    const puedeAbrir = global?.habilitado && !global.cashSession
        && (!turno.sucursales.length || turno.sucursales.some(s => s.id === global.warehouse?.id));
    return (
        <div role="alert" className={`flex flex-col sm:flex-row sm:items-center gap-2.5 rounded-lg bg-red-500/10 text-red-700 dark:text-red-300 px-3 py-2.5 text-[12px] leading-snug ${className}`}>
            <div className="flex items-start gap-2 flex-1 min-w-0">
                <svg className="w-4 h-4 shrink-0 mt-px" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <p className="min-w-0">
                    <span className="font-semibold">No tienes turno de caja abierto{donde ? ` en ${donde}` : ""}.</span>{" "}
                    Ábrelo para cobrar: lo que se cobra sin turno no aparece en ningún cierre.
                </p>
            </div>
            {puedeAbrir && (
                <button type="button" onClick={() => global.setShowApertura(true)}
                    className="h-12 sm:h-8 px-3 rounded-lg text-[12px] font-semibold bg-red-500/15 hover:bg-red-500/25 text-red-800 dark:text-red-200 shrink-0">
                    Abrir caja
                </button>
            )}
        </div>
    );
}
