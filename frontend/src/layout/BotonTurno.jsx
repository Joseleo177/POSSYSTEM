import { useEffect, useState } from "react";
import { useTurno } from "../context/TurnoContext";
import { toNameCase } from "../helpers";

// Duración del turno abierto: "45 min", "3 h 05 min", "2 d 4 h".
const minutosAbierto = (desde, ahora) => Math.max(0, Math.floor((ahora - new Date(desde).getTime()) / 60000));
function duracion(desde, ahora) {
    const min = minutosAbierto(desde, ahora);
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    if (h < 24) return `${h} h ${String(min % 60).padStart(2, "0")} min`;
    return `${Math.floor(h / 24)} d ${h % 24} h`;
}

// Turno de caja en la barra superior, en todas las pantallas. Sin turno nadie factura ni cobra
// (backend services/cashSessions/turnoCaja.js), así que tiene que estar a mano también en
// Contabilidad o Clientes, no solo dentro de la caja. Encender abre el turno (fondo de cada
// caja); apagar lleva al cierre, con su conteo: nunca se cierra de un toque.
export default function BotonTurno({ compact = false }) {
    const turno = useTurno();
    const [ahora, setAhora] = useState(() => Date.now());
    const abierto = !!turno?.cashSession;

    useEffect(() => {
        if (!abierto) return;
        const id = setInterval(() => setAhora(Date.now()), 60_000);
        return () => clearInterval(id);
    }, [abierto]);

    if (!turno?.habilitado || turno.checkingSession) return null;

    const sucursal = toNameCase(turno.warehouse?.name || "");
    const titulo = abierto
        ? `Turno abierto${sucursal ? ` en ${sucursal}` : ""} · ${duracion(turno.cashSession.opened_at, ahora)}. Toca para cerrarlo.`
        : `Sin turno de caja${sucursal ? ` en ${sucursal}` : ""}: no puedes facturar ni cobrar. Toca para abrirlo.`;
    const alTocar = () => abierto ? turno.setShowCierre(true) : turno.setShowApertura(true);

    return (
        <button
            type="button"
            role="switch"
            aria-checked={abierto}
            onClick={alTocar}
            title={titulo}
            aria-label={titulo}
            className={`shrink-0 flex items-center gap-2 rounded-lg border transition-colors ${compact ? "h-8 px-2" : "h-9 px-3"} ${abierto
                ? "border-border/70 dark:border-white/10 hover:bg-surface-2 dark:hover:bg-white/[0.04]"
                : "border-red-500/30 bg-red-500/[0.06] hover:bg-red-500/10"}`}
        >
            <span className="flex flex-col items-start leading-none">
                <span className={`text-[12px] font-semibold whitespace-nowrap ${abierto ? "text-content dark:text-white" : "text-red-700 dark:text-red-300"}`}>
                    {abierto ? "Caja abierta" : "Abrir caja"}
                </span>
                {/* Un turno abierto desde ayer pide atención: sus cobros se mezclan en un cierre
                    de dos días (el de la cajera del 04-12-2026 llevaba 30 horas). */}
                {abierto && !compact && (
                    <span className={`text-[11px] tabular-nums mt-0.5 whitespace-nowrap ${minutosAbierto(turno.cashSession.opened_at, ahora) >= 24 * 60 ? "text-amber-700 dark:text-amber-400 font-medium" : "text-content-subtle"}`}>
                        {duracion(turno.cashSession.opened_at, ahora)}
                    </span>
                )}
            </span>
            {/* Interruptor en el color de marca, igual que en la apertura de caja. */}
            <span className={`relative w-9 h-5 rounded-full transition-colors duration-200 shrink-0 ${abierto ? "bg-brand-500" : "bg-surface-3 dark:bg-white/15"}`}>
                <span className={`absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow-[0_1px_2px_rgb(0_0_0/0.25)] transition-transform duration-200 ${abierto ? "translate-x-4" : "translate-x-0"}`} />
            </span>
        </button>
    );
}
