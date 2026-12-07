import { useEffect, useState } from "react";
import { Spinner } from "../ui/Spinner";
import Modal from "../ui/Modal";
import DatePicker from "../ui/DatePicker";
import CustomSelect from "../ui/CustomSelect";
import Segmented from "../ui/Segmented";
import JournalPickerButton from "../cobro/JournalPickerButton";
import RateField, { resolveRate } from "../ui/RateField";
import { useApp } from "../../context/AppContext";
import { api } from "../../services/api";
import { todayISO, journalsForWarehouse, toNameCase } from "../../helpers";
import { INPUT, Field, MontoInput, num, r2, useRef2 } from "./comun";

/**
 * Dar un adelanto o un préstamo: sale de una caja o banco como egreso y queda por descontar en
 * los próximos pagos. El adelanto se descuenta entero en el siguiente; el préstamo, por cuotas.
 *   abierto – null cerrado · { seller_id? } abierto (con la persona ya elegida o no)
 */
export default function AnticipoModal({ abierto, onClose, onSaved }) {
    const { notify, baseCurrency, activeCurrencies, outflowJournals: todas, sucursalActual, sucursales = [] } = useApp();
    const { sym, fmt } = useRef2();
    const [personas, setPersonas] = useState(null);
    const [f, setF] = useState(null);
    const [loading, setLoading] = useState(false);
    const vendedoras = sucursales.filter(w => w.sells !== false);

    useEffect(() => {
        if (!abierto) return;
        setF({
            seller_id: abierto.seller_id ? String(abierto.seller_id) : "", tipo: "adelanto", monto: "", cuota: "",
            fecha: todayISO(), journal: "", method: "", currency: "", rate: "", reference: "", notes: "",
            warehouseId: sucursalActual?.sells !== false && sucursalActual?.id ? sucursalActual.id : vendedoras[0]?.id ?? null,
        });
        if (!personas) api.nomina.personal(false).then(r => setPersonas((r.data || []).filter(s => s.en_nomina))).catch(() => setPersonas([]));
    }, [abierto]); // eslint-disable-line react-hooks/exhaustive-deps

    const set = (k, v) => setF(p => ({ ...p, [k]: v }));
    const outflowJournals = journalsForWarehouse(todas, f?.warehouseId);
    const payCur = activeCurrencies.find(c => c.id === parseInt(f?.currency));
    const payCurRate = (!payCur || payCur.is_base) ? 1 : parseFloat(payCur.exchange_rate || 1);
    const payRate = (!payCur || payCur.is_base) ? 1 : resolveRate(f?.rate, payCurRate);
    const isCash = outflowJournals.find(j => j.id === f?.journal)?.type === "efectivo";

    const monto = num(f?.monto);
    const cuota = f?.tipo === "prestamo" ? (f.cuota === "" ? monto : num(f.cuota)) : 0;
    const cuotas = cuota > 0 ? Math.ceil(r2(monto / cuota)) : 0;
    const error = f?.tipo === "prestamo" && cuota > monto + 0.005 ? "La cuota no puede pasar del monto del préstamo" : null;
    const canSubmit = f && !loading && f.seller_id && monto > 0 && f.journal && f.warehouseId && f.fecha && !error;

    const submit = async () => {
        setLoading(true);
        try {
            await api.nomina.crearAnticipo({
                seller_id: parseInt(f.seller_id), tipo: f.tipo, monto, cuota: f.tipo === "prestamo" ? cuota : null,
                date: f.fecha, payment_journal_id: parseInt(f.journal), payment_method: f.method || null,
                currency_id: payCur?.id || null, exchange_rate: payRate, warehouse_id: f.warehouseId,
                reference: f.reference.trim() || null, notes: f.notes.trim() || null,
            });
            notify(f.tipo === "prestamo" ? "Préstamo registrado" : "Adelanto registrado");
            onSaved?.();
        } catch (e) { notify(e.message, "err"); }
        setLoading(false);
    };

    return (
        <Modal open={!!abierto} onClose={loading ? () => {} : onClose} title="Adelanto o préstamo" width={620}>
            {!f ? null : (
                <div className="space-y-4">
                    <Field label="A quién">
                        <CustomSelect value={f.seller_id} onChange={v => set("seller_id", v)} className="w-full" boxClassName="rounded-lg"
                            placeholder={personas ? "Elegir persona…" : "Cargando…"}
                            options={(personas || []).map(s => ({ value: String(s.id), label: `${s.code} · ${toNameCase(s.name)}` }))} />
                    </Field>
                    <Field label="Qué es">
                        <Segmented value={f.tipo} onChange={k => set("tipo", k)}
                            options={[{ key: "adelanto", label: "Adelanto" }, { key: "prestamo", label: "Préstamo" }]} />
                        <p className="text-[12px] text-content-subtle mt-1">
                            {f.tipo === "prestamo" ? "Se descuenta por cuotas en los próximos pagos." : "Se descuenta entero en el próximo pago."}
                        </p>
                    </Field>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Field label="Monto" hint="En moneda base">
                            <MontoInput sym={sym} value={f.monto} onChange={v => set("monto", v)} data-autofocus="" />
                        </Field>
                        {f.tipo === "prestamo" ? (
                            <Field label="Cuota por pago" hint={cuotas > 1 ? `${cuotas} pagos` : "Opcional"}>
                                <MontoInput sym={sym} value={f.cuota} onChange={v => set("cuota", v)} placeholder={monto ? monto.toFixed(2) : "0.00"} />
                            </Field>
                        ) : (
                            <Field label="Fecha">
                                <DatePicker value={f.fecha} onChange={v => set("fecha", v)} clearable={false} className="w-full" />
                            </Field>
                        )}
                    </div>
                    {error && <p className="text-[12px] font-medium text-red-600 dark:text-red-400 -mt-2">{error}</p>}
                    {f.tipo === "prestamo" && (
                        <Field label="Fecha">
                            <DatePicker value={f.fecha} onChange={v => set("fecha", v)} clearable={false} className="w-full" />
                        </Field>
                    )}

                    <div className="pt-4 border-t border-border/60 dark:border-white/[0.06] space-y-4">
                        {vendedoras.length > 1 && (
                            <Field label="Sucursal del egreso">
                                <CustomSelect value={f.warehouseId ? String(f.warehouseId) : ""}
                                    onChange={v => setF(p => ({ ...p, warehouseId: parseInt(v), journal: "", method: "", currency: "" }))}
                                    options={vendedoras.map(w => ({ value: String(w.id), label: toNameCase(w.name) }))} className="w-full" boxClassName="rounded-lg" />
                            </Field>
                        )}
                        <Field label="De qué caja sale">
                            <JournalPickerButton value={f.journal} journals={outflowJournals} outflowOnly placeholder="Elegir caja o banco…" boxClassName="rounded-lg"
                                methodPrompt={{ tag: "Nómina", title: "¿De qué caja sale el dinero?" }}
                                onSelect={(j) => setF(p => ({ ...p, journal: j.id, method: j.payment_method || "", currency: j.currency_id || baseCurrency?.id || "", rate: "" }))} />
                        </Field>
                        {payCur && !payCur.is_base && (
                            <Field label="Tasa de cambio">
                                <RateField value={f.rate} configuredRate={payCurRate} currency={payCur} onChange={v => set("rate", v)} />
                                {monto > 0 && <p className="text-[12px] text-content-subtle tabular-nums mt-1">Sale de la caja: {payCur.symbol} {(monto * payRate).toFixed(2)}</p>}
                            </Field>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {!isCash && f.journal && (
                                <Field label="N° de referencia" hint="Opcional">
                                    <input type="text" autoComplete="off" value={f.reference} onChange={e => set("reference", e.target.value)} placeholder="Ej: 000123456" className={INPUT} />
                                </Field>
                            )}
                            <Field label="Notas" hint="Opcional">
                                <input type="text" autoComplete="off" value={f.notes} onChange={e => set("notes", e.target.value)} placeholder="Ej: para medicinas" className={INPUT} />
                            </Field>
                        </div>
                    </div>

                    <div className="flex flex-col-reverse sm:flex-row gap-2 pt-4 border-t border-border/60 dark:border-white/[0.06]">
                        <button onClick={onClose} disabled={loading} className="btn-outline h-12 sm:h-11 px-5 rounded-lg text-[13px] font-medium">Cancelar</button>
                        <button onClick={submit} disabled={!canSubmit}
                            className="btn-accent sm:flex-1 h-12 sm:h-11 rounded-lg text-[14px] font-semibold active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 tabular-nums">
                            {loading && <Spinner />}
                            {loading ? "Registrando…" : monto > 0 ? `Dar ${f.tipo === "prestamo" ? "préstamo" : "adelanto"} de ${fmt(monto)}` : f.tipo === "prestamo" ? "Dar préstamo" : "Dar adelanto"}
                        </button>
                    </div>
                </div>
            )}
        </Modal>
    );
}
