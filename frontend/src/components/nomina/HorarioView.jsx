import { useEffect, useState } from "react";
import { useApp } from "../../context/AppContext";
import { api } from "../../services/api";
import { toNameCase } from "../../helpers";
import { Codigo, DIAS, hora, horasSemana, fmtHoras, hoyClave } from "./comun";

/**
 * Horario de la semana: quién trabaja cada día y en qué turno. Solo de referencia: el sistema
 * no marca entrada ni salida. Se edita en la ficha de cada persona.
 */
export default function HorarioView({ version, onEdit }) {
    const { notify } = useApp();
    const [rows, setRows] = useState(null);
    const hoy = hoyClave();

    useEffect(() => {
        setRows(null);
        api.nomina.personal(false).then(r => setRows((r.data || []).filter(s => s.en_nomina))).catch(e => { notify(e.message, "err"); setRows([]); });
    }, [version, notify]);

    const lista = rows || [];
    const hoyTrabajan = lista.filter(s => s.horario?.[hoy]).sort((a, b) => a.horario[hoy].desde.localeCompare(b.horario[hoy].desde));
    const diaHoy = DIAS.find(d => d.key === hoy);

    if (rows && !lista.length) {
        return (
            <div className="flex-1 flex items-center justify-center px-6 py-16 text-center">
                <div>
                    <div className="w-11 h-11 mx-auto mb-3 rounded-xl bg-surface-3 dark:bg-white/[0.06] flex items-center justify-center text-content-subtle">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                    </div>
                    <div className="text-[14px] font-semibold text-content dark:text-white">Nadie en nómina todavía</div>
                    <div className="text-[13px] text-content-subtle mt-1">El horario de cada persona se pone en su ficha, en la pestaña Personal.</div>
                </div>
            </div>
        );
    }

    return (
        <div className="flex-1 min-h-0 flex flex-col overflow-y-auto lg:overflow-hidden">
            {/* Hoy */}
            <div className="px-4 pt-3">
                <div className="rounded-2xl border border-border/60 dark:border-white/[0.06] bg-white dark:bg-white/[0.04] shadow-card dark:shadow-none px-4 py-3">
                    <div className="flex items-baseline justify-between gap-3">
                        <p className="text-[14px] font-semibold text-content dark:text-white">Hoy, {diaHoy?.largo.toLowerCase()}</p>
                        <p className="text-[12px] text-content-subtle tabular-nums">{rows ? `${hoyTrabajan.length} de ${lista.length} trabajan` : ""}</p>
                    </div>
                    {rows && (
                        hoyTrabajan.length ? (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                                {hoyTrabajan.map(s => (
                                    <span key={s.id} className="inline-flex items-center gap-1.5 h-8 pl-1 pr-3 rounded-full bg-surface-2 dark:bg-white/[0.05] text-[12px]">
                                        <Codigo code={s.code} small />
                                        <span className="font-medium text-content dark:text-white">{toNameCase(s.name).split(" ")[0]}</span>
                                        <span className="text-content-subtle tabular-nums">{hora(s.horario[hoy].desde)}–{hora(s.horario[hoy].hasta)}</span>
                                    </span>
                                ))}
                            </div>
                        ) : <p className="text-[13px] text-content-subtle mt-1">Nadie tiene turno hoy.</p>
                    )}
                </div>
            </div>

            {/* Semana (escritorio y tablet) */}
            <div className="hidden md:flex flex-1 min-h-0 flex-col py-3 px-4">
                <div className="card-premium overflow-auto flex-1">
                    <table className="table-ledger min-w-[900px]">
                        <thead className="sticky top-0 z-10">
                            <tr>
                                <th className="pl-4">Persona</th>
                                {DIAS.map(d => (
                                    <th key={d.key} className={`w-[100px] text-center ${d.key === hoy ? "!text-content dark:!text-white" : ""}`}>{d.corto}{d.key === hoy ? " · hoy" : ""}</th>
                                ))}
                                <th className="w-[80px] text-right pr-4">Semana</th>
                            </tr>
                        </thead>
                        <tbody>
                            {!rows ? (
                                <tr><td colSpan={9} className="py-16 text-center"><div className="w-5 h-5 mx-auto border-2 border-brand-500 border-t-transparent rounded-full animate-spin" /></td></tr>
                            ) : lista.map(s => (
                                <tr key={s.id} className={onEdit ? "ledger-row" : ""} onClick={onEdit ? () => onEdit(s) : undefined}>
                                    <td className="pl-4 max-w-0">
                                        <div className="flex items-center gap-3 min-w-0">
                                            <Codigo code={s.code} />
                                            <div className="min-w-0">
                                                <div className="text-[13px] font-semibold text-content dark:text-white truncate">{toNameCase(s.name)}</div>
                                                <div className="text-[12px] text-content-subtle truncate">{s.cargo || "Sin cargo"}</div>
                                            </div>
                                        </div>
                                    </td>
                                    {DIAS.map(d => {
                                        const t = s.horario?.[d.key];
                                        return (
                                            <td key={d.key} className={`text-center ${d.key === hoy ? "bg-surface-2/60 dark:bg-white/[0.03]" : ""}`}>
                                                {t ? (
                                                    <span className="inline-block text-[12px] font-medium tabular-nums text-content dark:text-white leading-tight">
                                                        {hora(t.desde)}<br /><span className="text-content-subtle">{hora(t.hasta)}</span>
                                                    </span>
                                                ) : <span className="text-[12px] text-content-subtle/70">Libre</span>}
                                            </td>
                                        );
                                    })}
                                    <td className="text-right pr-4 text-[13px] font-semibold tabular-nums text-content dark:text-white">{fmtHoras(horasSemana(s.horario))}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Semana (teléfono): una tarjeta por persona con sus días */}
            <div className="md:hidden px-4 py-3 space-y-2">
                {lista.map(s => (
                    <div key={s.id} role="button" tabIndex={0} onClick={() => onEdit?.(s)} onKeyDown={e => { if (e.key === "Enter") onEdit?.(s); }}
                        className="rounded-xl border border-border/70 dark:border-white/[0.06] bg-white dark:bg-white/[0.02] px-3.5 py-3">
                        <div className="flex items-center justify-between gap-3">
                            <span className="flex items-center gap-2 min-w-0">
                                <Codigo code={s.code} small />
                                <span className="text-[14px] font-semibold text-content dark:text-white truncate">{toNameCase(s.name)}</span>
                            </span>
                            <span className="text-[12px] text-content-subtle tabular-nums shrink-0">{fmtHoras(horasSemana(s.horario))} / semana</span>
                        </div>
                        <div className="mt-2 grid grid-cols-7 gap-1">
                            {DIAS.map(d => {
                                const t = s.horario?.[d.key];
                                return (
                                    <div key={d.key} className={`rounded-lg py-1.5 text-center ${t ? "bg-surface-2 dark:bg-white/[0.05]" : ""} ${d.key === hoy ? "ring-1 ring-content-subtle/40" : ""}`}>
                                        <div className={`text-[11px] font-semibold ${t ? "text-content dark:text-white" : "text-content-subtle/60"}`}>{d.corto}</div>
                                        <div className="text-[10px] tabular-nums text-content-subtle leading-tight">{t ? <>{hora(t.desde)}<br />{hora(t.hasta)}</> : "—"}</div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
