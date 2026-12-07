import { useCallback, useEffect, useState } from "react";
import Modal from "../ui/Modal";
import { Button } from "../ui/Button";
import CustomSelect from "../ui/CustomSelect";
import Segmented from "../ui/Segmented";
import DatePicker from "../ui/DatePicker";
import Check from "../ui/Check";
import { useApp } from "../../context/AppContext";
import { api } from "../../services/api";
import { toNameCase } from "../../helpers";
import { olvidarVendedores } from "../cobro/SellerPickerModal";
import { SearchPick } from "../fabrica/shared";
import { INPUT, Field, MontoInput, FRECUENCIAS, porPeriodo, DIAS, horasSemana, fmtHoras, num, useRef2 } from "./comun";

const vacio = {
    code: "", name: "", doc_prefix: "V", doc_num: "", phone: "", cargo: "", fecha_ingreso: "", warehouse_id: "",
    employee_id: "", en_nomina: true, sueldo: "", frecuencia: "quincenal", horario: {}, active: true,
};
const TURNO = { desde: "08:00", hasta: "17:00" };

// Cédula como en los contactos: letra aparte y el número solo. V y E son de 8 dígitos; el
// pasaporte lleva letras y números.
const DOC_PREFIXES = ["V", "E", "P"];
const docMax = (p) => (p === "P" ? 15 : 8);
const limpiarDoc = (p, v) => (p === "P" ? v.toUpperCase().replace(/[^A-Z0-9]/g, "") : v.replace(/\D/g, "")).slice(0, docMax(p));
// Lee lo guardado aunque venga escrito a mano ("v12.345.678", "12345678").
function partirDoc(doc) {
    const t = String(doc || "").trim().toUpperCase();
    const m = t.match(/^([VEJGP])[\s-]*(.*)$/);
    const prefix = m && DOC_PREFIXES.includes(m[1]) ? m[1] : "V";
    return { doc_prefix: prefix, doc_num: limpiarDoc(prefix, m ? m[2] : t) };
}

/**
 * Ficha de una persona en Nómina: sus datos, el sueldo de un período y el horario (solo de
 * referencia). La persona es la misma de Comisiones y Propinas: el % de comisión y el usuario
 * de la tablet se conservan.
 *   persona – null cerrado · {} nueva · la fila a editar
 */
