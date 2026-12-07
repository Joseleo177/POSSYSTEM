import { useEffect, useState } from "react";
import Segmented from "../ui/Segmented";
import Money from "../ui/Money";
import StatusMark from "../ui/StatusMark";
import ConfirmModal from "../ui/ConfirmModal";
import { stopRow, LedgerSkeleton, LedgerEmpty, RowIcon } from "../ui/Ledger";
import { useApp } from "../../context/AppContext";
import { api } from "../../services/api";
import { toNameCase, fmtDateShort } from "../../helpers";
import { Buscador, Codigo, ANTICIPO_STATUS, useRef2 } from "./comun";

const COLS = 8;
const estadoDe = (a) => (a.estado === "anulado" ? "anulado" : a.saldo > 0.005 ? "pendiente" : "saldado");

/**
 * Adelantos y préstamos: lo que se le dio a cada persona y lo que falta por descontarle. Se
 * descuentan al pagarle (Por pagar). Anular uno ya descontado pide anular antes ese recibo.
 */
export default function AnticiposView({ version, onChanged }) {
    const { notify, can } = useApp();
    const { fmt } = useRef2();
    const [rows, setRows] = useState(null);
    const [q, setQ] = useState("");
    const [filtro, setFiltro] = useState("pendientes");
    const [anulando, setAnulando] = useState(null);
    const canPay = can("nomina.pay");

    useEffect(() => {
        setRows(null);
        api.nomina.anticipos().then(r => setRows(r.data || [])).catch(e => { notify(e.message, "err"); setRows([]); });
    }, [version, notify]);

    const term = q.trim().toLowerCase();
    const todos = rows || [];
    const pendientes = todos.filter(a => estadoDe(a) === "pendiente");
    const lista = (filtro === "pendientes" ? pendientes : todos)
        .filter(a => !term || [a.persona, a.code, a.notas].some(c => c && String(c).toLowerCase().includes(term)));
    const falta = pendientes.reduce((t, a) => t + a.saldo, 0);

    const anular = async () => {
        try {
            await api.nomina.anularAnticipo(anulando.id);
            notify(`${anulando.tipo === "prestamo" ? "Préstamo" : "Adelanto"} anulado`);
            setAnulando(null);
            onChanged?.();
        } catch (e) { notify(e.message, "err"); }
    };

    const tipo = (a) => (a.tipo === "prestamo" ? "Préstamo" : "Adelanto");

    return (
        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto lg:overflow-hidden">
            <div className="px-4 pt-3 flex flex-col sm:flex-row sm:items-center gap-2">
                <Buscador value={q} onChange={setQ} placeholder="Buscar persona o nota…" />
                <Segmented value={filtro} onChange={setFiltro}
                    options={[{ key: "pendientes", label: "Por descontar", count: rows ? pendientes.length : null }, { key: "todos", label: "Todos", count: rows ? todos.length : null }]} />
                <p className="text-[12px] text-content-subtle sm:ml-auto tabular-nums">{rows ? <>Falta por descontar <span className="font-semibold text-content dark:text-white">{fmt(falta)}</span></> : ""}</p>
            </div>

            <div className="hidden md:flex flex-1 min-h-0 flex-col py-3 px-4">
                <div className="card-premium overflow-auto flex-1">
                    <table className="table-ledger min-w-[900px]">
                        <thead className="sticky top-0 z-10">
                            <tr>
                                <th className="pl-4 w-[100px]">Fecha</th>
                                <th>Persona</th>
                                <th className="w-[110px]">Tipo</th>
                                <th className="w-[120px] text-right">Monto</th>
                                <th className="w-[120px] text-right">Cuota</th>
                                <th className="w-[130px] text-right">Falta</th>
                                <th className="w-[130px]">Estado</th>
                                <th className="w-[60px] pr-4" />
                            </tr>
                        </thead>
                        <tbody>
                            {!rows ? <LedgerSkeleton cols={COLS} rows={5} />
                                : lista.length === 0 ? (
                                    <LedgerEmpty cols={COLS} title={filtro === "pendientes" ? "Nada por descontar" : "Sin adelantos ni préstamos"}
                                        hint="Regístralos con «Adelanto o préstamo»: salen de la caja y se descuentan al pagar." />
                                ) : lista.map(a => (
                                    <tr key={a.id} className={a.estado === "anulado" ? "opacity-60" : ""}>
                                        <td className="pl-4 text-[13px] tabular-nums text-content dark:text-white">{fmtDateShort(a.fecha)}</td>
                                        <td className="max-w-0">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <Codigo code={a.code} small />
                                                <div className="min-w-0">
                                                    <div className="text-[13px] font-semibold text-content dark:text-white truncate">{toNameCase(a.persona)}</div>
                                                    <div className="text-[12px] text-content-subtle truncate">{[toNameCase(a.journal_name), a.notas].filter(Boolean).join(" · ") || "—"}</div>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="text-[13px] text-content dark:text-white">{tipo(a)}</td>
                                        <td className="text-right"><Money value={fmt(a.monto)} className="text-[13px] text-content dark:text-white" /></td>
                                        <td className="text-right text-[13px] tabular-nums text-content-subtle">{a.tipo === "prestamo" ? fmt(a.cuota) : "—"}</td>
                                        <td className="text-right"><Money value={fmt(a.saldo)} className={`text-[13px] font-semibold ${a.saldo > 0.005 ? "text-content dark:text-white" : "text-content-subtle"}`} /></td>
                                        <td><StatusMark status={estadoDe(a)} map={ANTICIPO_STATUS} /></td>
                                        <td className="pr-4" onClick={stopRow}>
                                            <div className="flex items-center justify-end">
                                                {canPay && a.estado === "activo" && <RowIcon icon="ban" tone="danger" title="Anular" onClick={() => setAnulando(a)} />}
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
                        <div className="text-[14px] font-semibold text-content dark:text-white">{filtro === "pendientes" ? "Nada por descontar" : "Sin adelantos ni préstamos"}</div>
                        <div className="text-[13px] text-content-subtle mt-1">Salen de la caja y se descuentan al pagar.</div>
                    </div>
                ) : lista.map(a => (
                    <div key={a.id} className={`rounded-xl border border-border/70 dark:border-white/[0.06] bg-white dark:bg-white/[0.02] px-3.5 py-3 ${a.estado === "anulado" ? "opacity-60" : ""}`}>
                        <div className="flex items-center justify-between gap-3">
                            <span className="text-[14px] font-semibold text-content dark:text-white truncate">{tipo(a)} · {toNameCase(a.persona)}</span>
                            <Money value={fmt(a.monto)} className="text-[14px] font-semibold text-content dark:text-white shrink-0" />
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-3 text-[12px] text-content-subtle">
                            <span className="truncate tabular-nums">{fmtDateShort(a.fecha)} · falta {fmt(a.saldo)}</span>
                            <span className="flex items-center gap-2 shrink-0">
                                <StatusMark status={estadoDe(a)} map={ANTICIPO_STATUS} />
                                {canPay && a.estado === "activo" && <RowIcon icon="ban" tone="danger" title="Anular" onClick={() => setAnulando(a)} />}
                            </span>
                        </div>
                    </div>
                ))}
            </div>

            <ConfirmModal isOpen={!!anulando} title={`Anular ${anulando?.tipo === "prestamo" ? "el préstamo" : "el adelanto"}`}
                message={`Se anula su egreso de ${anulando ? fmt(anulando.monto) : ""} y deja de descontarse. Si ya se descontó en un recibo, primero hay que anular ese recibo.`}
                confirmText="Anular" onConfirm={anular} onCancel={() => setAnulando(null)} />
        </div>
    );
}
