import { useEffect, useState } from "react";
import Segmented from "../ui/Segmented";
import Money from "../ui/Money";
import { ledgerRow, stopRow, LedgerSkeleton, LedgerEmpty, RowIcon } from "../ui/Ledger";
import { useApp } from "../../context/AppContext";
import { api } from "../../services/api";
import { toNameCase } from "../../helpers";
import { Buscador, Codigo, porPeriodo, resumenHorario, useRef2 } from "./comun";

const COLS = 6;

/**
 * Personal de Nómina: la misma lista de Comisiones y Propinas. "En nómina" son los que cobran
 * sueldo; los demás (un vendedor por comisión, un extra de fin de semana) quedan en "Todos".
 */
export default function PersonalView({ version, onEdit, onNew }) {
    const { notify } = useApp();
    const { fmt } = useRef2();
    const [rows, setRows] = useState(null);
    const [q, setQ] = useState("");
    const [filtro, setFiltro] = useState("nomina");

    useEffect(() => {
        setRows(null);
        api.nomina.personal(true).then(r => setRows(r.data || [])).catch(e => { notify(e.message, "err"); setRows([]); });
    }, [version, notify]);

    const term = q.trim().toLowerCase();
    const todos = rows || [];
    const enNomina = todos.filter(s => s.en_nomina);
    const lista = (filtro === "nomina" ? enNomina : todos)
        .filter(s => !term || [s.name, s.code, s.doc_id, s.cargo].some(c => c && String(c).toLowerCase().includes(term)));

    const sueldo = (s) => (s.en_nomina ? `${fmt(s.sueldo)} por ${porPeriodo(s.frecuencia)}` : null);

    return (
        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto lg:overflow-hidden">
            <div className="px-4 pt-3 flex flex-col sm:flex-row sm:items-center gap-2">
                <Buscador value={q} onChange={setQ} placeholder="Buscar persona, código o cargo…" />
                <Segmented value={filtro} onChange={setFiltro}
                    options={[{ key: "nomina", label: "En nómina", count: rows ? enNomina.length : null }, { key: "todos", label: "Todos", count: rows ? todos.length : null }]} />
            </div>

            <div className="hidden md:flex flex-1 min-h-0 flex-col py-3 px-4">
                <div className="card-premium overflow-auto flex-1">
                    <table className="table-ledger min-w-[820px]">
                        <thead className="sticky top-0 z-10">
                            <tr>
                                <th className="pl-4">Persona</th>
                                <th className="w-[200px] text-right">Sueldo</th>
                                <th className="w-[280px]">Horario</th>
                                <th className="w-[190px]">Compras a crédito</th>
                                <th className="w-[90px]">Estado</th>
                                <th className="w-[60px] pr-4" />
                            </tr>
                        </thead>
                        <tbody>
                            {!rows ? <LedgerSkeleton cols={COLS} rows={5} />
                                : lista.length === 0 ? (
                                    <LedgerEmpty cols={COLS} title={filtro === "nomina" ? "Nadie en nómina todavía" : "Sin personal"}
                                        hint={filtro === "nomina" ? "Crea una persona o abre una de «Todos» y ponle su sueldo." : "Crea la primera con «Nueva persona»."} />
                                ) : lista.map(s => (
                                    <tr key={s.id} {...ledgerRow(onEdit ? () => onEdit(s) : undefined)} className={`${onEdit ? "ledger-row" : ""} ${s.active ? "" : "opacity-60"}`}>
                                        <td className="pl-4 max-w-0">
                                            <div className="flex items-center gap-3 min-w-0">
                                                <Codigo code={s.code} />
                                                <div className="min-w-0">
                                                    <div className="text-[13px] font-semibold text-content dark:text-white truncate">{toNameCase(s.name)}</div>
                                                    <div className="text-[12px] text-content-subtle truncate">{[s.cargo, s.doc_id].filter(Boolean).join(" · ") || "Sin cargo"}</div>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="text-right">
                                            {s.en_nomina
                                                ? <Money value={sueldo(s)} className="text-[13px] font-semibold text-content dark:text-white" />
                                                : <span className="text-[12px] text-content-subtle">Sin sueldo</span>}
                                        </td>
                                        <td className="text-[12px] text-content-subtle truncate max-w-0">{resumenHorario(s.horario) || "Sin horario"}</td>
                                        <td className="text-[12px] truncate max-w-0">
                                            {s.customer_id ? <span className="text-content dark:text-white">{toNameCase(s.customer_name)}</span> : <span className="text-content-subtle">Sin ficha de cliente</span>}
                                        </td>
                                        <td className="text-[12px] text-content-subtle">{s.active ? "Activo" : "Inactivo"}</td>
                                        <td className="pr-4" onClick={stopRow}>
                                            <div className="flex items-center justify-end">
                                                {onEdit && <RowIcon icon="edit" title="Editar ficha" onClick={() => onEdit(s)} />}
                                            </div>
                                        </td>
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
                        <div className="text-[14px] font-semibold text-content dark:text-white">{filtro === "nomina" ? "Nadie en nómina todavía" : "Sin personal"}</div>
                        <div className="text-[13px] text-content-subtle mt-1">Crea una persona y ponle su sueldo y horario.</div>
                        {onNew && <button onClick={onNew} className="btn-outline h-12 px-5 rounded-lg text-[13px] font-medium mt-4">Nueva persona</button>}
                    </div>
                ) : lista.map(s => (
                    <div key={s.id} role="button" tabIndex={0} onClick={() => onEdit?.(s)} onKeyDown={e => { if (e.key === "Enter") onEdit?.(s); }}
                        className={`rounded-xl border border-border/70 dark:border-white/[0.06] bg-white dark:bg-white/[0.02] px-3.5 py-3 active:scale-[0.99] transition-transform ${s.active ? "" : "opacity-60"}`}>
                        <div className="flex items-center justify-between gap-3">
                            <span className="flex items-center gap-2 min-w-0">
                                <Codigo code={s.code} small />
                                <span className="text-[14px] font-semibold text-content dark:text-white truncate">{toNameCase(s.name)}</span>
                            </span>
                            {s.en_nomina && <Money value={fmt(s.sueldo)} className="text-[14px] font-semibold text-content dark:text-white shrink-0" />}
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-3 text-[12px] text-content-subtle">
                            <span className="truncate">{resumenHorario(s.horario) || s.cargo || "Sin horario"}</span>
                            <span className="shrink-0">{s.en_nomina ? `por ${porPeriodo(s.frecuencia)}` : "Sin sueldo"}</span>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
