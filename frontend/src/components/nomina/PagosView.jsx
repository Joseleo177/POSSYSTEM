import { useCallback, useEffect, useState } from "react";
import Money from "../ui/Money";
import { ledgerRow, stopRow, LedgerSkeleton, LedgerEmpty, RowCta } from "../ui/Ledger";
import { useApp } from "../../context/AppContext";
import { api } from "../../services/api";
import { toNameCase, fmtDateShort } from "../../helpers";
import { Buscador, Codigo, Kpi, porPeriodo, periodoTexto, useRef2 } from "./comun";

const COLS = 7;
const AMBAR = "#f59e0b";

/**
 * A quién hay que pagarle: cada persona en nómina con el período que le toca, su sueldo, lo que
 * se le va a descontar (adelantos y la cuota del préstamo) y lo que debe en compras. "A pagar" es
 * una estimación: al pagar se ve y se cambia todo.
 */
export default function PagosView({ version, onPay, onOpenPersona }) {
    const { notify, can } = useApp();
    const { fmt } = useRef2();
    const [data, setData] = useState(null);
    const [q, setQ] = useState("");
    const canPay = can("nomina.pay");

    const cargar = useCallback(async () => {
        setData(null);
        try { setData(await api.nomina.resumen()); }
        catch (e) { notify(e.message, "err"); setData({ data: [], totals: {}, extras: {} }); }
    }, [notify]);
    useEffect(() => { cargar(); }, [cargar, version]);

    const term = q.trim().toLowerCase();
    const filas = (data?.data || []).filter(s => s.active)
        .filter(s => !term || [s.name, s.code, s.cargo].some(c => c && String(c).toLowerCase().includes(term)));
    const t = data?.totals || {};
    const ex = data?.extras || {};
    const vencidos = filas.filter(s => s.vencido).length;
    const extra = (s) => [ex.comisiones && s.comision > 0.005 && `comisiones ${fmt(s.comision)}`, ex.propinas && s.propina > 0.005 && `propinas ${fmt(s.propina)}`].filter(Boolean).join(" · ");
    const abrir = (s) => (canPay ? onPay?.(s) : onOpenPersona?.(s));

    return (
        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto lg:overflow-hidden">
            <div className="px-4 pt-3 flex flex-col sm:flex-row sm:items-center gap-2">
                <Buscador value={q} onChange={setQ} placeholder="Buscar persona o código…" />
                <p className="text-[12px] text-content-subtle sm:ml-auto">
                    {vencidos ? `${vencidos} ${vencidos === 1 ? "pago vencido" : "pagos vencidos"} · ` : ""}Montos en moneda base
                </p>
            </div>

            <div className="px-4 pt-3 grid grid-cols-2 lg:grid-cols-4 gap-2">
                <Kpi label="Sueldos de un período" value={fmt(t.sueldos)} sub={`${filas.length} ${filas.length === 1 ? "persona" : "personas"}`} />
                <Kpi label="A pagar (estimado)" value={fmt(t.estimado)} sub="Sueldo, comisiones y propinas, menos descuentos" strong />
                <Kpi label="Adelantos y préstamos" value={fmt((t.adelantos || 0) + (t.prestamos || 0))} sub="Por descontar" />
                <Kpi label="Compras a crédito" value={fmt(t.compras)} sub="Se cruzan solo si las eliges" />
            </div>

            {/* Libro (escritorio) */}
            <div className="hidden lg:flex flex-1 min-h-0 flex-col py-3 px-4">
                <div className="card-premium overflow-auto flex-1">
                    <table className="table-ledger min-w-[960px]">
                        <thead className="sticky top-0 z-10">
                            <tr>
                                <th className="pl-4">Persona</th>
                                <th className="w-[170px]">Período a pagar</th>
                                <th className="w-[130px] text-right">Sueldo</th>
                                <th className="w-[150px] text-right">Por descontar</th>
                                <th className="w-[130px] text-right">Compras</th>
                                <th className="w-[140px] text-right">A pagar</th>
                                <th className="w-[100px] pr-4" />
                            </tr>
                        </thead>
                        <tbody>
                            {!data ? <LedgerSkeleton cols={COLS} rows={5} />
                                : filas.length === 0 ? (
                                    <LedgerEmpty cols={COLS} title="Nadie en nómina todavía" hint="En la pestaña Personal crea a cada trabajador con su sueldo y horario." />
                                ) : filas.map(s => (
                                    <tr key={s.id} {...ledgerRow(() => abrir(s), s.vencido ? AMBAR : undefined)}>
                                        <td className="pl-4 max-w-0">
                                            <div className="flex items-center gap-3 min-w-0">
                                                <Codigo code={s.code} />
                                                <div className="min-w-0">
                                                    <div className="text-[13px] font-semibold text-content dark:text-white truncate">{toNameCase(s.name)}</div>
                                                    <div className="text-[12px] text-content-subtle truncate">
                                                        {s.ultimo ? `Último pago ${fmtDateShort(s.ultimo.paid_at)}` : "Sin pagos"}{extra(s) ? ` · ${extra(s)}` : ""}
                                                    </div>
                                                </div>
                                            </div>
                                        </td>
                                        <td>
                                            <div className="text-[13px] tabular-nums text-content dark:text-white">{periodoTexto(s.periodo.desde, s.periodo.hasta)}</div>
                                            <div className={`text-[12px] ${s.vencido ? "font-medium text-amber-700 dark:text-amber-400" : "text-content-subtle"}`}>{s.vencido ? "Vencido" : `Por ${porPeriodo(s.frecuencia)}`}</div>
                                        </td>
                                        <td className="text-right"><Money value={fmt(s.sueldo)} className="text-[13px] text-content dark:text-white" /></td>
                                        <td className="text-right">
                                            <Money value={fmt(s.adelantos + s.cuotas)} className={`text-[13px] ${s.adelantos + s.cuotas > 0.005 ? "text-content dark:text-white" : "text-content-subtle"}`} />
                                            {s.prestamos > 0.005 && <div className="text-[12px] text-content-subtle tabular-nums">préstamo {fmt(s.prestamos)}</div>}
                                        </td>
                                        <td className="text-right">
                                            <Money value={fmt(s.compras)} className={`text-[13px] ${s.compras > 0.005 ? "text-content dark:text-white" : "text-content-subtle"}`} />
                                            {!s.customer_id && <div className="text-[12px] text-content-subtle">Sin ficha</div>}
                                        </td>
                                        <td className="text-right"><Money value={fmt(s.estimado)} className="text-[13px] font-semibold text-content dark:text-white" /></td>
                                        <td className="pr-4" onClick={stopRow}>
                                            <div className="flex items-center justify-end">
                                                {canPay && <RowCta onClick={() => onPay?.(s)}>Pagar</RowCta>}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Tarjetas (teléfono y tablet) */}
            <div className="lg:hidden px-4 py-3 space-y-2">
                {!data ? (
                    <div className="py-16 flex justify-center"><div className="w-5 h-5 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" /></div>
                ) : filas.length === 0 ? (
                    <div className="py-14 text-center px-6">
                        <div className="text-[14px] font-semibold text-content dark:text-white">Nadie en nómina todavía</div>
                        <div className="text-[13px] text-content-subtle mt-1">En la pestaña Personal crea a cada trabajador con su sueldo.</div>
                    </div>
                ) : filas.map(s => (
                    <div key={s.id} role="button" tabIndex={0} onClick={() => abrir(s)} onKeyDown={e => { if (e.key === "Enter") abrir(s); }}
                        style={s.vencido ? { boxShadow: `inset 3px 0 0 ${AMBAR}` } : undefined}
                        className="rounded-xl border border-border/70 dark:border-white/[0.06] bg-white dark:bg-white/[0.02] px-3.5 py-3 active:scale-[0.99] transition-transform">
                        <div className="flex items-center justify-between gap-3">
                            <span className="flex items-center gap-2 min-w-0">
                                <Codigo code={s.code} small />
                                <span className="text-[14px] font-semibold text-content dark:text-white truncate">{toNameCase(s.name)}</span>
                            </span>
                            <Money value={fmt(s.estimado)} className="text-[14px] font-semibold text-content dark:text-white shrink-0" />
                        </div>
                        <div className="mt-1.5 flex items-end justify-between gap-3">
                            <div className="min-w-0 text-[12px] text-content-subtle tabular-nums">
                                <div className={`truncate ${s.vencido ? "font-medium text-amber-700 dark:text-amber-400" : ""}`}>{periodoTexto(s.periodo.desde, s.periodo.hasta)}{s.vencido ? " · vencido" : ""}</div>
                                <div className="truncate">Sueldo {fmt(s.sueldo)}{s.adelantos + s.cuotas > 0.005 ? ` · descuenta ${fmt(s.adelantos + s.cuotas)}` : ""}</div>
                            </div>
                            {canPay && (
                                <button onClick={e => { e.stopPropagation(); onPay?.(s); }} className="btn-accent h-9 px-4 rounded-lg text-[13px] font-semibold shrink-0 active:scale-95">
                                    Pagar
                                </button>
                            )}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
