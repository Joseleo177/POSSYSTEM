import { useEffect, useState } from "react";
import Modal from "../ui/Modal";
import Money from "../ui/Money";
import StatusMark from "../ui/StatusMark";
import ConfirmModal from "../ui/ConfirmModal";
import { Button } from "../ui/Button";
import { useApp } from "../../context/AppContext";
import { api } from "../../services/api";
import { toNameCase, fmtDateShort, fmtDate } from "../../helpers";
import { RECIBO_STATUS, periodoTexto, useRef2 } from "./comun";

/**
 * Un recibo de nómina: lo que ganó, lo que se le descontó y el neto. PDF para firmar y, con
 * nomina.pay, anularlo entero.
 *   id – recibo a ver (null cerrado)
 */
export default function ReciboDetalleModal({ id, onClose, onChanged }) {
    const { notify, can, companyInfo, settings } = useApp();
    const { sym, fmt } = useRef2();
    const [r, setR] = useState(null);
    const [confirmar, setConfirmar] = useState(false);

    useEffect(() => {
        if (!id) { setR(null); return; }
        setR(null);
        api.nomina.recibo(id).then(x => setR(x.data)).catch(e => { notify(e.message, "err"); onClose?.(); });
    }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

    const pdf = async () => {
        try {
            const [{ reciboNominaAPdf }, entrega] = await Promise.all([import("../../helpers/reciboNominaPdf"), import("../../helpers/pdfDirecto")]);
            const blob = await reciboNominaAPdf(r, companyInfo, { simbolo: sym, color: settings?.brand_color });
            const nombre = entrega.nombreArchivo(`Recibo de pago ${r.id}`, r.persona);
            const telefono = window.matchMedia("(pointer: coarse)").matches;
            if (telefono && entrega.sePuedeCompartir(blob, nombre)) {
                try { await entrega.compartir(blob, nombre); } catch (e) { if (e?.name !== "AbortError") entrega.descargar(blob, nombre); }
            } else {
                entrega.descargar(blob, nombre);
            }
        } catch (e) { notify(e.message || "No se pudo armar el PDF", "err"); }
    };

    const anular = async () => {
        try {
            await api.nomina.anularRecibo(r.id);
            notify("Recibo anulado");
            setConfirmar(false);
            onChanged?.();
            onClose?.();
        } catch (e) { notify(e.message, "err"); }
    };

    const gana = r?.lineas.filter(l => l.suma) || [];
    const resta = r?.lineas.filter(l => !l.suma) || [];
    const enMoneda = r && r.currency_symbol && !r.currency_is_base && r.neto > 0 ? `${r.currency_symbol} ${(r.neto * (r.rate || 1)).toFixed(2)}` : null;

    return (
        <>
            <Modal open={!!id} onClose={onClose} title={r ? `Recibo N° ${r.id}` : "Recibo"} width={620}>
                {!r ? (
                    <div className="py-16 flex justify-center"><div className="w-5 h-5 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" /></div>
                ) : (
                    <div className="space-y-5">
                        <div className="flex items-center justify-between gap-3">
                            <StatusMark status={r.estado} map={RECIBO_STATUS} />
                            <span className="text-[12px] text-content-subtle">{fmtDate(r.created_at)}</span>
                        </div>

                        <div className="rounded-xl bg-surface-2 dark:bg-white/[0.03] border border-border/60 dark:border-white/[0.06] px-4 py-3 flex items-center justify-between gap-4">
                            <div className="min-w-0">
                                <p className="text-[12px] text-content-subtle">Trabajador</p>
                                <p className="text-[15px] font-semibold text-content dark:text-white truncate">{toNameCase(r.persona)} <span className="font-normal text-content-subtle">· {r.code}</span></p>
                                {r.cargo && <p className="text-[12px] text-content-subtle truncate">{r.cargo}</p>}
                            </div>
                            <div className="text-right shrink-0">
                                <p className="text-[12px] text-content-subtle">Neto pagado</p>
                                <Money value={fmt(r.neto)} className={`block text-[22px] font-bold tracking-tight leading-tight ${r.estado === "anulado" ? "text-content-subtle line-through" : "text-content dark:text-white"}`} />
                                {enMoneda && <p className="text-[12px] text-content-subtle tabular-nums">{enMoneda}</p>}
                            </div>
                        </div>

                        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-3 text-[13px]">
                            <Dato label="Período" value={periodoTexto(r.period_from, r.period_to)} />
                            <Dato label="Fecha del pago" value={fmtDateShort(r.paid_at)} />
                            <Dato label="Sale de" value={r.neto > 0.005 ? toNameCase(r.journal_name) || "—" : "Sin egreso"} />
                            <Dato label="Registró" value={toNameCase(r.employee_name) || "—"} />
                        </dl>

                        <div>
                            <p className="text-[13px] font-semibold text-content dark:text-white mb-1.5">Lo que ganó</p>
                            <div className="divide-y divide-border/60 dark:divide-white/[0.06]">
                                {gana.map(l => <Concepto key={l.id} l={l} fmt={fmt} />)}
                            </div>
                        </div>
                        {resta.length > 0 && (
                            <div>
                                <p className="text-[13px] font-semibold text-content dark:text-white mb-1.5">Lo que se le descontó</p>
                                <div className="divide-y divide-border/60 dark:divide-white/[0.06]">
                                    {resta.map(l => <Concepto key={l.id} l={l} fmt={fmt} resta />)}
                                </div>
                            </div>
                        )}
                        <div className="rounded-xl border border-border/70 dark:border-white/[0.08] px-3.5 py-3 space-y-1.5 text-[13px]">
                            <div className="flex justify-between gap-3"><span className="text-content-subtle">Ganó</span><Money value={fmt(r.ingresos)} className="font-medium text-content dark:text-white" /></div>
                            <div className="flex justify-between gap-3"><span className="text-content-subtle">Descuentos</span><Money value={r.descuentos > 0 ? `− ${fmt(r.descuentos)}` : fmt(0)} className="font-medium text-content dark:text-white" /></div>
                            <div className="pt-2 border-t border-border/60 dark:border-white/[0.06] flex justify-between gap-3"><span className="font-semibold text-content dark:text-white">Neto</span><Money value={fmt(r.neto)} className="font-semibold text-content dark:text-white" /></div>
                        </div>
                        {r.notas && <p className="text-[12px] text-content-subtle">Notas: {r.notas}</p>}
                        {r.estado === "anulado" && (
                            <p className="text-[12px] text-content-subtle">Anulado {r.anulado_at ? fmtDate(r.anulado_at) : ""}{r.anulado_por_name ? ` por ${toNameCase(r.anulado_por_name)}` : ""}.</p>
                        )}

                        <div className="flex flex-col-reverse sm:flex-row gap-2 pt-4 border-t border-border/60 dark:border-white/[0.06]">
                            {r.estado === "activo" && can("nomina.pay") && (
                                <button onClick={() => setConfirmar(true)} className="h-12 sm:h-10 px-4 rounded-lg text-[13px] font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 sm:mr-auto">
                                    Anular recibo
                                </button>
                            )}
                            <button onClick={onClose} className="btn-outline h-12 sm:h-10 px-5 rounded-lg text-[13px] font-medium sm:ml-auto">Cerrar</button>
                            <Button onClick={pdf} className="h-12 sm:h-10 px-5">PDF para firmar</Button>
                        </div>
                    </div>
                )}
            </Modal>
            <ConfirmModal isOpen={confirmar} title="Anular el recibo"
                message="Se anula su egreso, las compras que cruzó vuelven a deberse, los adelantos y la cuota vuelven a quedar por descontar, y las comisiones y propinas vuelven a deberse."
                confirmText="Anular recibo" onConfirm={anular} onCancel={() => setConfirmar(false)} />
        </>
    );
}

function Dato({ label, value }) {
    return (
        <div className="min-w-0">
            <dt className="text-[12px] text-content-subtle">{label}</dt>
            <dd className="text-content dark:text-white font-medium truncate">{value}</dd>
        </div>
    );
}

function Concepto({ l, fmt, resta }) {
    return (
        <div className="flex items-baseline justify-between gap-3 py-2">
            <span className="text-[13px] text-content dark:text-white truncate">{l.descripcion}</span>
            <Money value={`${resta ? "− " : ""}${fmt(l.monto)}`} className="text-[13px] font-medium text-content dark:text-white shrink-0" />
        </div>
    );
}
