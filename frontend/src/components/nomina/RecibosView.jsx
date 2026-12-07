import { useCallback, useEffect, useState } from "react";
import DateRangePicker from "../ui/DateRangePicker";
import Money from "../ui/Money";
import StatusMark from "../ui/StatusMark";
import { ledgerRow, LedgerSkeleton, LedgerEmpty } from "../ui/Ledger";
import { useApp } from "../../context/AppContext";
import { api } from "../../services/api";
import { todayISO, toNameCase, fmtDateShort } from "../../helpers";
import { Buscador, Codigo, RECIBO_STATUS, periodoTexto, useRef2 } from "./comun";

const COLS = 7;
const haceTresMeses = () => {
    const d = new Date(); d.setMonth(d.getMonth() - 3); d.setDate(1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
};

/** Los recibos de nómina pagados (y los anulados, tachados). Tocar uno abre su detalle y el PDF. */
export default function RecibosView({ version, onOpen }) {
    const { notify } = useApp();
    const { fmt } = useRef2();
    const [from, setFrom] = useState(haceTresMeses);
    const [to, setTo] = useState(todayISO);
    const [q, setQ] = useState("");
    const [rows, setRows] = useState(null);

    const cargar = useCallback(async () => {
        setRows(null);
        try { setRows((await api.nomina.recibos({ desde: from || "", hasta: to || "" })).data || []); }
        catch (e) { notify(e.message, "err"); setRows([]); }
    }, [from, to, notify]);
    useEffect(() => { cargar(); }, [cargar, version]);

    const term = q.trim().toLowerCase();
    const lista = (rows || []).filter(r => !term || [r.persona, r.code, String(r.id)].some(c => c && String(c).toLowerCase().includes(term)));
    const total = lista.filter(r => r.estado === "activo").reduce((t, r) => t + r.neto, 0);

    return (
        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto lg:overflow-hidden">
            <div className="px-4 pt-3 flex flex-col sm:flex-row sm:items-center gap-2">
                <Buscador value={q} onChange={setQ} placeholder="Buscar persona o N° de recibo…" />
                <DateRangePicker from={from} to={to} setFrom={setFrom} setTo={setTo} className="w-full sm:w-[260px]" />
                <p className="text-[12px] text-content-subtle sm:ml-auto tabular-nums">
                    {rows ? <>{lista.length} {lista.length === 1 ? "recibo" : "recibos"} · <span className="font-semibold text-content dark:text-white">{fmt(total)}</span> pagado</> : ""}
                </p>
            </div>

            <div className="hidden md:flex flex-1 min-h-0 flex-col py-3 px-4">
                <div className="card-premium overflow-auto flex-1">
                    <table className="table-ledger min-w-[820px]">
                        <thead className="sticky top-0 z-10">
                            <tr>
                                <th className="pl-4 w-[80px]">N°</th>
                                <th className="w-[110px]">Fecha</th>
                                <th>Persona</th>
                                <th className="w-[140px]">Período</th>
                                <th className="w-[170px]">Sale de</th>
                                <th className="w-[130px] text-right">Neto</th>
                                <th className="w-[110px] pr-4">Estado</th>
                            </tr>
                        </thead>
                        <tbody>
                            {!rows ? <LedgerSkeleton cols={COLS} rows={6} />
                                : lista.length === 0 ? <LedgerEmpty cols={COLS} title="Sin recibos en estas fechas" hint="Los pagos de nómina aparecen aquí con su PDF." />
                                : lista.map(r => (
                                    <tr key={r.id} {...ledgerRow(() => onOpen?.(r.id))} className={`ledger-row ${r.estado === "anulado" ? "opacity-60" : ""}`}>
                                        <td className="pl-4 text-[13px] font-semibold tabular-nums text-content dark:text-white">{r.id}</td>
                                        <td className="text-[13px] tabular-nums text-content dark:text-white">{fmtDateShort(r.paid_at)}</td>
                                        <td className="max-w-0">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <Codigo code={r.code} small />
                                                <span className="text-[13px] font-semibold text-content dark:text-white truncate">{toNameCase(r.persona)}</span>
                                            </div>
                                        </td>
                                        <td className="text-[13px] tabular-nums text-content-subtle">{periodoTexto(r.period_from, r.period_to)}</td>
                                        <td className="text-[12px] text-content-subtle truncate max-w-0">{r.neto > 0.005 ? toNameCase(r.journal_name) || "—" : "Sin egreso"}</td>
                                        <td className="text-right"><Money value={fmt(r.neto)} className={`text-[13px] font-semibold ${r.estado === "anulado" ? "line-through text-content-subtle" : "text-content dark:text-white"}`} /></td>
                                        <td className="pr-4"><StatusMark status={r.estado} map={RECIBO_STATUS} /></td>
                                    </tr>
                                ))}
                        </tbody>
                    </table>
                </div>
            </div>

            <div className="md:hidden px-4 py-3 space-y-2">
                {!rows ? (
                    <div className="py-16 flex justify-center"><div className="w-5 h-5 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" /></div>
                ) : lista.length === 0 ? (
                    <div className="py-14 text-center px-6">
                        <div className="text-[14px] font-semibold text-content dark:text-white">Sin recibos en estas fechas</div>
                        <div className="text-[13px] text-content-subtle mt-1">Los pagos de nómina aparecen aquí con su PDF.</div>
                    </div>
                ) : lista.map(r => (
                    <div key={r.id} role="button" tabIndex={0} onClick={() => onOpen?.(r.id)} onKeyDown={e => { if (e.key === "Enter") onOpen?.(r.id); }}
                        className={`rounded-xl border border-border/70 dark:border-white/[0.06] bg-white dark:bg-white/[0.02] px-3.5 py-3 active:scale-[0.99] transition-transform ${r.estado === "anulado" ? "opacity-60" : ""}`}>
                        <div className="flex items-center justify-between gap-3">
                            <span className="text-[14px] font-semibold text-content dark:text-white truncate">N° {r.id} · {toNameCase(r.persona)}</span>
                            <Money value={fmt(r.neto)} className={`text-[14px] font-semibold shrink-0 ${r.estado === "anulado" ? "line-through text-content-subtle" : "text-content dark:text-white"}`} />
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-3 text-[12px] text-content-subtle">
                            <span className="truncate tabular-nums">{fmtDateShort(r.paid_at)} · {periodoTexto(r.period_from, r.period_to)}</span>
                            <StatusMark status={r.estado} map={RECIBO_STATUS} />
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
