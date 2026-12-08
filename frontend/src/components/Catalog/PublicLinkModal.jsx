import { useState, useEffect } from "react";
import Modal from "../ui/Modal";
import { Button } from "../ui/Button";
import { api } from "../../services/api";
import { useApp } from "../../context/AppContext";
import { Spinner } from "../ui/Spinner";
import CatalogQrCard from "./CatalogQrCard";
import { toNameCase } from "../../helpers";

// Genera, muestra y desactiva el enlace público del catálogo. Vive en `settings`, clave
// public_catalog_slug.
//
// El enlace es el nombre de la tienda: /catalogo/el-gran-terminal. No se edita a mano —se
// deriva del nombre configurado— pero tampoco cambia solo cuando la tienda se renombra, que
// dejaría muertos todos los enlaces ya repartidos. Cuando el nombre y el enlace dejan de
// coincidir, aquí se avisa y el comercio decide si lo actualiza.
export default function PublicLinkModal({ open, onClose }) {
    const { notify } = useApp();
    const [token, setToken]     = useState(null);
    const [suggested, setSuggested] = useState(null);
    const [loading, setLoading] = useState(true);
    const [working, setWorking] = useState(false);
    const [confirmRevoke, setConfirmRevoke] = useState(false);
    // Pedidos por WhatsApp. Vive en `settings` igual que el token, así que se lee y se
    // guarda aquí mismo: configurar el enlace y decidir si acepta pedidos es una sola
    // tarea, y mandar al usuario a otra pantalla a medio camino la parte en dos.
    const [whatsapp, setWhatsapp]     = useState("");
    const [ordersOn, setOrdersOn]     = useState(false);
    const [savedWhatsapp, setSavedWhatsapp] = useState("");
    // WhatsApp propio de cada sede: [{ id, name, whatsapp, draft }]. Vacío = el de la empresa.
    const [sedes, setSedes] = useState([]);

    useEffect(() => {
        if (!open) return;
        setLoading(true);
        setConfirmRevoke(false);
        api.catalogLink.branches()
            .then(r => setSedes((r.data || []).map(w => ({ ...w, whatsapp: w.whatsapp || "", draft: w.whatsapp || "" }))))
            .catch(() => setSedes([]));
        Promise.all([api.catalogLink.get(), api.settings.getAll()])
            .then(([link, cfg]) => {
                setToken(link.data?.slug || null);
                setSuggested(link.data?.suggested || null);
                const num = cfg.data?.catalog_whatsapp || "";
                setWhatsapp(num);
                setSavedWhatsapp(num);
                setOrdersOn(cfg.data?.catalog_orders_enabled === "true");
            })
            .catch(e => notify(e.message, "err"))
            .finally(() => setLoading(false));
    }, [open, notify]);

    // Dígitos que quedan tras limpiar el formato; es lo que realmente recibe wa.me.
    const whatsappDigits = whatsapp.replace(/\D/g, "");
    const whatsappValid  = whatsappDigits.length >= 8;

    const saveOrders = async (nextOn, nextNumber = whatsapp) => {
        setWorking(true);
        try {
            await api.settings.update({
                catalog_whatsapp: nextNumber,
                catalog_orders_enabled: nextOn ? "true" : "false",
            });
            setOrdersOn(nextOn);
            setSavedWhatsapp(nextNumber);
            notify(nextOn ? "Pedidos por WhatsApp activados" : "Pedidos desactivados");
        } catch (e) { notify(e.message, "err"); }
        setWorking(false);
    };

    const setDraftSede = (id, draft) => setSedes(p => p.map(w => (w.id === id ? { ...w, draft } : w)));
    // Sede que se está guardando, para su spinner.
    const [guardandoSede, setGuardandoSede] = useState(null);
    const guardarSede = async (w) => {
        setGuardandoSede(w.id);
        try {
            const r = await api.catalogLink.saveBranchWhatsapp(w.id, w.draft);
            const num = r.data?.whatsapp || "";
            setSedes(p => p.map(x => (x.id === w.id ? { ...x, whatsapp: num, draft: num } : x)));
            notify(num ? `WhatsApp de ${toNameCase(w.name)} guardado` : `${toNameCase(w.name)} usará el número general`);
        } catch (e) { notify(e.message, "err"); }
        setGuardandoSede(null);
    };

    const url = token ? `${window.location.origin}/catalogo/${token}` : "";

    const generate = async () => {
        setWorking(true);
        try {
            const r = await api.catalogLink.create();
            setToken(r.data.slug);
            setSuggested(r.data.suggested || null);
            notify(token ? "Enlace actualizado. El anterior dejó de funcionar." : "Enlace creado");
        } catch (e) { notify(e.message, "err"); }
        setWorking(false);
        setConfirmRevoke(false);
    };

    // El enlace publicado quedó con el nombre viejo de la tienda. El sufijo que se agrega
    // cuando otra empresa ya tenía ese nombre (-2, -3) no cuenta como desactualizado: ese
    // enlace SÍ corresponde al nombre actual.
    const outdated = !!token && !!suggested && token !== suggested
        && !new RegExp(`^${suggested}-([0-9]{1,2}|[0-9a-f]{4})$`).test(token);

    const revoke = async () => {
        setWorking(true);
        try {
            await api.catalogLink.revoke();
            setToken(null);
            notify("Enlace desactivado");
        } catch (e) { notify(e.message, "err"); }
        setWorking(false);
        setConfirmRevoke(false);
    };

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(url);
            notify("Enlace copiado");
        } catch {
            notify("No se pudo copiar. Selecciónalo manualmente.", "err");
        }
    };

    return (
        <Modal open={open} onClose={onClose} title="Catálogo público" width={480}>
            <div className="space-y-4">
                <p className="text-[12px] font-semibold text-content-muted leading-relaxed">
                    Un enlace para compartir con tus clientes. Muestra nombre, foto, categoría y
                    precio de los productos que hayas marcado como públicos, e indica si están
                    agotados — nunca la cantidad en inventario, ni costos, ni ningún otro dato del
                    negocio.
                </p>

                {loading ? (
                    <div className="py-8 text-center text-[12px] font-bold text-content-subtle">
                        Cargando...
                    </div>
                ) : token ? (
                    <>
                        <div className="rounded-xl border border-brand-500/30 bg-brand-500/5 p-3 space-y-2">
                            <div className="text-[10px] font-bold uppercase tracking-widest text-brand-500">
                                Enlace activo
                            </div>
                            <div className="text-[12px] font-semibold text-content dark:text-white break-all leading-relaxed">
                                {url}
                            </div>
                            <div className="flex gap-2 pt-1">
                                <Button onClick={copy} className="h-8 px-3 text-[11px] shadow-none flex-1">
                                    Copiar enlace
                                </Button>
                                <Button
                                    onClick={() => window.open(url, "_blank", "noopener")}
                                    variant="ghost"
                                    className="h-8 px-3 text-[11px] shadow-none border border-border dark:border-white/10"
                                >
                                    Abrir
                                </Button>
                            </div>
                        </div>

                        <CatalogQrCard url={url} slug={token} />

                        {outdated && (
                            <div className="rounded-xl border border-warning/40 bg-warning/5 p-3 space-y-2">
                                <div className="text-[10px] font-bold uppercase tracking-widest text-warning">
                                    El enlace no coincide con el nombre
                                </div>
                                <p className="text-[12px] font-semibold text-content-muted leading-relaxed">
                                    Cambiaste el nombre de la tienda. El enlace de arriba sigue funcionando;
                                    si lo actualizas a <span className="text-content dark:text-white">/catalogo/{suggested}</span>,
                                    el anterior deja de servir y hay que repartirlo de nuevo.
                                </p>
                                <button
                                    onClick={generate}
                                    disabled={working}
                                    className="h-8 px-3 rounded-lg bg-warning text-black text-[11px] font-bold disabled:opacity-50 flex items-center gap-2"
                                >
                                    {working && <Spinner className="h-3.5 w-3.5" />}
                                    Actualizar enlace
                                </button>
                            </div>
                        )}

                        {/* ── Pedidos por WhatsApp ── */}
                        <div className="rounded-xl border border-border dark:border-white/10 p-3 space-y-3">
                            <div className="flex items-start justify-between gap-3">
                                <div>
                                    <div className="text-[12px] font-medium text-content-subtle">
                                        Pedidos por WhatsApp
                                    </div>
                                    <p className="text-[12px] font-semibold text-content-muted leading-relaxed mt-1">
                                        El cliente arma un carrito y te lo envía por WhatsApp. No genera
                                        ninguna venta ni aparta inventario: la gestionas tú.
                                    </p>
                                </div>
                                <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-0.5">
                                    <input
                                        type="checkbox"
                                        className="sr-only peer"
                                        checked={ordersOn}
                                        disabled={working || (!ordersOn && !whatsappValid)}
                                        onChange={e => saveOrders(e.target.checked)}
                                    />
                                    <div className="w-9 h-5 bg-border/50 dark:bg-white/10 rounded-full peer peer-focus:outline-none peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-brand-500 peer-disabled:opacity-40" />
                                </label>
                            </div>

                            <div>
                                <label className="text-[12px] font-medium text-content-subtle">
                                    Número con código de país
                                </label>
                                <div className="flex gap-2 mt-1">
                                    <input
                                        value={whatsapp}
                                        onChange={e => setWhatsapp(e.target.value)}
                                        placeholder="58 414 5550000"
                                        className="input h-8 text-[12px] flex-1"
                                    />
                                    <button
                                        onClick={() => saveOrders(ordersOn, whatsapp)}
                                        disabled={working || !whatsappValid || whatsapp === savedWhatsapp}
                                        className="h-8 px-3 rounded-lg btn-accent text-[11px] font-bold disabled:opacity-40"
                                    >
                                        Guardar
                                    </button>
                                </div>
                                <p className="text-[11px] font-semibold text-content-subtle mt-1.5 leading-relaxed">
                                    {whatsapp && !whatsappValid
                                        ? "Número incompleto: hacen falta al menos 8 dígitos."
                                        : whatsappValid
                                        ? `Los pedidos llegarán a wa.me/${whatsappDigits}`
                                        : "Sin número no se pueden activar los pedidos."}
                                </p>
                            </div>

                            {/* Con varias sedes, cada una puede atender su propio WhatsApp: el
                                cliente escribe al de la sucursal donde pidió. */}
                            {sedes.length > 1 && (
                                <div className="pt-3 border-t border-border/60 dark:border-white/[0.06]">
                                    <div className="text-[12px] font-medium text-content-subtle">Número por sucursal</div>
                                    <p className="text-[11px] font-semibold text-content-subtle mt-0.5 leading-relaxed">
                                        Opcional. Vacío, la sucursal usa el número de arriba.
                                    </p>
                                    <div className="mt-2 space-y-2">
                                        {sedes.map(w => {
                                            const digitos = w.draft.replace(/\D/g, "");
                                            const invalido = !!w.draft.trim() && digitos.length < 8;
                                            const sucio = w.draft !== w.whatsapp;
                                            return (
                                                <div key={w.id}>
                                                    <div className="flex items-center gap-2">
                                                        <span className="w-28 shrink-0 text-[12px] font-semibold text-content dark:text-white truncate" title={toNameCase(w.name)}>
                                                            {toNameCase(w.name)}
                                                        </span>
                                                        <input
                                                            value={w.draft}
                                                            onChange={e => setDraftSede(w.id, e.target.value)}
                                                            placeholder={whatsappDigits || "58 414 5550000"}
                                                            inputMode="tel"
                                                            autoComplete="off"
                                                            className="input h-8 text-[12px] flex-1 min-w-0"
                                                        />
                                                        <button
                                                            onClick={() => guardarSede(w)}
                                                            disabled={!sucio || invalido || guardandoSede !== null}
                                                            className="h-8 px-3 rounded-lg btn-accent text-[11px] font-bold disabled:opacity-40 flex items-center gap-1.5"
                                                        >
                                                            {guardandoSede === w.id && <Spinner className="h-3 w-3" />}
                                                            Guardar
                                                        </button>
                                                    </div>
                                                    {invalido && (
                                                        <p className="text-[11px] font-semibold text-danger mt-1 pl-[120px]">Faltan dígitos: con código de país.</p>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* El enlace ya no es un secreto que se pueda rotar: lleva el nombre de
                            la tienda, así que la única forma de dejar de publicar es apagar el
                            catálogo. Decirlo aquí evita que alguien crea que el enlace protege
                            algo por ser difícil de adivinar. */}
                        <div className="rounded-xl border border-border dark:border-white/10 p-3 space-y-2">
                            <div className="text-[12px] font-medium text-content-subtle">
                                Dejar de publicar
                            </div>
                            {confirmRevoke ? (
                                <div className="space-y-2">
                                    <p className="text-[12px] font-semibold text-danger">
                                        El catálogo dejará de estar disponible para todos. ¿Continuar?
                                    </p>
                                    <div className="flex gap-2">
                                        <button
                                            onClick={revoke}
                                            disabled={working}
                                            className="h-8 px-3 rounded-lg bg-danger text-white text-[11px] font-bold disabled:opacity-50"
                                        >
                                            Desactivar
                                        </button>
                                        <button
                                            onClick={() => setConfirmRevoke(false)}
                                            className="h-8 px-3 rounded-lg text-[11px] font-bold text-content-subtle"
                                        >
                                            Cancelar
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <>
                                    <p className="text-[12px] font-semibold text-content-muted leading-relaxed">
                                        El enlace lleva el nombre de tu tienda, así que cualquiera que lo
                                        escriba entra. Para que deje de verse hay que desactivar el catálogo.
                                    </p>
                                    <button
                                        onClick={() => setConfirmRevoke(true)}
                                        className="text-[12px] font-bold text-danger hover:underline"
                                    >
                                        Desactivar catálogo
                                    </button>
                                </>
                            )}
                        </div>
                    </>
                ) : (
                    <div className="rounded-xl border border-border dark:border-white/10 p-5 text-center space-y-3">
                        <p className="text-[12px] font-semibold text-content-muted">
                            Todavía no has creado el enlace.
                        </p>
                        <Button onClick={generate} disabled={working} className="h-9 px-5 text-[12px] shadow-none">
                            {working ? "Creando..." : "Crear enlace"}
                        </Button>
                    </div>
                )}
            </div>
        </Modal>
    );
}