import { useEffect, useMemo, useState } from "react";
import { Spinner } from "../ui/Spinner";
import Modal from "../ui/Modal";
import DatePicker from "../ui/DatePicker";
import CustomSelect from "../ui/CustomSelect";
import Check from "../ui/Check";
import Money from "../ui/Money";
import JournalPickerButton from "../cobro/JournalPickerButton";
import RateField, { resolveRate } from "../ui/RateField";
import { useApp } from "../../context/AppContext";
import { api } from "../../services/api";
import { todayISO, journalsForWarehouse, toNameCase, fmtDateShort } from "../../helpers";
import { INPUT, Field, MontoInput, Agregar, Quitar, num, r2, porPeriodo, useRef2 } from "./comun";

let sec = 0;
const nuevaLinea = () => ({ id: ++sec, descripcion: "", monto: "" });

/**
 * Pagar el período a una persona. Todo viene sugerido y se cambia aquí:
 *   suma   sueldo, bonos, comisiones y propinas pendientes
 *   resta  adelantos, la cuota del préstamo, las compras que se marquen y otros descuentos
 * El neto sale como un egreso "Nómina" de la caja o banco elegido. Si queda en 0 (todo se
 * cruzó) no sale dinero y no hace falta caja.
 *   persona – fila de Por pagar o de Personal ({ id, name, code }); null cerrado
 */