export default function PersonaModal({ persona, onClose, onSaved, onFicha }) {
    const { notify, sucursales = [] } = useApp();
    const { sym } = useRef2();
    const [form, setForm] = useState(vacio);
    const [ficha, setFicha] = useState(null);          // su ficha de cliente: { id, name, rif }
    const [fichaGuardada, setFichaGuardada] = useState(null); // id de la que tiene en la base
    const [usuarios, setUsuarios] = useState(null);    // usuarios del sistema
    const [ocupados, setOcupados] = useState({});      // employee_id → persona que ya lo tiene
    const nuevo = !persona?.id;

    useEffect(() => {
        if (!persona) return;
        api.nomina.usuarios().then(r => setUsuarios(r.data || [])).catch(() => setUsuarios([]));
        api.nomina.personal(false).then(r => {
            const m = {};
            for (const s of r.data || []) if (s.employee_id && s.id !== persona.id) m[s.employee_id] = s;
            setOcupados(m);
        }).catch(() => setOcupados({}));
    }, [persona]);

    useEffect(() => {
        if (!persona) return;
        setForm(persona.id ? {
            ...vacio, ...persona, ...partirDoc(persona.doc_id),
            employee_id: persona.employee_id ? String(persona.employee_id) : "",
            phone: persona.phone || "", cargo: persona.cargo || "",
            fecha_ingreso: persona.fecha_ingreso || "",
            warehouse_id: persona.warehouse_id ? String(persona.warehouse_id) : "",
            sueldo: persona.sueldo ? String(persona.sueldo) : "",
            horario: persona.horario || {},
        } : vacio);
        setFicha(persona.customer_id ? { id: persona.customer_id, name: persona.customer_name, rif: persona.customer_rif } : null);
        setFichaGuardada(persona.customer_id || null);
    }, [persona]);

    // Buscar la ficha de cliente a enlazar (o la correcta, si se enlazó otra por error).
    const buscarClientes = useCallback(async (term) => (await api.customers.getAll({ search: term, type: "cliente", limit: 12 })).data || [], []);
    const fichaCambio = (ficha?.id || null) !== fichaGuardada;

    const set = (k, v) => setForm(p => ({ ...p, [k]: v }));
    // Elegir su usuario trae su nombre y teléfono si todavía no se escribieron.
    const elegirUsuario = (v) => {
        const u = (usuarios || []).find(x => String(x.id) === v);
        setForm(p => ({
            ...p, employee_id: v,
            name: !p.name.trim() && u ? toNameCase(u.full_name) : p.name,
            phone: !p.phone.trim() && u?.phone ? u.phone : p.phone,
        }));
    };
    const opcionesUsuario = [
        { value: "", label: "No tiene usuario" },
        ...(usuarios || []).filter(u => !ocupados[u.id] || String(u.id) === form.employee_id)
            .map(u => ({ value: String(u.id), label: `${toNameCase(u.full_name)} · ${u.username}` })),
    ];
    const setDia = (dia, valor) => setForm(p => {
        const h = { ...p.horario };
        if (valor) h[dia] = valor; else delete h[dia];
        return { ...p, horario: h };
    });
    // El primer día con turno, copiado a los demás días que trabaja.
    const primerTurno = DIAS.map(d => form.horario[d.key]).find(Boolean);
    const igualarTodos = () => setForm(p => {
        const h = {};
        for (const d of DIAS) if (p.horario[d.key]) h[d.key] = { ...primerTurno };
        return { ...p, horario: h };
    });

    const sueldo = num(form.sueldo);
    const listo = form.code.trim() && form.name.trim() && sueldo >= 0;
    const horas = horasSemana(form.horario);

    const guardar = async () => {
        const body = {
            code: form.code, name: form.name, doc_id: form.doc_num ? `${form.doc_prefix}-${form.doc_num}` : "", phone: form.phone,
            employee_id: form.employee_id || null, cargo: form.cargo, fecha_ingreso: form.fecha_ingreso || null,
            warehouse_id: form.warehouse_id || null, en_nomina: !!form.en_nomina,
            sueldo, frecuencia: form.frecuencia, horario: form.horario, active: form.active,
            customer_id: ficha?.id || null,
        };
        try {
            const r = nuevo ? await api.nomina.crearPersona(body) : await api.nomina.editarPersona(persona.id, body);
            olvidarVendedores();
            notify(nuevo ? "Persona creada" : "Ficha actualizada");
            onSaved?.(r.data);
        } catch (e) { notify(e.message, "err"); }
    };

    const crearFicha = async () => {
        try {
            const r = await api.nomina.fichaCliente(persona.id);
            setFicha({ id: r.data.customer_id, name: r.data.customer_name, rif: r.data.customer_rif });
            setFichaGuardada(r.data.customer_id);
            notify(r.data.creada ? "Ficha de cliente creada" : "Ficha de cliente enlazada");
            onFicha?.(r.data);
        } catch (e) { notify(e.message, "err"); }
    };

    const opcionesSucursal = [{ value: "", label: "Todas las sucursales" }, ...sucursales.map(w => ({ value: String(w.id), label: toNameCase(w.name) }))];

    return (
        <Modal open={!!persona} onClose={onClose} title={nuevo ? "Nueva persona" : "Ficha del trabajador"} width={680}>
            <div className="space-y-5">
                <Field label="Usuario del sistema" hint="Opcional">
                    <CustomSelect value={form.employee_id} onChange={elegirUsuario} className="w-full" boxClassName="rounded-lg"
                        placeholder={usuarios ? "No tiene usuario" : "Cargando…"} options={opcionesUsuario} />
                    <p className="text-[12px] text-content-subtle mt-1">
                        Si ya entra al sistema, elige su usuario y se toman su nombre y teléfono.
                    </p>
                </Field>
                <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3">
                    <Field label="Código">
                        <input className={INPUT} data-autofocus={nuevo ? "" : undefined} autoComplete="off" maxLength={10}
                            value={form.code} onChange={e => set("code", e.target.value)} placeholder="01" />
                    </Field>
                    <Field label="Nombre">
                        <input className={INPUT} autoComplete="off" maxLength={120} value={form.name} onChange={e => set("name", e.target.value)} placeholder="Nombre y apellido" />
                    </Field>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <Field label={form.doc_prefix === "P" ? "Pasaporte" : "Cédula"} hint="Opcional">
                        <div className="flex gap-2">
                            <CustomSelect value={form.doc_prefix}
                                onChange={v => setForm(p => ({ ...p, doc_prefix: v, doc_num: limpiarDoc(v, p.doc_num) }))}
                                options={DOC_PREFIXES.map(p => ({ value: p, label: `${p}-` }))}
                                menuMinWidth={104} className="shrink-0" boxClassName="w-[52px] !px-1.5 font-bold rounded-lg" />
                            <input className={`${INPUT} flex-1 min-w-0 tabular-nums`} autoComplete="off"
                                inputMode={form.doc_prefix === "P" ? "text" : "numeric"} maxLength={docMax(form.doc_prefix)}
                                value={form.doc_num} onChange={e => set("doc_num", limpiarDoc(form.doc_prefix, e.target.value))}
                                placeholder={form.doc_prefix === "P" ? "Número" : "12345678"} />
                        </div>
                    </Field>
                    <Field label="Teléfono" hint="Opcional">
                        <input className={INPUT} autoComplete="off" inputMode="tel" maxLength={30} value={form.phone} onChange={e => set("phone", e.target.value)} placeholder="0414-0000000" />
                    </Field>
                    <Field label="Cargo" hint="Opcional">
                        <input className={INPUT} autoComplete="off" maxLength={80} value={form.cargo} onChange={e => set("cargo", e.target.value)} placeholder="Cajera, mesonero…" />
                    </Field>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field label="Fecha de ingreso" hint="Opcional">
                        <DatePicker value={form.fecha_ingreso} onChange={v => set("fecha_ingreso", v)} className="w-full" />
                    </Field>
                    {sucursales.length > 1 && (
                        <Field label="Sucursal">
                            <CustomSelect value={form.warehouse_id} onChange={v => set("warehouse_id", v)} options={opcionesSucursal} className="w-full" boxClassName="rounded-lg" />
                        </Field>
                    )}
                </div>

                <section className="pt-4 border-t border-border/60 dark:border-white/[0.06] space-y-3">
                    <div className="flex items-center justify-between gap-3">
                        <div>
                            <p className="text-[14px] font-semibold text-content dark:text-white">Sueldo</p>
                            <p className="text-[12px] text-content-subtle">Lo que gana en un período. Al pagar se puede cambiar.</p>
                        </div>
                        <Segmented value={form.en_nomina ? "si" : "no"} onChange={k => set("en_nomina", k === "si")}
                            options={[{ key: "si", label: "En nómina" }, { key: "no", label: "Sin sueldo" }]} />
                    </div>
                    {form.en_nomina && (
                        <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] gap-3 items-end">
                            <Field label={`Sueldo por ${porPeriodo(form.frecuencia)}`}>
                                <MontoInput sym={sym} value={form.sueldo} onChange={v => set("sueldo", v)} />
                            </Field>
                            <Field label="Se le paga">
                                <Segmented value={form.frecuencia} onChange={k => set("frecuencia", k)} options={FRECUENCIAS.map(f => ({ key: f.key, label: f.label }))} />
                            </Field>
                        </div>
                    )}
                </section>

                <section className="pt-4 border-t border-border/60 dark:border-white/[0.06]">
                    <div className="flex items-end justify-between gap-3 mb-2">
                        <div>
                            <p className="text-[14px] font-semibold text-content dark:text-white">Horario</p>
                            <p className="text-[12px] text-content-subtle">De referencia: no marca entrada ni descuenta.</p>
                        </div>
                        <span className="text-[12px] text-content-subtle tabular-nums whitespace-nowrap">{horas ? `${fmtHoras(horas)} a la semana` : "Sin horario"}</span>
                    </div>
                    <div className="rounded-xl border border-border/70 dark:border-white/[0.08] divide-y divide-border/60 dark:divide-white/[0.06]">
                        {DIAS.map(d => {
                            const t = form.horario[d.key];
                            return (
                                // En el teléfono las dos horas no caben al lado del día: bajan a su propia línea.
                                <div key={d.key} className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 px-3 py-2 min-h-[52px]">
                                    <Check checked={!!t} onChange={on => setDia(d.key, on ? { ...(primerTurno || TURNO) } : null)} title={`Trabaja el ${d.largo.toLowerCase()}`} />
                                    <span className={`w-[86px] text-[13px] font-medium ${t ? "text-content dark:text-white" : "text-content-subtle"}`}>{d.largo}</span>
                                    {t ? (
                                        <div className="flex items-center gap-2 basis-full sm:basis-auto sm:flex-1 min-w-0 pl-8 sm:pl-0">
                                            <input type="time" value={t.desde} onChange={e => setDia(d.key, { ...t, desde: e.target.value })}
                                                className={`${INPUT} h-9 w-full sm:w-[120px] tabular-nums`} aria-label={`Entrada del ${d.largo.toLowerCase()}`} />
                                            <span className="text-content-subtle text-[12px]">a</span>
                                            <input type="time" value={t.hasta} onChange={e => setDia(d.key, { ...t, hasta: e.target.value })}
                                                className={`${INPUT} h-9 w-full sm:w-[120px] tabular-nums`} aria-label={`Salida del ${d.largo.toLowerCase()}`} />
                                        </div>
                                    ) : (
                                        <span className="text-[13px] text-content-subtle">Libre</span>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    {Object.keys(form.horario).length > 1 && (
                        <button type="button" onClick={igualarTodos} className="mt-2 text-[12px] font-medium text-content-subtle hover:text-content dark:hover:text-white underline underline-offset-2">
                            Poner a todos los días el horario del primero
                        </button>
                    )}
                </section>

                <section className="pt-4 border-t border-border/60 dark:border-white/[0.06] space-y-2">
                    <div>
                        <p className="text-[14px] font-semibold text-content dark:text-white">Compras a crédito</p>
                        <p className="text-[12px] text-content-subtle">
                            {ficha ? "Lo que compra a crédito con esta ficha se puede descontar al pagarle. Si no es la suya, quítala con la X y busca la correcta."
                                : "Enlaza su ficha de cliente y lo que compre a crédito se podrá descontar de su pago."}
                        </p>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                        <div className="flex-1 min-w-0">
                            <SearchPick searchFn={buscarClientes} value={ficha} onChange={setFicha}
                                placeholder="Buscar su ficha: nombre o cédula"
                                renderValue={c => <>{toNameCase(c.name)}{c.rif && <span className="text-content-subtle"> · {c.rif}</span>}</>}
                                renderItem={c => (
                                    <span className="flex items-baseline justify-between gap-3">
                                        <span className="truncate">{toNameCase(c.name)}</span>
                                        <span className="text-[12px] text-content-subtle tabular-nums shrink-0">{c.rif || "Sin cédula"}</span>
                                    </span>
                                )} />
                        </div>
                        {!ficha && !nuevo && !fichaGuardada && (
                            <Button variant="ghost" onClick={crearFicha} className="h-12 sm:h-10 px-4 shrink-0">
                                Crear su ficha de cliente
                            </Button>
                        )}
                    </div>
                    {!nuevo && fichaCambio && (
                        <p className="text-[12px] text-content-subtle">
                            {ficha ? "Se cambia al guardar." : "Se quita al guardar."} Lo ya descontado en recibos anteriores no cambia.
                        </p>
                    )}
                </section>

                {!nuevo && (
                    <Field label="Estado">
                        <Segmented value={form.active ? "si" : "no"} onChange={k => set("active", k === "si")}
                            options={[{ key: "si", label: "Activo" }, { key: "no", label: "Inactivo" }]} />
                        {!form.active && <p className="text-[12px] text-content-subtle mt-1">Deja de aparecer para pagar y en la caja. Su historial se conserva.</p>}
                    </Field>
                )}
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 mt-6 pt-4 border-t border-border/60 dark:border-white/[0.06]">
                <button onClick={onClose} className="btn-outline h-12 sm:h-10 px-5 rounded-lg text-[13px] font-medium">Cancelar</button>
                <Button onClick={guardar} disabled={!listo} className="h-12 sm:h-10 px-5">
                    {nuevo ? "Crear persona" : "Guardar cambios"}
                </Button>
            </div>
        </Modal>
    );
}
