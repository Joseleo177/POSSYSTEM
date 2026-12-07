import { useState, useEffect } from "react";
import Modal from "../ui/Modal";
import { Button } from "../ui/Button";
import DatePicker from "../ui/DatePicker";
import CustomSelect from "../ui/CustomSelect";
import Segmented from "../ui/Segmented";
import { api } from "../../services/api";

// Asistente con IA: misma función en los dos niveles; solo cambia el tope de preguntas al mes
// (ver services/asistente en el backend).
const NIVELES_IA = [
    { key: "basico", label: "IA Básico · 300" },
    { key: "full",   label: "IA Full · 3.000" },
];

const PLANS = ["Básico", "Premium", "Ilimitado"];
const STATUSES = ["Demo", "Activa", "Suspendida", "Vencida"];
const PRINT_FORMATS = [
    { value: "ticket", label: "Tickera térmica (58mm / 80mm)" },
    { value: "carta", label: "Documento Carta / PDF" },
    { value: "digital", label: "Solo digital (sin impresora)" }
];

const LABEL = "flex items-baseline justify-between gap-2 text-[12px] text-content-subtle mb-1.5";
const Opcional = () => <span className="text-[11px] text-content-subtle/80">Opcional</span>;

const vacio = () => ({
    name: "", tax_id: "", address: "", phone: "", email: "",
    plan_name: "Básico", subscription_status: "Demo",
    expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0],
    max_users: 5, active: true, catalog_enabled: false, fabrica_enabled: false, cocina_enabled: false, pedidos_web_enabled: false, comisiones_enabled: false, propinas_enabled: false, nomina_enabled: false, citas_enabled: false, cobranza_enabled: false, iva_enabled: false, catalogo_pdf_enabled: false, mayor_enabled: false, farmacia_enabled: false, seo_enabled: true,
    print_format: "ticket", fiscal_enabled: false,
    asistente_enabled: false, asistente_plan: "basico", asistente_limite: "",
    admin_username: "", admin_password: "",
});