export default function ReciboModal({ persona, onClose, onPaid }) {
    const { notify, baseCurrency, activeCurrencies, outflowJournals: todas, sucursalActual, sucursales = [] } = useApp();
    const { sym, fmt } = useRef2();
    const [data, setData] = useState(null);
    const [f, setF] = useState(null);
    const [loading, setLoading] = useState(false);
    const vendedoras = sucursales.filter(w => w.sells !== false);

    useEffect(() => {
        if (!persona) { setData(null); setF(null); return; }
        let vivo = true;
        setData(null); setF(null);
        api.nomina.prepago(persona.id).then(r => {
            if (!vivo) return;
            const d = r.data;
            setData(d);
            setF({
                desde: d.periodo.desde, hasta: d.periodo.hasta, fecha: todayISO(),
                sueldo: d.sueldo ? d.sueldo.toFixed(2) : "",
                comOn: d.comision > 0.005, com: d.comision.toFixed(2),
                propOn: d.propina > 0.005, prop: d.propina.toFixed(2),
                bonos: [], descuentos: [],
                ants: Object.fromEntries(d.anticipos.map(a => [a.id, { on: true, monto: a.sugerido.toFixed(2) }])),
                compras: Object.fromEntries(d.compras.map(c => [c.id, { on: false, monto: c.saldo.toFixed(2) }])),
                warehouseId: sucursalActual?.sells !== false && sucursalActual?.id ? sucursalActual.id : (d.persona.warehouse_id || vendedoras[0]?.id || null),
                journal: "", method: "", currency: "", rate: "", reference: "", notes: "",
            });
        }).catch(e => { notify(e.message, "err"); onClose?.(); });
        return () => { vivo = false; };
    }, [persona]); // eslint-disable-line react-hooks/exhaustive-deps

    const set = (k, v) => setF(p => ({ ...p, [k]: v }));
    const setIn = (grupo, id, patch) => setF(p => ({ ...p, [grupo]: { ...p[grupo], [id]: { ...p[grupo][id], ...patch } } }));
    const setLinea = (grupo, id, patch) => setF(p => ({ ...p, [grupo]: p[grupo].map(l => (l.id === id ? { ...l, ...patch } : l)) }));

    // ── Cuentas ──
    const cuentas = useMemo(() => {
        if (!f || !data) return null;
        const bonos = f.bonos.filter(b => num(b.monto) > 0);
        const descuentos = f.descuentos.filter(d => num(d.monto) > 0);
        const ants = data.anticipos.filter(a => f.ants[a.id]?.on && num(f.ants[a.id].monto) > 0);
        const compras = data.compras.filter(c => f.compras[c.id]?.on && num(f.compras[c.id].monto) > 0);
        const com = f.comOn ? num(f.com) : 0, prop = f.propOn ? num(f.prop) : 0;
        const ingresos = r2(num(f.sueldo) + com + prop + bonos.reduce((t, b) => t + num(b.monto), 0));
        const restan = r2(ants.reduce((t, a) => t + num(f.ants[a.id].monto), 0)
            + compras.reduce((t, c) => t + num(f.compras[c.id].monto), 0)
            + descuentos.reduce((t, d) => t + num(d.monto), 0));
        const errores = [];
        if (com > data.comision + 0.01) errores.push(`Las comisiones pasan de lo que se le debe (${fmt(data.comision)})`);
        if (prop > data.propina + 0.01) errores.push(`Las propinas pasan de lo que se le debe (${fmt(data.propina)})`);
        for (const a of ants) if (num(f.ants[a.id].monto) > a.saldo + 0.01) errores.push(`Del ${a.tipo === "prestamo" ? "préstamo" : "adelanto"} del ${fmtDateShort(a.fecha)} solo faltan ${fmt(a.saldo)}`);
        for (const c of compras) if (num(f.compras[c.id].monto) > c.saldo + 0.01) errores.push(`De la factura ${c.invoice_number || `#${c.id}`} solo quedan ${fmt(c.saldo)}`);
        if (f.bonos.some(b => num(b.monto) > 0 && !b.descripcion.trim()) || f.descuentos.some(d => num(d.monto) > 0 && !d.descripcion.trim())) errores.push("Ponle una descripción a cada bono y descuento");
        if (restan > ingresos + 0.005) errores.push(`Los descuentos (${fmt(restan)}) pasan de lo que gana (${fmt(ingresos)})`);
        if (f.desde && f.hasta && f.desde > f.hasta) errores.push("El período termina antes de empezar");
        return { bonos, descuentos, ants, compras, com, prop, ingresos, restan, neto: r2(Math.max(0, ingresos - restan)), errores };
    }, [f, data, fmt]);

    // ── Cómo sale el dinero ──
    const outflowJournals = journalsForWarehouse(todas, f?.warehouseId);
    const payCur = activeCurrencies.find(c => c.id === parseInt(f?.currency));
    const payCurRate = (!payCur || payCur.is_base) ? 1 : parseFloat(payCur.exchange_rate || 1);
    const payRate = (!payCur || payCur.is_base) ? 1 : resolveRate(f?.rate, payCurRate);
    const paySym = payCur?.symbol || sym;
    const isCash = outflowJournals.find(j => j.id === f?.journal)?.type === "efectivo";
    const hayEgreso = cuentas && cuentas.neto > 0.005;
    const enMoneda = cuentas ? r2(cuentas.neto * payRate) : 0;

    const canSubmit = !loading && cuentas && !cuentas.errores.length && cuentas.ingresos > 0 && f.fecha
        && (!hayEgreso || (f.journal && f.warehouseId));

    const submit = async () => {
        setLoading(true);
        try {
            const r = await api.nomina.pagar({
                seller_id: persona.id,
                period_from: f.desde || null, period_to: f.hasta || null, date: f.fecha,
                sueldo: num(f.sueldo),
                comision: cuentas.com, propina: cuentas.prop,
                bonos: cuentas.bonos.map(b => ({ descripcion: b.descripcion.trim(), monto: num(b.monto) })),
                descuentos: cuentas.descuentos.map(d => ({ descripcion: d.descripcion.trim(), monto: num(d.monto) })),
                anticipos: cuentas.ants.map(a => ({ anticipo_id: a.id, monto: num(f.ants[a.id].monto) })),
                compras: cuentas.compras.map(c => ({ sale_id: c.id, monto: num(f.compras[c.id].monto) })),
                ...(hayEgreso ? {
                    payment_journal_id: parseInt(f.journal), payment_method: f.method || null,
                    currency_id: payCur?.id || null, exchange_rate: payRate,
                    warehouse_id: f.warehouseId, reference: f.reference.trim() || null,
                } : { warehouse_id: f.warehouseId || null }),
                notes: f.notes.trim() || null,
            });
            notify(hayEgreso ? "Pago registrado" : "Recibo registrado: no salió dinero");
            onPaid?.(r.data);
        } catch (e) { notify(e.message, "err"); }
        setLoading(false);
    };

    const titulo = persona ? `Pagar a ${toNameCase(persona.name)}` : "Pagar";

    return (
        <Modal open={!!persona} onClose={loading ? () => {} : onClose} title={titulo} width={920}>
            {!f || !data ? (
                <div className="py-20 flex justify-center"><div className="w-5 h-5 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" /></div>
            ) : (
                <>
                    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_270px]">
                        <div className="min-w-0 space-y-5">
                            {/* Período */}
                            <div className="grid grid-cols-2 gap-3">
                                <Field label="Desde"><DatePicker value={f.desde} onChange={v => set("desde", v)} clearable={false} className="w-full" /></Field>
                                <Field label="Hasta"><DatePicker value={f.hasta} onChange={v => set("hasta", v)} clearable={false} className="w-full" /></Field>
                            </div>

                            {/* Lo que gana */}
                            <Seccion titulo="Lo que gana">
                                <Field label={`Sueldo por ${porPeriodo(data.persona.frecuencia)}`} hint={data.sueldo ? `En su ficha: ${fmt(data.sueldo)}` : "Sin sueldo en su ficha"}>
                                    <MontoInput sym={sym} value={f.sueldo} onChange={v => set("sueldo", v)} />
                                </Field>
                                {data.extras.comisiones && data.comision > 0.005 && (
                                    <Marcable on={f.comOn} onToggle={v => set("comOn", v)} titulo="Comisiones" sub={`Le deben ${fmt(data.comision)} por ventas cobradas`}
                                        monto={f.com} onMonto={v => set("com", v)} sym={sym} />
                                )}
                                {data.extras.propinas && data.propina > 0.005 && (
                                    <Marcable on={f.propOn} onToggle={v => set("propOn", v)} titulo="Propinas" sub={`Le deben ${fmt(data.propina)}`}
                                        monto={f.prop} onMonto={v => set("prop", v)} sym={sym} />
                                )}
                                {f.bonos.map(b => (
                                    <LineaLibre key={b.id} linea={b} sym={sym} placeholder="Bono, horas extra…"
                                        onChange={patch => setLinea("bonos", b.id, patch)}
                                        onQuitar={() => set("bonos", f.bonos.filter(x => x.id !== b.id))} />
                                ))}
                                <Agregar onClick={() => set("bonos", [...f.bonos, nuevaLinea()])}>Agregar bono</Agregar>
                            </Seccion>

                            {/* Lo que se descuenta */}
                            <Seccion titulo="Lo que se descuenta">
                                {data.anticipos.length === 0 && <p className="text-[12px] text-content-subtle">No tiene adelantos ni préstamos por descontar.</p>}
                                {data.anticipos.map(a => (
                                    <Marcable key={a.id} on={f.ants[a.id].on} onToggle={v => setIn("ants", a.id, { on: v })}
                                        titulo={`${a.tipo === "prestamo" ? "Cuota del préstamo" : "Adelanto"} del ${fmtDateShort(a.fecha)}`}
                                        sub={a.tipo === "prestamo" ? `Faltan ${fmt(a.saldo)} de ${fmt(a.monto)} · cuota ${fmt(a.cuota || a.saldo)}` : `Faltan ${fmt(a.saldo)}`}
                                        monto={f.ants[a.id].monto} onMonto={v => setIn("ants", a.id, { monto: v })} sym={sym} />
                                ))}

                                <div className="pt-1">
                                    <p className="text-[13px] font-medium text-content dark:text-white">Compras a crédito</p>
                                    {!data.persona.customer_id ? (
                                        <p className="text-[12px] text-content-subtle mt-0.5">No tiene ficha de cliente. Créala en su ficha (Personal) para descontar lo que compra.</p>
                                    ) : data.compras.length === 0 ? (
                                        <p className="text-[12px] text-content-subtle mt-0.5">No debe compras.</p>
                                    ) : (
                                        <>
                                            <p className="text-[12px] text-content-subtle mt-0.5">Marca las que se descuentan de este pago.</p>
                                            {data.compras.map(c => (
                                                <Marcable key={c.id} on={f.compras[c.id].on} onToggle={v => setIn("compras", c.id, { on: v })}
                                                    titulo={`Factura ${c.invoice_number || `#${c.id}`}`}
                                                    sub={`${fmtDateShort(c.created_at)} · debe ${fmt(c.saldo)}`}
                                                    monto={f.compras[c.id].monto} onMonto={v => setIn("compras", c.id, { monto: v })} sym={sym} />
                                            ))}
                                        </>
                                    )}
                                </div>

                                {f.descuentos.map(d => (
                                    <LineaLibre key={d.id} linea={d} sym={sym} placeholder="Uniforme, faltante de caja…"
                                        onChange={patch => setLinea("descuentos", d.id, patch)}
                                        onQuitar={() => set("descuentos", f.descuentos.filter(x => x.id !== d.id))} />
                                ))}
                                <Agregar onClick={() => set("descuentos", [...f.descuentos, nuevaLinea()])}>Agregar otro descuento</Agregar>
                            </Seccion>

                            {/* Cómo se paga */}
                            <Seccion titulo="Cómo se paga">
                                {hayEgreso ? (
                                    <>
                                        {vendedoras.length > 1 && (
                                            <Field label="Sucursal del egreso">
                                                <CustomSelect value={f.warehouseId ? String(f.warehouseId) : ""}
                                                    onChange={v => setF(p => ({ ...p, warehouseId: parseInt(v), journal: "", method: "", currency: "" }))}
                                                    options={vendedoras.map(w => ({ value: String(w.id), label: toNameCase(w.name) }))} className="w-full" boxClassName="rounded-lg" />
                                            </Field>
                                        )}
                                        <Field label="De qué caja sale">
                                            <JournalPickerButton value={f.journal} journals={outflowJournals} outflowOnly placeholder="Elegir caja o banco…" boxClassName="rounded-lg"
                                                methodPrompt={{ tag: "Nómina", title: "¿De qué caja sale el pago?" }}
                                                onSelect={(j) => setF(p => ({ ...p, journal: j.id, method: j.payment_method || "", currency: j.currency_id || baseCurrency?.id || "", rate: "" }))} />
                                        </Field>
                                        {payCur && !payCur.is_base && (
                                            <Field label="Tasa de cambio">
                                                <RateField value={f.rate} configuredRate={payCurRate} currency={payCur} onChange={v => set("rate", v)} />
                                            </Field>
                                        )}
                                        {!isCash && f.journal && (
                                            <Field label="N° de referencia" hint="Opcional">
                                                <input type="text" autoComplete="off" value={f.reference} onChange={e => set("reference", e.target.value)} placeholder="Ej: 000123456" className={INPUT} />
                                            </Field>
                                        )}
                                    </>
                                ) : (
                                    <p className="text-[12px] text-content-subtle">El neto es {fmt(0)}: no sale dinero de ninguna caja. Queda el recibo con lo que se descontó.</p>
                                )}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <Field label="Fecha del pago"><DatePicker value={f.fecha} onChange={v => set("fecha", v)} clearable={false} className="w-full" /></Field>
                                    <Field label="Notas" hint="Opcional">
                                        <input type="text" autoComplete="off" value={f.notes} onChange={e => set("notes", e.target.value)} placeholder="Ej: quincena con feriado" className={INPUT} />
                                    </Field>
                                </div>
                            </Seccion>
                        </div>

                        {/* Resumen */}
                        <aside className="min-w-0 lg:border-l lg:border-border/60 dark:lg:border-white/[0.06] lg:pl-6">
                            <div className="lg:sticky lg:top-0">
                                <p className="text-[13px] font-semibold text-content dark:text-white">Recibo</p>
                                <p className="text-[12px] text-content-subtle mb-2">{toNameCase(data.persona.name)} · {data.persona.code}{data.persona.cargo ? ` · ${data.persona.cargo}` : ""}</p>
                                <div className="rounded-xl border border-border/70 dark:border-white/[0.08] px-3.5 py-3 space-y-1.5 text-[13px]">
                                    <Linea label="Sueldo" value={fmt(num(f.sueldo))} />
                                    {cuentas.bonos.length > 0 && <Linea label="Bonos" value={fmt(cuentas.bonos.reduce((t, b) => t + num(b.monto), 0))} />}
                                    {cuentas.com > 0 && <Linea label="Comisiones" value={fmt(cuentas.com)} />}
                                    {cuentas.prop > 0 && <Linea label="Propinas" value={fmt(cuentas.prop)} />}
                                    <Linea label="Gana" value={fmt(cuentas.ingresos)} fuerte />
                                    <div className="pt-1.5 mt-1 border-t border-border/60 dark:border-white/[0.06]" />
                                    <Linea label="Descuentos" value={cuentas.restan > 0 ? `− ${fmt(cuentas.restan)}` : fmt(0)} />
                                    <div className="pt-2 mt-1 border-t border-border/60 dark:border-white/[0.06] flex items-baseline justify-between gap-3">
                                        <span className="text-content-subtle">Neto a pagar</span>
                                        <Money value={fmt(cuentas.neto)} className="text-[20px] font-bold tracking-tight text-content dark:text-white" />
                                    </div>
                                    {hayEgreso && payCur && !payCur.is_base && (
                                        <p className="text-[12px] text-content-subtle tabular-nums text-right">{paySym} {enMoneda.toFixed(2)} · tasa {payRate}</p>
                                    )}
                                </div>
                                {cuentas.errores.length > 0 && (
                                    <div className="mt-3 px-3 py-2 rounded-lg bg-red-500/[0.07] text-[12px] text-red-700 dark:text-red-300 space-y-0.5" style={{ boxShadow: "inset 3px 0 0 #ef4444" }}>
                                        {cuentas.errores.map(e => <p key={e}>{e}</p>)}
                                    </div>
                                )}
                                <p className="text-[12px] text-content-subtle mt-3 leading-relaxed">
                                    Sale un egreso «Nómina». Anular el recibo, aquí o en Contabilidad, devuelve todo: las compras vuelven a deberse y los adelantos a quedar por descontar.
                                </p>
                            </div>
                        </aside>
                    </div>

                    <div className="flex flex-col-reverse sm:flex-row gap-2 mt-6 pt-4 border-t border-border/60 dark:border-white/[0.06]">
                        <button onClick={onClose} disabled={loading} className="btn-outline h-12 sm:h-11 px-5 rounded-lg text-[13px] font-medium">Cancelar</button>
                        <button onClick={submit} disabled={!canSubmit}
                            className="btn-accent sm:flex-1 h-12 sm:h-11 rounded-lg text-[14px] font-semibold active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 tabular-nums">
                            {loading && <Spinner />}
                            {loading ? "Registrando…" : hayEgreso ? `Pagar ${payCur && !payCur.is_base ? `${paySym} ${enMoneda.toFixed(2)}` : fmt(cuentas.neto)}` : "Registrar recibo"}
                        </button>
                    </div>
                </>
            )}
        </Modal>
    );
}

function Seccion({ titulo, children }) {
    return (
        <section className="pt-4 border-t border-border/60 dark:border-white/[0.06] space-y-3">
            <p className="text-[14px] font-semibold text-content dark:text-white">{titulo}</p>
            {children}
        </section>
    );
}

// Una línea que se marca para incluirla, con su monto editable.
function Marcable({ on, onToggle, titulo, sub, monto, onMonto, sym }) {
    return (
        <div className="flex items-center gap-3 min-h-[44px]">
            <Check checked={on} onChange={onToggle} title={titulo} />
            <button type="button" onClick={() => onToggle(!on)} className="min-w-0 flex-1 text-left">
                <div className={`text-[13px] font-medium truncate ${on ? "text-content dark:text-white" : "text-content-subtle"}`}>{titulo}</div>
                <div className="text-[12px] text-content-subtle truncate tabular-nums">{sub}</div>
            </button>
            {on && <MontoInput sym={sym} value={monto} onChange={onMonto} className="w-[128px] shrink-0" aria-label={`Monto de ${titulo}`} />}
        </div>
    );
}

function LineaLibre({ linea, onChange, onQuitar, sym, placeholder }) {
    return (
        <div className="flex items-center gap-2">
            <input type="text" autoComplete="off" maxLength={200} value={linea.descripcion} onChange={e => onChange({ descripcion: e.target.value })}
                placeholder={placeholder} className={`${INPUT} flex-1 min-w-0`} />
            <MontoInput sym={sym} value={linea.monto} onChange={v => onChange({ monto: v })} className="w-[128px] shrink-0" />
            <Quitar onClick={onQuitar} />
        </div>
    );
}

function Linea({ label, value, fuerte }) {
    return (
        <div className="flex items-baseline justify-between gap-3">
            <span className="text-content-subtle">{label}</span>
            <Money value={value} className={`${fuerte ? "font-semibold" : "font-medium"} text-content dark:text-white`} />
        </div>
    );
}
