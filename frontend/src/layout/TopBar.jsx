// src/layout/TopBar.jsx
import React from "react";
import { resolveImageUrl, toNameCase } from "../helpers";
import { ROLE_COLORS, DEFAULT_ROLE_CLASS } from "../constants/roles";
import { useApp } from "../context/AppContext";
import { useBcvRate, checkBcvRate } from "../hooks/useBcvRate";
import SucursalSwitcher from "./SucursalSwitcher";
import BotonTurno from "./BotonTurno";
import { monedaLocal } from "../helpers/currency";
import { fuenteBolivar, NOMBRE_TASA } from "../helpers/tasaBolivar";

function useDateTick() {
    const [now, setNow] = React.useState(new Date());
    React.useEffect(() => {
        const id = setInterval(() => setNow(new Date()), 60_000);
        return () => clearInterval(id);
    }, []);
    return now;
}

export default function TopBar({ settings, storeName, safeTab, visibleTabs, employee, dark, toggle, logout, onOpenLauncher, currencies = [] }) {
    const roleClass = ROLE_COLORS[employee?.role] || DEFAULT_ROLE_CLASS;
    const activeTab = visibleTabs.find((t) => t.key === safeTab);
    const { notify, can } = useApp();
    const { checking: refreshing } = useBcvRate();

    // Antes aplicaba sin preguntar lo último que publicara el BCV, que en la tarde ya es la
    // tasa del día siguiente. Ahora consulta y, si hay una distinta, la ofrece en el aviso
    // (RateBanner) con su fecha valor para que se decida si aplicarla.
    // La consulta va a la fuente del bolívar de la empresa (dólar BCV, euro BCV o paralelo).
    // Con la tasa a mano no hay nada que consultar y el botón no aparece.
    const fuente = fuenteBolivar(settings, currencies);
    const nombreTasa = NOMBRE_TASA[fuente] || "Tasa BCV";
    const handleRefreshRate = async () => {
        if (refreshing) return;
        try {
            const t = await checkBcvRate({ manual: true });
            const actual = parseFloat(localCurrency?.exchange_rate) || 0;
            if (t && Math.abs(t.rate - actual) < 0.00005) {
                notify(fuente === "paralelo" ? "Ya tienes el último dólar paralelo" : `Ya tienes la última tasa${fuente === "bcv_eur" ? " del euro" : ""} publicada por el BCV`);
            }
        } catch (e) { notify(e.message || "No se pudo consultar la tasa", "err"); }
    };

    const now = useDateTick();
    const dateStr = now.toLocaleDateString("es-VE", { day: "2-digit", month: "2-digit", year: "numeric" });

    const baseCurrency = currencies.find(c => c.is_base);
    const localCurrency = monedaLocal(currencies);
    const rateStr = localCurrency
        ? `${localCurrency.symbol || localCurrency.name}/${baseCurrency?.symbol || "Ref."}: ${parseFloat(localCurrency.exchange_rate).toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
        : null;

    return (
        <header className="hidden md:flex items-center gap-3 h-14 px-4 shrink-0 bg-white dark:bg-surface-dark-2 border-b border-border dark:border-border-dark">

            {/* App launcher button */}
            <button
                onClick={onOpenLauncher}
                title="Menú de aplicaciones"
                className="btn-ghost w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
            >
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                    <circle cx="5"  cy="5"  r="1.6" />
                    <circle cx="12" cy="5"  r="1.6" />
                    <circle cx="19" cy="5"  r="1.6" />
                    <circle cx="5"  cy="12" r="1.6" />
                    <circle cx="12" cy="12" r="1.6" />
                    <circle cx="19" cy="12" r="1.6" />
                    <circle cx="5"  cy="19" r="1.6" />
                    <circle cx="12" cy="19" r="1.6" />
                    <circle cx="19" cy="19" r="1.6" />
                </svg>
            </button>

            {/* Logo + nombre de la empresa. Sin logo no va ningún icono de relleno: el rayito
                que había se leía como marca de alguien y no era de nadie. El nombre es lo que
                dice en qué empresa se trabaja, así que va a 16 px y con ancho para leerse; el
                completo queda en el title por si una razón social larga se corta. */}
            <div className="flex items-center gap-2.5 min-w-0 shrink">
                {settings?.logo_url && (
                    // La barra mide h-14: con h-8 el logo quedaba nadando en el medio y no se
                    // leía. h-10 lo acerca al alto útil dejando el aire justo arriba y abajo.
                    <img src={resolveImageUrl(settings.logo_url)} alt="logo" className="h-10 w-auto object-contain shrink-0" />
                )}
                <span title={storeName} className="text-[16px] font-semibold text-content dark:text-content-dark tracking-tight truncate max-w-[200px] lg:max-w-[340px]">
                    {storeName}
                </span>
            </div>

            {/* Separator */}
            <div className="w-px h-6 bg-border dark:bg-border-dark shrink-0 mx-1" />

            {/* Active module */}
            <span className="text-[12px] font-bold text-brand-500 truncate">
                {activeTab?.label ?? ""}
            </span>

            {/* Center: date + exchange rate */}
            <div className="flex-1 flex justify-center items-center gap-1.5">
                {(dateStr || rateStr) && (
                    <div className="flex items-center gap-2 px-3 py-1 rounded-lg bg-surface-2 dark:bg-white/5 border border-border/30 dark:border-white/10 select-none">
                        <svg className="w-3 h-3 text-content-subtle opacity-50 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                        <span className="text-[12px] font-semibold text-content dark:text-white/70 tabular-nums">{dateStr}</span>
                        {rateStr && (
                            <>
                                <span className="text-[11px] text-content-subtle mx-0.5">|</span>
                                <svg className="w-3 h-3 text-brand-500 opacity-70 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                                </svg>
                                <span className="text-[12px] font-semibold text-brand-500 tabular-nums">{rateStr}</span>
                            </>
                        )}
                    </div>
                )}
                {/* Sin permiso para manejar la tasa el botón solo devolvía un error. */}
                {localCurrency && can("currencies.manage") && fuente !== "manual" && (
                    <button
                        onClick={handleRefreshRate}
                        disabled={refreshing}
                        title={`Consultar: ${nombreTasa}`}
                        className="w-6 h-6 flex items-center justify-center rounded-md text-content-subtle dark:text-white/30 hover:text-brand-500 dark:hover:text-brand-400 hover:bg-brand-500/10 transition-all disabled:opacity-40"
                    >
                        <svg className={`w-3 h-3 ${refreshing ? "animate-spin" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                        </svg>
                    </button>
                )}
            </div>

            {/* Turno de caja: sin él no se factura ni se cobra, así que está en toda pantalla. */}
            <BotonTurno />

            {/* Sucursal en la que se trabaja, al lado del nombre */}
            <SucursalSwitcher />

            {/* Employee info */}
            <div className="flex items-center gap-2 shrink-0">
                <div className="w-7 h-7 rounded-full bg-brand-500/10 flex items-center justify-center text-brand-500 text-xs font-bold shrink-0">
                    {employee?.full_name?.charAt(0)?.toUpperCase()}
                </div>
                <div className="flex flex-col items-start leading-none min-w-0">
                    {/* El tope crece con la pantalla: 100px fijos recortaban "GENESIS ARRIETA"
                        incluso en un monitor con media barra vacía. Sigue habiendo un límite
                        —y el truncate— para que un nombre muy largo no empuje los botones de
                        tema y salir, que son los que tienen que quedar siempre a mano. */}
                    <span
                        className="text-xs font-semibold text-content dark:text-content-dark truncate max-w-[110px] sm:max-w-[180px] lg:max-w-[280px]"
                        title={employee?.full_name || ""}
                    >
                        {toNameCase(employee?.full_name)}
                    </span>
                    <span className={`text-[11px] font-semibold px-1 py-px rounded border mt-0.5 ${roleClass}`}>
                        {employee?.role_label || employee?.role}
                    </span>
                </div>
            </div>

            {/* Dark mode toggle */}
            <button
                onClick={toggle}
                className="btn-ghost w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
                title={dark ? "Modo claro" : "Modo oscuro"}
            >
                {dark ? (
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                            d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364-6.364l-.707.707M6.343 17.657l-.707.707M17.657 17.657l-.707-.707M6.343 6.343l-.707-.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
                    </svg>
                ) : (
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                            d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
                    </svg>
                )}
            </button>

            {/* Logout */}
            <button
                onClick={logout}
                className="btn-ghost w-9 h-9 rounded-lg flex items-center justify-center text-danger shrink-0"
                title="Salir"
            >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                        d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                </svg>
            </button>
        </header>
    );
}