export default function CompanyModal({ open, onClose, onSave, editData, loading }) {
    const [form, setForm] = useState(vacio);

    useEffect(() => {
        if (!open) return;
        setForm(editData
            ? {
                ...editData,
                print_format: editData.print_format || "ticket",
                fiscal_enabled: !!editData.fiscal_enabled,
                asistente_plan: editData.asistente_plan || "basico",
                asistente_limite: editData.asistente_limite ?? "",
                expires_at: editData.expires_at ? new Date(editData.expires_at).toISOString().split("T")[0] : "",
                admin_username: "", admin_password: "",
            }
            : vacio());
    }, [editData, open]);

    // Consumo del asistente este mes, para saber cuánto cobrarle o si ampliar el tope.
    const [consumoIA, setConsumoIA] = useState(null);
    useEffect(() => {
        setConsumoIA(null);
        if (!open || !editData?.id || !editData.asistente_enabled) return;
        api.asistente.consumo()
            .then(r => setConsumoIA((r.data || []).find(c => c.company_id === editData.id) || null))
            .catch(() => {});
    }, [open, editData]);

    const set = (k, v) => setForm(prev => ({ ...prev, [k]: v }));

    const handleSubmit = (e) => {
        e.preventDefault();
        onSave(form);
    };

    return (
        <Modal open={open} onClose={onClose} title={editData ? "Editar empresa" : "Nueva empresa"} width={560}
            // Botones fijos al pie: con todos los extras el formulario es largo y guardar no puede
            // quedar al fondo. Van fuera del <form>, así que se enlazan con `form`.
            footer={(
                <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                    <button type="button" onClick={onClose} className="btn-outline h-12 sm:h-10 px-5 rounded-lg text-[13px] font-medium">Cancelar</button>
                    <Button type="submit" form="empresa-form" loading={loading} className="h-12 sm:h-10 px-5 text-[13px]">
                        {editData ? "Guardar cambios" : "Crear empresa"}
                    </Button>
                </div>
            )}>
            <form id="empresa-form" onSubmit={handleSubmit} className="space-y-5">
                {/* Datos */}
                <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="sm:col-span-2">
                        <label className={LABEL}>Nombre de la empresa</label>
                        <input required data-autofocus className="input h-10" value={form.name}
                            onChange={e => set("name", e.target.value)} placeholder="Ej. Inversiones Los Andes C.A." autoComplete="off" />
                    </div>
                    <div>
                        <label className={LABEL}>RIF <Opcional /></label>
                        <input className="input h-10" value={form.tax_id || ""} onChange={e => set("tax_id", e.target.value)}
                            placeholder="J-12345678-0" autoComplete="off" />
                    </div>
                    <div>
                        <label className={LABEL}>Teléfono <Opcional /></label>
                        <input className="input h-10" value={form.phone || ""} onChange={e => set("phone", e.target.value)}
                            placeholder="0412 123 4567" inputMode="tel" autoComplete="off" />
                    </div>
                    <div className="sm:col-span-2">
                        <label className={LABEL}>Correo <Opcional /></label>
                        <input type="email" className="input h-10" value={form.email || ""} onChange={e => set("email", e.target.value)}
                            placeholder="admin@empresa.com" autoComplete="off" />
                    </div>
                </section>

                {/* Administrador inicial: solo al crear */}
                {!editData && (
                    <section>
                        <h3 className="text-[14px] font-semibold text-content dark:text-white">Administrador inicial</h3>
                        <p className="text-[12px] text-content-subtle mb-3">Si los dejas vacíos se generan solos y te los muestro al crear.</p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label className={LABEL}>Usuario <Opcional /></label>
                                <input className="input h-10" value={form.admin_username} onChange={e => set("admin_username", e.target.value)}
                                    placeholder="admin_ID" autoComplete="off" spellCheck={false} />
                            </div>
                            <div>
                                <label className={LABEL}>Contraseña <Opcional /></label>
                                <input type="text" className="input h-10" value={form.admin_password} onChange={e => set("admin_password", e.target.value)}
                                    placeholder="Aleatoria" minLength={8} autoComplete="off" spellCheck={false} />
                                {/* El servidor rechaza menos de 8; avisar aquí evita el viaje. */}
                                <p className="mt-1 text-[11px] text-content-subtle">Mínimo 8 caracteres</p>
                            </div>
                        </div>
                    </section>
                )}

                {/* Suscripción */}
                <section>
                    <h3 className="text-[14px] font-semibold text-content dark:text-white mb-3">Suscripción</h3>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className={LABEL}>Plan</label>
                            <CustomSelect value={form.plan_name} onChange={v => set("plan_name", v)}
                                options={PLANS.map(p => ({ value: p, label: p }))} className="w-full" />
                        </div>
                        <div>
                            <label className={LABEL}>Estado</label>
                            <CustomSelect value={form.subscription_status} onChange={v => set("subscription_status", v)}
                                options={STATUSES.map(s => ({ value: s, label: s }))} className="w-full" />
                        </div>
                        <div>
                            <label className={LABEL}>Vence <Opcional /></label>
                            <DatePicker value={form.expires_at} onChange={v => set("expires_at", v || "")} placeholder="Sin vencimiento" className="w-full" />
                        </div>
                        <div>
                            <label className={LABEL}>Máximo de usuarios</label>
                            <input type="number" min={0} className="input h-10 tabular-nums" value={form.max_users ?? ""}
                                onChange={e => set("max_users", e.target.value === "" ? "" : parseInt(e.target.value, 10))} />
                            <p className="mt-1 text-[11px] text-content-subtle">0 = sin límite</p>
                        </div>
                    </div>
                </section>

                {/* Extras: lo que se contrata aparte. Viven aquí y no en los Ajustes de la empresa
                    porque no es algo que ella misma deba poder encender. Una sola tarjeta con
                    separadores, por grupos: antes eran once tarjetas sueltas y había que bajar
                    hasta el fondo para guardar. */}
                <section>
                    <h3 className="text-[14px] font-semibold text-content dark:text-white mb-3">Extras</h3>
                    <div className="space-y-4">
                        <Grupo titulo="Vitrina">
                            {/* Sin esto la vitrina responde 404 aunque tema, banners y enlace estén listos.
                                Apagarla apaga también los pedidos web, que van sobre ella. */}
                            <Interruptor titulo="Catálogo público" detalle="La empresa puede publicar y personalizar su vitrina."
                                checked={!!form.catalog_enabled}
                                onChange={v => setForm(prev => ({ ...prev, catalog_enabled: v, ...(v ? {} : { pedidos_web_enabled: false }) }))} />
                            {form.catalog_enabled && (<>
                                {/* Delivery por zonas o retiro, y pago reportado por el cliente que se
                                    confirma con el extracto. */}
                                <Interruptor sub titulo="Pedidos web con entrega y pago" detalle="Delivery por zonas o retiro, y el cliente reporta su pago para confirmarlo."
                                    checked={!!form.pedidos_web_enabled} onChange={v => set("pedidos_web_enabled", v)} />
                                {/* Encendido por defecto: la vitrina entra al sitemap y no lleva noindex. */}
                                <Interruptor sub titulo="Aparecer en Google" detalle="La vitrina y sus productos se ofrecen a los buscadores. Apagado, el enlace funciona igual."
                                    checked={form.seo_enabled !== false} onChange={v => set("seo_enabled", v)} />
                            </>)}
                            {/* Portada, una página por línea y fichas. El precio al mayor no viene con
                                esto: lo trae "Venta al mayor" (sin ella sale el precio normal). */}
                            <Interruptor titulo="Catálogo PDF con fotos" detalle="Portada, una página por línea y fichas de producto."
                                checked={!!form.catalogo_pdf_enabled} onChange={v => set("catalogo_pdf_enabled", v)} />
                        </Grupo>

                        <Grupo titulo="Ventas">
                            {/* Precio al mayor y "al mayor desde" por producto y sucursal, clientes
                                mayoristas, y la caja cobra al mayor. Apagado, nada de esto aparece. */}
                            <Interruptor titulo="Venta al mayor" detalle="Precio al mayor y cantidad mínima por producto y sucursal, y clientes mayoristas."
                                checked={!!form.mayor_enabled} onChange={v => set("mayor_enabled", v)} />
                            {/* Vendedores con su %, el vendedor en cada venta y la liquidación. */}
                            <Interruptor titulo="Comisiones por vendedor" detalle="El vendedor en cada venta, su comisión sobre lo cobrado y la liquidación."
                                checked={!!form.comisiones_enabled} onChange={v => set("comisiones_enabled", v)} />
                            {/* La propina del recargo, al mesonero de la cuenta o a un pozo, y su pago. */}
                            <Interruptor titulo="Propinas" detalle="La propina de cada factura al mesonero o a un pozo, correcciones y pago al personal."
                                checked={!!form.propinas_enabled} onChange={v => set("propinas_enabled", v)} />
                            {/* Sueldo, horario referencial, adelantos, préstamos y el pago del período,
                                con las compras del trabajador cruzadas. Sin las reglas de la LOTTT. */}
                            <Interruptor titulo="Nómina" detalle="Sueldo y horario del personal, adelantos, préstamos y el pago del período con sus descuentos."
                                checked={!!form.nomina_enabled} onChange={v => set("nomina_enabled", v)} />
                            {/* Cobradores de calle que abonan y dejan mercancía a crédito: todo queda
                                como ventas y cobros normales. */}
                            <Interruptor titulo="Cobranza por sectores" detalle="Ruta del cobrador por pueblo o zona, abonos y mercancía a crédito."
                                checked={!!form.cobranza_enabled} onChange={v => set("cobranza_enabled", v)} />
                            {/* Los precios ya incluyen el IVA: encenderlo agrega la alícuota, el
                                desglose y el Libro de ventas desde la próxima venta. */}
                            <Interruptor titulo="Factura con IVA" detalle="Alícuota por producto, IVA desglosado en el papel y Libro de ventas. Los precios ya lo incluyen."
                                checked={!!form.iva_enabled} onChange={v => set("iva_enabled", v)} />
                        </Grupo>

                        <Grupo titulo="Asta, asistente con IA">
                            {/* Chat que responde con los datos de la tienda y explica el sistema. Quién
                                lo usa lo decide la tienda con el permiso "Usar el asistente". */}
                            <Interruptor titulo="Asta" detalle="Responde preguntas de la tienda según los permisos de cada usuario y explica cómo usar el sistema."
                                checked={!!form.asistente_enabled} onChange={v => set("asistente_enabled", v)} />
                            {form.asistente_enabled && (
                                <div className="pl-8 pr-4 py-3 bg-surface-2/50 dark:bg-white/[0.02] space-y-3">
                                    <div>
                                        <div className={LABEL}>Nivel (preguntas al mes)</div>
                                        <Segmented options={NIVELES_IA} value={form.asistente_plan || "basico"} onChange={v => set("asistente_plan", v)} />
                                    </div>
                                    <div>
                                        <label className={LABEL}>Tope propio <Opcional /></label>
                                        <input type="number" min="0" step="1" inputMode="numeric" autoComplete="off"
                                            value={form.asistente_limite ?? ""} onChange={e => set("asistente_limite", e.target.value)}
                                            placeholder={form.asistente_plan === "full" ? "3000" : "300"}
                                            className="h-10 w-40 px-3 rounded-lg border border-border dark:border-white/10 bg-white dark:bg-white/[0.04] text-[13px] focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20" />
                                        <p className="mt-1 text-[11px] text-content-subtle">Vacío: el tope del nivel.</p>
                                    </div>
                                    {consumoIA && (
                                        <p className="text-[12px] text-content-subtle">
                                            Este mes: <span className="text-content dark:text-white font-medium tabular-nums">{consumoIA.usadas} de {consumoIA.limite}</span> preguntas
                                            {" · "}costo <span className="text-content dark:text-white font-medium tabular-nums">$ {Number(consumoIA.costo_usd || 0).toFixed(2)}</span>
                                        </p>
                                    )}
                                </div>
                            )}
                        </Grupo>

                        <Grupo titulo="Comprobantes y Facturación">
                            <div className="mb-2">
                                {/* Solo el valor de partida: la tienda lo cambia por sucursal en
                                    Configuración → Factura (print_format_by_warehouse). */}
                                <label className={LABEL}>Formato de entrega por defecto</label>
                                <CustomSelect value={form.print_format || "ticket"} onChange={v => set("print_format", v)}
                                    options={PRINT_FORMATS} className="w-full" />
                                <p className="mt-1 text-[11px] text-content-subtle">Qué papel sale al imprimir. La empresa puede cambiarlo por sucursal en Configuración → Factura.</p>
                            </div>
                            <Interruptor titulo="Máquina fiscal SENIAT" detalle="Conexión con impresora fiscal física The Factory HKA (Bixolon, HKA-112, Dascom) mediante NXUS Bridge."
                                checked={!!form.fiscal_enabled} onChange={v => set("fiscal_enabled", v)} />
                        </Grupo>

                        <Grupo titulo="Rubros">
                            {/* Mapa de mesas y pantalla de cocina (el campo sigue siendo cocina_enabled). */}
                            <Interruptor titulo="Restaurante" detalle="Mapa de mesas y pantalla de cocina con las comandas."
                                checked={!!form.cocina_enabled} onChange={v => set("cocina_enabled", v)} />
                            <Interruptor titulo="Fábrica" detalle="Seguimiento de láminas y retazos, y órdenes de fabricación."
                                checked={!!form.fabrica_enabled} onChange={v => set("fabrica_enabled", v)} />
                            <Interruptor titulo="Agenda de citas" detalle="Citas por profesional o puesto, horarios y cobro desde la cita."
                                checked={!!form.citas_enabled} onChange={v => set("citas_enabled", v)} />
                            <Interruptor titulo="Farmacia" detalle="Principio activo, equivalentes en caja, venta por caja/unidad y control de récipes con foto."
                                checked={!!form.farmacia_enabled} onChange={v => set("farmacia_enabled", v)} />
                        </Grupo>
                    </div>
                </section>
            </form>
        </Modal>
    );
}

// Grupo de extras: rótulo y una tarjeta con separadores entre sus interruptores.
function Grupo({ titulo, children }) {
    return (
        <div>
            <div className="text-[12px] text-content-subtle mb-1.5">{titulo}</div>
            <div className="rounded-xl border border-border/70 dark:border-white/[0.08] divide-y divide-border/60 dark:divide-white/[0.06] overflow-hidden">
                {children}
            </div>
        </div>
    );
}

// Fila con interruptor: toda la fila se toca. `sub` = depende de la fila de arriba (sangría).
function Interruptor({ titulo, detalle, checked, onChange, sub = false }) {
    return (
        <label className={`flex items-center justify-between gap-4 py-3 pr-4 cursor-pointer ${sub ? "pl-8 bg-surface-2/50 dark:bg-white/[0.02]" : "pl-4"}`}>
            <span className="min-w-0">
                <span className="block text-[13px] font-medium text-content dark:text-white">{titulo}</span>
                <span className="block text-[12px] text-content-subtle mt-0.5 leading-snug">{detalle}</span>
            </span>
            <span className="relative inline-flex items-center shrink-0">
                <input type="checkbox" className="sr-only peer" checked={checked} onChange={e => onChange(e.target.checked)} />
                <span className="block w-10 h-6 rounded-full bg-border dark:bg-white/15 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/40 peer-checked:bg-brand-600 dark:peer-checked:bg-brand-500 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:w-5 after:h-5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-4" />
            </span>
        </label>
    );
}
