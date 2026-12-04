import { useState, useEffect, useCallback } from "react";
import { api } from "../services/api";
import Page from "./ui/Page";
import { Button } from "./ui/Button";
import Segmented from "./ui/Segmented";
import StatusMark from "./ui/StatusMark";
import ConfirmModal from "./ui/ConfirmModal";
import FiscalReportModal from "./cobro/FiscalReportModal";
import { RowIcon } from "./ui/Ledger";
import { resolveImageUrl } from "../helpers";
import { applyBrandColor, clearBrandColor, DEFAULT_BRAND } from "../helpers/brandColor";
import { useApp, formatosPorSucursal, formatoDeSucursal } from "../context/AppContext";
import StorefrontSettings from "./Settings/StorefrontSettings";
import WebOrdersSettings from "./Settings/WebOrdersSettings";
import AsistenteIASettings from "./Settings/AsistenteIASettings";
import { verificarAgenteFiscal, emitirReporteX, emitirReporteZ, configurarPuertoFiscal, probarImpresoraFiscal } from "../services/fiscalBridge";

// El respaldo es de la base entera, no de una empresa: solo el superusuario. El backend
// lo exige igual (ver routes/backup.js); esto es para no ofrecer una pestaña que va a
// responder 403.
const SECTIONS = [
    ["empresa", "Empresa"],
    ["suscripcion", "Mi suscripción"],
    ["factura", "Factura"],
    // Cómo trabaja la caja. Cada opción nace apagada en las empresas que ya existían: nadie
    // amanece con su POS cambiado.
    ["pos", "Punto de venta"],
    // Reglas de cuentas por cobrar (plazo de crédito, tope de exoneración): no son del papel.
    ["credito", "Crédito y cobranza"],
    // Contenido del catálogo público: banners, anuncio y menú destacado. Va aquí y no en el
    // módulo Catálogo porque es configuración de la tienda, no gestión de productos.
    ["vitrina", "Vitrina"],
    // Entrega (retiro, delivery por zonas) y qué métodos de cada cuenta se publican para que el
    // cliente pague su pedido del catálogo.
    ["pedidos_web", "Pedidos web"],
    ["respaldo", "Respaldo", { superuserOnly: true }],
    // Llave del proveedor de IA: es de la plataforma, no de la empresa (ver AsistenteIASettings).
    ["asistente", "Asta (IA)", { superuserOnly: true }],
];

// [clave, rótulo, tipo, ejemplo, opcional]. Lo opcional se dice a la derecha del rótulo y no
// dentro de él: "Slogan (opcional)" competía con el nombre del campo.
const FIELDS_IDENTIDAD = [
    ["store_name", "Nombre o razón social", "text", "Ej: Distribuidora El Sol C.A."],
    ["store_rif", "RIF", "text", "Ej: J-12345678-9"],
    ["store_slogan", "Slogan", "text", "Ej: Calidad garantizada", true],
    ["store_website", "Sitio web", "text", "www.mitienda.com", true],
];
const FIELDS_CONTACTO = [
    ["store_address", "Dirección fiscal", "text", "Av. Principal, Local 1"],
    ["store_city", "Ciudad y estado", "text", "Caracas, Miranda"],
    ["store_phone", "Teléfono", "tel", "0212-555-0000"],
    ["store_phone2", "Teléfono 2", "tel", "", true],
    ["store_email", "Correo electrónico", "email", "contacto@mitienda.com", true],
];


const SECTION = "bg-white dark:bg-white/[0.04] rounded-2xl border border-border/60 dark:border-white/[0.06] shadow-card dark:shadow-none";
const INPUT = "w-full h-10 px-3 rounded-lg border border-border dark:border-white/10 bg-white dark:bg-white/[0.04] text-[13px] font-medium text-content dark:text-white placeholder:text-content-subtle/50 dark:placeholder:text-white/25 focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 transition-colors";

// Lo que se compara para saber si hay cambios sin guardar. El logo queda fuera: se sube y se
// guarda en el acto, no espera al botón.
const snap = (s) => {
    const { logo_url, logo_filename, ...rest } = s || {};
    return JSON.stringify(rest);
};

export default function SettingsTab({ notify }) {
    // La tasa vive en Monedas, su propio módulo; acá solo se necesita el símbolo de la
    // moneda base para el tope de exoneración, que ya trae el contexto global.
    const { loadSettings, employee, baseCurrency, company, sucursales = [] } = useApp();
    const [settings, setSettings] = useState({});
    const [saved, setSaved] = useState(snap({}));
    const [companyInfo, setCompanyInfo] = useState(null);
    // Vitrina es el extra del catálogo público: no viene incluido para todas las empresas,
    // lo enciende el superusuario por empresa (ver CompanyModal). Mientras no se sepa si
    // esta empresa lo tiene, la pestaña se queda oculta — mostrarla y ocultarla al llegar
    // la respuesta se ve peor que un instante sin ella.
    const visibleSections = SECTIONS.filter(([key, , opts]) => {
        if (opts?.superuserOnly) return !!employee?.is_superuser;
        if (key === "vitrina") return !!companyInfo?.catalog_enabled;
        // Extra aparte del catálogo: no todas las tiendas lo tienen.
        if (key === "pedidos_web") return !!companyInfo?.catalog_enabled && !!companyInfo?.pedidos_web_enabled;
        return true;
    });
    const [loading, setLoading] = useState(false);
    const [section, setSection] = useState("empresa");

    const load = async () => {
        try {
            const sRes = await api.settings.getAll();
            setSettings(sRes.data);
            setSaved(snap(sRes.data));
            if (sRes.company) setCompanyInfo(sRes.company);
        } catch (e) { notify(e.message, "err"); }
    };

    useEffect(() => { load(); }, []);

    // ── Estado y utilidades de la Máquina Fiscal SENIAT (The Factory HKA) ──
    const [agenteStatus, setAgenteStatus] = useState(null);
    const [loadingAgente, setLoadingAgente] = useState(false);
    const [accionFiscalLoading, setAccionFiscalLoading] = useState(false);
    const [confirmModalZ, setConfirmModalZ] = useState(false);
    const [reporteModalData, setReporteModalData] = useState(null);

    const checkAgente = useCallback(async () => {
        setLoadingAgente(true);
        try {
            const st = await verificarAgenteFiscal();
            setAgenteStatus(st);
        } catch {
            setAgenteStatus({ online: false });
        } finally {
            setLoadingAgente(false);
        }
    }, []);

    useEffect(() => {
        if (section === "factura" && companyInfo?.fiscal_enabled) {
            checkAgente();
        }
    }, [section, checkAgente, companyInfo?.fiscal_enabled]);

    // Resultado de preguntarle a la máquina (no solo al agente) si responde.
    const [pruebaImpresora, setPruebaImpresora] = useState(null);
    const [probandoImpresora, setProbandoImpresora] = useState(false);
    const handleProbarImpresora = async () => {
        setProbandoImpresora(true);
        setPruebaImpresora(null);
        try {
            const res = await probarImpresoraFiscal();
            setPruebaImpresora({ ok: true, msg: res.mensaje });
        } catch (e) {
            setPruebaImpresora({ ok: false, msg: e.message });
        } finally {
            setProbandoImpresora(false);
        }
    };

    const handleCambiarPuerto = async (p) => {
        try {
            await configurarPuertoFiscal(p);
            notify(`Puerto fiscal configurado a ${p}`);
            checkAgente();
        } catch (e) {
            notify(e.message, "err");
        }
    };

    const handleReporteX = async () => {
        setAccionFiscalLoading(true);
        try {
            const res = await emitirReporteX();
            setReporteModalData(res);
        } catch (e) {
            notify(e.message, "err");
        } finally {
            setAccionFiscalLoading(false);
        }
    };

    const ejecutarReporteZ = async () => {
        setAccionFiscalLoading(true);
        try {
            const res = await emitirReporteZ();
            setConfirmModalZ(false);
            setReporteModalData(res);
        } catch (e) {
            notify(e.message, "err");
        } finally {
            setAccionFiscalLoading(false);
        }
    };

    const saveSettings = async () => {
        setLoading(true);
        try {
            const { logo_url, logo_filename, ...rest } = settings;
            await api.settings.update(rest);
            setSaved(snap(settings));
            loadSettings();
            notify("Configuración guardada correctamente");
        } catch (e) { notify(e.message, "err"); }
        finally { setLoading(false); }
    };

    // Empresa y Factura comparten un mismo guardado: el aviso dice si quedó algo pendiente
    // aunque se haya cambiado de pestaña entre medio.
    const dirty = snap(settings) !== saved;

    // El color se pinta en el sistema mientras se elige: la vista previa real es la interfaz
    // entera, no un cuadrito. Si se sale sin guardar, al recargar vuelve el color guardado.
    const previewBrand = (hex) => {
        setSettings(p => ({ ...p, brand_color: hex }));
        if (hex) applyBrandColor(hex); else clearBrandColor();
    };

    const uploadLogo = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const res = await api.settings.uploadLogo(file);
            setSettings(p => ({ ...p, logo_url: res.logo_url }));
            notify("Logo actualizado correctamente");
        } catch (e) { notify(e.message, "err"); }
    };

    // ── Backup ─────────────────────────────────────────────────
    const [backups, setBackups] = useState([]);
    const [backupLoading, setBackupLoading] = useState(false);
    const [triggering, setTriggering] = useState(false);

    const loadBackups = useCallback(async () => {
        setBackupLoading(true);
        try {
            const r = await api.backup.list();
            setBackups(r.data || []);
        } catch { } finally { setBackupLoading(false); }
    }, []);

    useEffect(() => { if (section === "respaldo") loadBackups(); }, [section]);

    const triggerBackup = async () => {
        setTriggering(true);
        try {
            await api.backup.trigger();
            notify("Respaldo iniciado. Actualiza la lista en unos segundos.");
            setTimeout(loadBackups, 5000);
        } catch (e) { notify(e.message, "err"); }
        finally { setTriggering(false); }
    };

    const deleteBackup = async (filename) => {
        try {
            await api.backup.remove(filename);
            notify("Respaldo eliminado");
            loadBackups();
        } catch (e) { notify(e.message, "err"); }
    };

    const fmtSize = (bytes) => {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    };

    const fmtDate = (d) => new Date(d).toLocaleString("es-VE", { dateStyle: "short", timeStyle: "short" });

    const set = (key) => (e) => setSettings(p => ({ ...p, [key]: e.target.value }));
    const campo = ([key, label, type, placeholder, opcional], className = "") => (
        <Campo key={key} label={label} hint={opcional ? "Opcional" : null} className={className}>
            <input type={type} placeholder={placeholder} value={settings[key] || ""} onChange={set(key)} className={INPUT} />
        </Campo>
    );

    // Barra de guardado, fija al pie de la página: antes el botón quedaba al final del
    // formulario, a un lado, y no había forma de saber si algo quedó sin guardar.
    // Va fuera del área que se desplaza, no como sticky dentro de ella: el sticky respetaba el
    // relleno del contenedor y en el móvil flotaba a media altura, más angosta que la pantalla
    // y con el formulario asomando por debajo. Los márgenes negativos anulan el relleno de Page.
    const barraGuardar = (
        <div className="shrink-0 -mx-3 sm:-mx-4 -mb-2 px-4 py-2.5 bg-white dark:bg-surface-dark-2 border-t border-border/60 dark:border-white/[0.06] flex items-center justify-end gap-3">
            {dirty ? (
                <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-amber-700 dark:text-amber-400">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    Cambios sin guardar
                </span>
            ) : (
                <span className="text-[13px] text-content-subtle">Todo guardado</span>
            )}
            <Button onClick={saveSettings} loading={loading} disabled={!dirty}>
                Guardar cambios
            </Button>
        </div>
    );

    const subheader = (
        <div className="flex gap-1 px-4 border-b border-border/20 dark:border-white/5 overflow-x-auto scrollbar-hide">
            {visibleSections.map(([key, label]) => (
                <button
                    key={key}
                    onClick={() => setSection(key)}
                    className={`shrink-0 text-[13px] font-semibold border-b-2 px-3 py-2.5 transition-all ${section === key
                        ? "border-brand-500 text-brand-700 dark:text-brand-300"
                        : "border-transparent text-content-subtle dark:text-white/30 hover:text-content dark:hover:text-white"
                        }`}
                >
                    {label}
                </button>
            ))}
        </div>
    );

    const headerOn = (settings.receipt_show_header || "true") === "true";
    // Máquina fiscal: extra que enciende el superusuario en Empresas. Aquí solo se configura el
    // agente de la caja; la tienda no puede activarla ni apagarla.
    const fiscalOn = !!companyInfo?.fiscal_enabled;
    // Formato de entrega de cada sucursal. Sin elección vale el de la empresa (Empresas, lo pone
    // el superusuario); elegir aquí lo deja guardado para esa sucursal.
    const formatoDe = (id) => formatoDeSucursal(settings, companyInfo, id);
    const elegirFormato = (id, f) => setSettings(p => ({
        ...p,
        print_format_by_warehouse: JSON.stringify({ ...formatosPorSucursal(p), [id]: f }),
    }));
    // El ancho del rollo solo importa si alguna sucursal imprime ticket.
    const algunaConTicket = sucursales.length ? sucursales.some(w => formatoDe(w.id) === "ticket") : formatoDe(null) === "ticket";
    // Sin la clave guardada es "apagado": así siguen las empresas que ya existían. Las nuevas
    // la reciben encendida al darse de alta (ver controllers/companies.js).
    const reviewOn = settings.pos_review_checkout === "true";
    // Sin la clave guardada es "encendido", igual que en el servidor (services/cashSessions/
    // turnoCaja.js): un cobro sin turno no entra en ningún cierre, para ninguna empresa.
    const exigeTurnoOn = settings.caja_exige_turno !== "false";
    // Comisiones: la venta no se factura sin vendedor. Apagado, el vendedor es opcional.
    const exigirVendedorOn = settings.pos_require_seller === "true";
    const cocinaAlCobrarOn = settings.pos_kitchen_on_charge === "true";
    // Sin la clave guardada vale lo mismo que en el servidor: encendido en un restaurante (ver
    // services/products/recipeStock.js).
    const sinInsumoOn = settings.recetas_vender_sin_insumo !== "false";
    const fxCobroOn = settings.pos_fx_cobro === "true";
    const avanceOn = settings.pos_cash_advance === "true";
    const usados   = companyInfo?.current_users || 0;
    const maximo   = companyInfo?.max_users;
    const estado   = companyInfo?.subscription_status || "Demo";
    const ESTADO_MAP = {
        Activa:    { label: "Activa",    tone: "success", quiet: "check" },
        Ilimitado: { label: "Ilimitada", tone: "success", quiet: "check" },
        Demo:      { label: "Demo",      tone: "warning" },
    };

    return (
        <Page module="Sistema" title="Configuración general" subheader={subheader}>
            {/* En el móvil sin relleno lateral propio: Page ya pone 12px y sumados eran 28. */}
            {/* ── Vitrina ── trae su propia área de desplazamiento y su barra de guardado: guarda
                sus claves aparte (ver StorefrontSettings) y no comparte el botón de abajo. */}
            {section === "vitrina" && <StorefrontSettings notify={notify} />}
            {section !== "vitrina" && <div className="flex-1 min-h-0 overflow-auto custom-scrollbar py-3 sm:p-4">

                {/* ── Empresa ──
                    Todo a la vista sin bajar: los dos formularios lado a lado y, debajo, la imagen
                    de la marca en tres tarjetas. Apilado en una columna angosta sobraba media
                    pantalla a la derecha y había que desplazarse para llegar al final. */}
                {section === "empresa" && (
                    <div>
                        <div className="grid gap-4 lg:grid-cols-2">
                            <Seccion titulo="Identidad legal" detalle="Sale en el encabezado de tickets, facturas y del catálogo público." className="h-full">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {campo(FIELDS_IDENTIDAD[0], "sm:col-span-2")}
                                    {campo(FIELDS_IDENTIDAD[1])}
                                    {campo(FIELDS_IDENTIDAD[3])}
                                    {campo(FIELDS_IDENTIDAD[2], "sm:col-span-2")}
                                </div>
                            </Seccion>

                            <Seccion titulo="Contacto y ubicación" detalle="La dirección fiscal y los teléfonos que ven tus clientes." className="h-full">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {campo(FIELDS_CONTACTO[0], "sm:col-span-2")}
                                    {FIELDS_CONTACTO.slice(1).map(f => campo(f))}
                                </div>
                            </Seccion>
                        </div>

                        <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                            {/* Logo: la imagen y su acción en una sola fila. */}
                            <Seccion titulo="Logotipo" detalle="PNG, JPG o WebP, hasta 2 MB. Se guarda al elegirlo." className="h-full">
                                <label className="cursor-pointer group flex items-center gap-4">
                                    <div className="w-32 h-20 shrink-0 bg-surface-2 dark:bg-white/[0.04] border border-dashed border-border dark:border-white/15 rounded-xl flex items-center justify-center overflow-hidden group-hover:border-content-subtle/60 transition-colors">
                                        {settings.logo_url
                                            ? <img src={resolveImageUrl(settings.logo_url)} alt="Logotipo" className="max-w-full max-h-full object-contain p-2" />
                                            : <svg className="w-6 h-6 text-content-subtle" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}><path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>}
                                    </div>
                                    <span className="min-w-0">
                                        <span className="block text-[13px] font-medium text-content dark:text-white group-hover:underline">
                                            {settings.logo_url ? "Cambiar logotipo" : "Subir logotipo"}
                                        </span>
                                        <span className="block text-[12px] text-content-subtle">Toca para elegir una imagen.</span>
                                    </span>
                                    <input type="file" accept="image/*" onChange={uploadLogo} className="hidden" />
                                </label>
                            </Seccion>

                            {/* Color de marca */}
                            <Seccion titulo="Color de la marca" detalle="Se aplica a todo el sistema y al catálogo público." className="h-full">
                                <div className="flex items-center gap-2.5">
                                    <label className="relative shrink-0 cursor-pointer" title="Elegir color">
                                        <span
                                            className="block w-10 h-10 rounded-lg border border-black/10 dark:border-white/15"
                                            style={{ backgroundColor: settings.brand_color || DEFAULT_BRAND }}
                                        />
                                        <input
                                            type="color"
                                            value={settings.brand_color || DEFAULT_BRAND}
                                            onChange={e => previewBrand(e.target.value)}
                                            className="absolute inset-0 opacity-0 w-full h-full cursor-pointer"
                                        />
                                    </label>
                                    <input
                                        type="text"
                                        value={settings.brand_color || ""}
                                        placeholder={DEFAULT_BRAND}
                                        onChange={e => {
                                            const v = e.target.value.trim();
                                            // Se escribe siempre para no bloquear el tecleo, pero solo se pinta
                                            // cuando el hex ya está completo.
                                            setSettings(p => ({ ...p, brand_color: v }));
                                            if (/^#?[0-9a-fA-F]{6}$/.test(v)) applyBrandColor(v);
                                        }}
                                        className={`${INPUT} flex-1 min-w-0 tabular-nums uppercase`}
                                    />
                                    {/* Muestra en vivo: así se ven un botón y un enlace con este color. */}
                                    <span className="btn-accent shrink-0 h-10 px-4 rounded-lg text-[13px] font-semibold inline-flex items-center pointer-events-none">Botón</span>
                                </div>

                                <div className="mt-3 flex items-center justify-between gap-3">
                                    <span className="text-[12px] text-content-subtle">
                                        Los tonos claros y oscuros se derivan solos.
                                    </span>
                                    {settings.brand_color && (
                                        <button
                                            type="button"
                                            onClick={() => previewBrand("")}
                                            className="shrink-0 h-8 px-2.5 -mr-2.5 rounded-lg inline-flex items-center gap-1.5 text-[12px] font-medium text-content-subtle hover:text-content dark:hover:text-white hover:bg-surface-2 dark:hover:bg-white/[0.05] transition-colors"
                                        >
                                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" /></svg>
                                            Color original
                                        </button>
                                    )}
                                </div>
                            </Seccion>

                            {/* Vista previa del encabezado del ticket. Imita el papel: centrado y con
                                la dirección en mayúsculas, como sale impreso. */}
                            <Seccion titulo="Así sale en el ticket" className="h-full md:col-span-2 xl:col-span-1">
                                <div className="bg-surface-2 dark:bg-black/30 rounded-xl px-4 py-3 text-center flex flex-col items-center">
                                    {settings.logo_url ? (
                                        <img src={resolveImageUrl(settings.logo_url)} alt="" className="h-7 w-auto mb-1.5 object-contain" />
                                    ) : (
                                        <div className="w-7 h-7 rounded-full border border-dashed border-border mb-1.5" />
                                    )}
                                    <div className="text-[13px] font-semibold text-content dark:text-white leading-tight">{settings.store_name || "Mi tienda C.A."}</div>
                                    <div className="text-[12px] text-content-subtle tabular-nums">{settings.store_rif ? `RIF: ${settings.store_rif}` : "RIF: J-00000000-0"}</div>
                                    {settings.store_slogan && <div className="text-[11px] text-content-subtle italic">"{settings.store_slogan}"</div>}
                                    <div className="mt-1 text-[11px] text-content-subtle uppercase leading-tight">
                                        {settings.store_address || "Calle Principal #1"} · <span className="tabular-nums">{settings.store_phone || "0412-0000000"}</span>
                                    </div>
                                </div>
                            </Seccion>
                        </div>
                    </div>
                )}

                {/* ── Mi suscripción ── */}
                {section === "suscripcion" && (
                    <div className="max-w-2xl space-y-4">
                        <div className={`${SECTION} p-5`}>
                            <div className="flex items-start justify-between gap-4">
                                <div className="min-w-0">
                                    <p className="text-[12px] text-content-subtle">Suscripción y licencia</p>
                                    <h2 className="text-[20px] font-semibold tracking-tight text-content dark:text-white truncate">{companyInfo?.name || "Mi empresa"}</h2>
                                    <p className="text-[13px] text-content-subtle tabular-nums">RIF {companyInfo?.tax_id || "sin registrar"}</p>
                                </div>
                                <StatusMark status={estado} map={{ ...ESTADO_MAP, [estado]: ESTADO_MAP[estado] || { label: estado, tone: "danger" } }} />
                            </div>

                            <dl className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 pt-4 border-t border-border/60 dark:border-white/[0.06]">
                                <div>
                                    <dt className="text-[12px] text-content-subtle">Plan</dt>
                                    <dd className="text-[15px] font-semibold text-content dark:text-white">{companyInfo?.plan_name || "Básico"}</dd>
                                </div>
                                <div>
                                    <dt className="text-[12px] text-content-subtle">Vence</dt>
                                    <dd className="text-[15px] font-semibold text-content dark:text-white tabular-nums">
                                        {companyInfo?.expires_at ? new Date(companyInfo.expires_at).toLocaleDateString("es-VE") : "Sin vencimiento"}
                                    </dd>
                                </div>
                                <div className="sm:col-span-2">
                                    <dt className="flex items-baseline justify-between gap-3">
                                        <span className="text-[12px] text-content-subtle">Usuarios</span>
                                        <span className="text-[13px] font-medium text-content dark:text-white tabular-nums">
                                            {maximo === 0 ? `${usados} · sin límite` : `${usados} de ${maximo || 5}`}
                                        </span>
                                    </dt>
                                    {maximo > 0 && (
                                        <dd className="mt-2 h-1.5 rounded-full bg-surface-3 dark:bg-white/[0.08] overflow-hidden">
                                            <div
                                                className={`h-full rounded-full transition-all ${usados >= maximo ? "bg-amber-500" : "bg-content-subtle/50"}`}
                                                style={{ width: `${Math.min(100, (usados / maximo) * 100)}%` }}
                                            />
                                        </dd>
                                    )}
                                </div>
                            </dl>
                        </div>

                        <p className="flex items-start gap-2.5 px-1 text-[13px] text-content-subtle leading-relaxed">
                            <svg className="w-4 h-4 mt-0.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                            Para renovar la licencia, extender la vigencia o sumar usuarios, contacta al administrador del sistema.
                        </p>
                    </div>
                )}

                {/* ── Factura ──
                    Solo lo que define el papel: cómo se llama, qué impuesto lleva y cómo se
                    imprime. Las reglas de crédito tienen su propia pestaña. */}
                {section === "factura" && (
                    <div>
                        <div className="grid gap-4 lg:grid-cols-2">
                            <Seccion titulo="Documento" detalle="Cómo se llama y qué dice el papel que recibe el cliente." className="h-full">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {/* Cómo se llama el papel que se entrega al cliente. Va primero porque
                                        es lo que el cliente lee: mientras el sistema no esté homologado
                                        ante el SENIAT lo que emite no es una factura fiscal, y decir que
                                        lo es en el documento es afirmar algo que no corresponde. El día
                                        de la homologación se cambia acá y queda parejo en el ticket y en
                                        el carta. */}
                                    <Campo label="Nombre del documento de venta" className="sm:col-span-2">
                                        <input type="text" placeholder="Documento de Venta" value={settings.sales_doc_name || ""} onChange={set("sales_doc_name")} className={INPUT} />
                                    </Campo>
                                    <Campo label="Nombre del impuesto">
                                        <input type="text" placeholder="Ej: IVA" value={settings.tax_name || ""} onChange={set("tax_name")} className={INPUT} />
                                    </Campo>
                                    <Campo label="Tasa de impuesto (%)">
                                        <input type="number" placeholder="16" value={settings.tax_rate || ""} onChange={set("tax_rate")} className={`${INPUT} tabular-nums`} />
                                    </Campo>
                                    <Campo label="Mensaje al pie del ticket" className="sm:col-span-2">
                                        <textarea
                                            rows={2}
                                            placeholder="¡Gracias por su compra!"
                                            value={settings.receipt_footer || ""}
                                            onChange={set("receipt_footer")}
                                            className={`${INPUT} !h-auto py-2.5 resize-none`}
                                        />
                                    </Campo>
                                </div>
                            </Seccion>

                            <Seccion titulo="Impresión" detalle="Qué papel sale al imprimir una venta en cada sucursal." className="h-full">
                                {/* Formato de entrega por sucursal: cada una puede tener su
                                    impresora. Con una sola, una sola fila sin nombre. */}
                                <Campo label={sucursales.length > 1 ? "Formato por sucursal" : "Formato"}>
                                    <div className={sucursales.length > 1 ? "rounded-xl border border-border/70 dark:border-white/[0.08] divide-y divide-border/60 dark:divide-white/[0.06]" : ""}>
                                        {(sucursales.length ? sucursales : [{ id: null, name: "" }]).map(w => (
                                            <div key={w.id ?? "unica"} className={sucursales.length > 1 ? "flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-4 py-3" : ""}>
                                                {sucursales.length > 1 && (
                                                    <span className="text-[13px] font-medium text-content dark:text-white min-w-0 truncate">{w.name}</span>
                                                )}
                                                <Segmented
                                                    value={formatoDe(w.id)}
                                                    onChange={f => w.id != null && elegirFormato(w.id, f)}
                                                    options={[
                                                        { key: "ticket", label: "Ticket" },
                                                        { key: "carta", label: "Hoja carta" },
                                                        { key: "digital", label: "Solo PDF" },
                                                    ]}
                                                    className="self-start sm:self-auto shrink-0"
                                                />
                                            </div>
                                        ))}
                                    </div>
                                    <p className="mt-1.5 text-[12px] text-content-subtle">
                                        Ticket: impresora térmica de la caja. Hoja carta: impresora normal. Solo PDF: sin impresora, el comprobante se guarda para enviarlo.
                                    </p>
                                </Campo>

                                {algunaConTicket && (
                                    <Campo label="Ancho del ticket" className="mt-4">
                                        <Segmented
                                            value={settings.printer_width || "80"}
                                            onChange={v => setSettings(p => ({ ...p, printer_width: v }))}
                                            options={[
                                                { key: "80", label: "80 mm · estándar" },
                                                { key: "58", label: "58 mm · compacta" },
                                            ]}
                                        />
                                    </Campo>
                                )}

                                <div className="mt-4 rounded-xl border border-border/70 dark:border-white/[0.08]">
                                    <Interruptor
                                        titulo="Encabezado de la empresa"
                                        detalle="Logo, nombre, RIF, dirección y teléfonos al inicio del documento. Apágalo si imprimes en papel membretado."
                                        checked={headerOn}
                                        onChange={() => setSettings(p => ({ ...p, receipt_show_header: headerOn ? "false" : "true" }))}
                                    />
                                </div>
                            </Seccion>
                        </div>

                        {/* ── Impresora Fiscal SENIAT (The Factory HKA) ──
                            Solo si la empresa tiene el extra (lo enciende el superusuario en
                            Empresas). Sin él, la sección no existe para la tienda. */}
                        {fiscalOn && (
                        <div className="mt-4">
                            <Seccion
                                titulo="Impresora fiscal SENIAT"
                                detalle="Agente NXUS Bridge en la computadora de la caja, conectado a la máquina The Factory HKA (Bixolon, HKA-112, Dascom)."
                            >
                                <div className="space-y-4">
                                        <div className="p-4 rounded-xl bg-surface-2/60 dark:bg-white/[0.03] border border-border/60 dark:border-white/[0.06] space-y-4">
                                            {/* Estado del Agente */}
                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/50 dark:border-white/[0.06]">
                                                <div>
                                                    <span className="text-[11px] font-semibold uppercase tracking-wider text-content-subtle block">
                                                        Estado del Agente Fiscal
                                                    </span>
                                                    <div className="flex items-center gap-2 mt-1">
                                                        <span className={`w-2.5 h-2.5 rounded-full ${agenteStatus?.online ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
                                                        <span className="text-[13px] font-medium text-content dark:text-white">
                                                            {agenteStatus?.online
                                                                ? `En línea en localhost:5050 · Puerto: ${agenteStatus.puerto || "COM4"}`
                                                                : "Agente no detectado en esta computadora"}
                                                        </span>
                                                    </div>
                                                    {agenteStatus?.online && agenteStatus.modoPrueba && (
                                                        <p className="mt-2 text-[12px] font-medium text-amber-700 dark:text-amber-300">
                                                            El agente está en MODO PRUEBA: no imprime nada en la máquina fiscal y las facturas no quedan en las ventas.
                                                        </p>
                                                    )}
                                                    {pruebaImpresora && (
                                                        <p role="status" className={`mt-2 text-[12px] font-medium ${pruebaImpresora.ok ? "text-success" : "text-danger"}`}>
                                                            {pruebaImpresora.msg}
                                                        </p>
                                                    )}
                                                </div>
                                                <div className="flex items-center gap-2">
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        onClick={checkAgente}
                                                        disabled={loadingAgente}
                                                        className="text-[12px]"
                                                    >
                                                        {loadingAgente ? "Verificando..." : "Verificar conexión"}
                                                    </Button>
                                                    {agenteStatus?.online && !agenteStatus.modoPrueba && (
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            onClick={handleProbarImpresora}
                                                            disabled={probandoImpresora}
                                                            className="text-[12px]"
                                                            title="Le pregunta su estado a la máquina fiscal. Si no está conectada tarda unos 30 segundos en avisar."
                                                        >
                                                            {probandoImpresora ? "Probando impresora..." : "Probar impresora"}
                                                        </Button>
                                                    )}
                                                    <a
                                                        href="http://localhost:5050/descargar"
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg bg-surface-1 dark:bg-white/10 hover:bg-surface-2 text-content dark:text-white border border-border dark:border-white/10 transition-colors"
                                                    >
                                                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                                                        Descargar Agente (.exe)
                                                    </a>
                                                </div>
                                            </div>

                                            {/* Selector de Puerto COM y Botones de Reporte */}
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                                                <div>
                                                    <label className="block text-[13px] font-medium text-content dark:text-white mb-1">
                                                        Puerto Serial de la Impresora
                                                    </label>
                                                    <span className="text-[12px] text-content-subtle block mb-2">
                                                        Puerto COM asignado por Windows al cable USB-Serial.
                                                    </span>
                                                    <Segmented
                                                        value={agenteStatus?.puerto || "COM4"}
                                                        onChange={handleCambiarPuerto}
                                                        options={[
                                                            { key: "COM1", label: "COM1" },
                                                            { key: "COM2", label: "COM2" },
                                                            { key: "COM3", label: "COM3" },
                                                            { key: "COM4", label: "COM4" },
                                                            { key: "COM5", label: "COM5" },
                                                        ]}
                                                    />
                                                </div>

                                                {/* Botones de Control SENIAT: Reporte X y Reporte Z */}
                                                <div>
                                                    <label className="block text-[13px] font-medium text-content dark:text-white mb-1">
                                                        Acciones y Cierres Fiscales SENIAT
                                                    </label>
                                                    <span className="text-[12px] text-content-subtle block mb-2">
                                                        Reporte X (lectura parcial) y Reporte Z (cierre fiscal diario).
                                                    </span>
                                                    <div className="flex gap-2">
                                                        <Button
                                                            variant="secondary"
                                                            size="sm"
                                                            onClick={handleReporteX}
                                                            disabled={accionFiscalLoading}
                                                            className="text-[12px] flex-1"
                                                        >
                                                            Reporte X
                                                        </Button>
                                                        <Button
                                                            variant="primary"
                                                            size="sm"
                                                            onClick={() => setConfirmModalZ(true)}
                                                            disabled={accionFiscalLoading}
                                                            className="text-[12px] flex-1 bg-rose-600 hover:bg-rose-700 text-white"
                                                        >
                                                            Reporte Z (cierre)
                                                        </Button>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                </div>
                            </Seccion>
                        </div>
                        )}

                        {/* Modal de confirmación para Reporte Z */}
                        <ConfirmModal
                            isOpen={confirmModalZ}
                            title="¿Emitir Cierre Fiscal Diario (Reporte Z)?"
                            message="Este comando realiza el CIERRE FISCAL DIARIO obligatorio ante el SENIAT. Asienta todas las ventas del día en la memoria fiscal de la máquina y reinicia los acumuladores diarios para una nueva jornada."
                            type="danger"
                            confirmText={accionFiscalLoading ? "Emitiendo..." : "Emitir Reporte Z"}
                            cancelText="Cancelar"
                            loading={accionFiscalLoading}
                            onConfirm={ejecutarReporteZ}
                            onCancel={() => setConfirmModalZ(false)}
                        />

                        {/* Modal visual del comprobante fiscal (Reporte X o Reporte Z) */}
                        <FiscalReportModal
                            open={!!reporteModalData}
                            onClose={() => setReporteModalData(null)}
                            reportData={reporteModalData}
                            company={company}
                            companyInfo={companyInfo}
                            settings={settings}
                        />
                    </div>
                )}

                {/* ── Punto de venta ── */}
                {section === "pos" && (
                    <div className="grid gap-4 lg:grid-cols-2">
                        <Seccion titulo="Al finalizar la venta" detalle="Qué ve el cajero al pulsar Finalizar venta o F10." className="h-full">
                            <div className="rounded-xl border border-border/70 dark:border-white/[0.08]">
                                <Interruptor
                                    titulo="Revisar el pedido antes de facturar"
                                    detalle="Abre el pedido en pantalla completa para ajustar cantidades, cliente, descuento y recargo antes de emitir. Las teclas no cambian: Enter factura y 2 cotiza."
                                    checked={reviewOn}
                                    onChange={() => setSettings(p => ({ ...p, pos_review_checkout: reviewOn ? "false" : "true" }))}
                                />
                                <div className="border-t border-border/60 dark:border-white/[0.06]" />
                                <Interruptor
                                    titulo="Exigir turno de caja abierto"
                                    detalle="Nadie factura ni cobra sin un turno abierto en la sucursal, tampoco el administrador: así todo lo cobrado entra en un cierre. El turno se abre y se cierra desde la barra superior, en cualquier pantalla."
                                    checked={exigeTurnoOn}
                                    onChange={() => setSettings(p => ({ ...p, caja_exige_turno: exigeTurnoOn ? "false" : "true" }))}
                                />
                                {company?.comisiones_enabled && (
                                    <>
                                        <div className="border-t border-border/60 dark:border-white/[0.06]" />
                                        <Interruptor
                                            titulo="Exigir el vendedor"
                                            detalle="La venta no se factura sin decir quién vendió (F7). Pausarla sí se puede. Apagado, el vendedor es opcional y la venta sin vendedor no paga comisión."
                                            checked={exigirVendedorOn}
                                            onChange={() => setSettings(p => ({ ...p, pos_require_seller: exigirVendedorOn ? "false" : "true" }))}
                                        />
                                    </>
                                )}
                            </div>
                        </Seccion>

                        {/* Propinas (extra de la empresa, ver services/tips): a quién le toca la propina
                            de cada factura. Se copia en la venta al cobrarla: cambiarlo no mueve lo ya
                            cobrado. Sin la clave guardada es "Al mesonero", igual que en el servidor. */}
                        {company?.propinas_enabled && (
                            <Seccion titulo="Propinas" detalle="El recargo de la caja marcado como propina." className="h-full">
                                <div className="rounded-xl border border-border/70 dark:border-white/[0.08] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                    <span className="min-w-0">
                                        <span className="block text-[13px] font-medium text-content dark:text-white">A quién le toca la propina</span>
                                        <span className="block text-[12px] text-content-subtle mt-0.5 leading-snug">
                                            {(settings.propinas_reparto || "mesonero") === "pozo"
                                                ? "Todas las propinas van a un pozo. Al pagarlo se eligen las personas y se reparte en partes iguales, ajustable."
                                                : "Cada propina es del mesonero de la cuenta: el de la tablet, o el que elige la caja al cobrar."}
                                        </span>
                                    </span>
                                    <Segmented className="shrink-0" value={settings.propinas_reparto || "mesonero"}
                                        onChange={v => setSettings(p => ({ ...p, propinas_reparto: v }))}
                                        options={[{ key: "mesonero", label: "Al mesonero" }, { key: "pozo", label: "Pozo" }]} />
                                </div>
                            </Seccion>
                        )}

                        {/* Restaurante donde se cobra antes de pedir (comida rápida, para llevar): lo
                            que la caja cobra sale a la pantalla de cocina. Apagado por defecto: con
                            mesoneros, lo que va a cocina son sus rondas. */}
                        {company?.cocina_enabled && (
                            <Seccion titulo="Cocina" detalle="Comandas, recetas e inventario del restaurante." className="h-full">
                                <div className="rounded-xl border border-border/70 dark:border-white/[0.08]">
                                    <Interruptor
                                        titulo="Enviar a cocina al cobrar"
                                        detalle="Cada venta que se factura en la caja aparece en la pantalla de cocina con sus platos y adicionales. Las cuentas que ya pasaron por cocina (mesoneros, pedidos del catálogo) no se repiten."
                                        checked={cocinaAlCobrarOn}
                                        onChange={() => setSettings(p => ({ ...p, pos_kitchen_on_charge: cocinaAlCobrarOn ? "false" : "true" }))}
                                    />
                                    <div className="border-t border-border/60 dark:border-white/[0.06]" />
                                    <Interruptor
                                        titulo="Vender aunque falte un ingrediente"
                                        detalle="Un plato con receta se vende aunque el sistema diga que no alcanza un insumo: el insumo queda en negativo y el plato nunca sale agotado por inventario. Apagado, la venta se bloquea como en cualquier combo."
                                        checked={sinInsumoOn}
                                        onChange={() => setSettings(p => ({ ...p, recetas_vender_sin_insumo: sinInsumoOn ? "false" : "true" }))}
                                    />
                                    <div className="border-t border-border/60 dark:border-white/[0.06]" />
                                    <label className="flex items-center justify-between gap-4 px-4 py-3">
                                        <span className="min-w-0">
                                            <span className="block text-[13px] font-medium text-content dark:text-white">Meta de food cost</span>
                                            <span className="block text-[12px] text-content-subtle mt-0.5 leading-snug">Lo que puede costar un plato frente a su precio. En Recetas se marca el que la pasa.</span>
                                        </span>
                                        <span className="relative w-24 shrink-0">
                                            <input className={`${INPUT} pr-7 text-right tabular-nums`} inputMode="decimal" autoComplete="off" placeholder="35"
                                                value={String(settings.recetas_food_cost_meta ?? "").replace(".", ",")}
                                                onChange={e => setSettings(p => ({ ...p, recetas_food_cost_meta: e.target.value.replace(/[^\d.,]/g, "").replace(",", ".").slice(0, 5) }))} />
                                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-content-subtle pointer-events-none">%</span>
                                        </span>
                                    </label>
                                    <div className="border-t border-border/60 dark:border-white/[0.06]" />
                                    {/* Pedir desde el QR de la mesa. Sin la clave guardada es "Confirmar", igual que
                                        en el servidor (services/mesaPublica.js). */}
                                    <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                        <span className="min-w-0">
                                            <span className="block text-[13px] font-medium text-content dark:text-white">Pedidos desde el QR de la mesa</span>
                                            <span className="block text-[12px] text-content-subtle mt-0.5 leading-snug">
                                                {(settings.mesa_qr_pedidos || "confirmar") === "directo"
                                                    ? "El pedido del cliente sale a cocina apenas lo envía."
                                                    : (settings.mesa_qr_pedidos || "confirmar") === "apagado"
                                                    ? "El QR solo muestra cómo va el pedido y la cuenta."
                                                    : "El mesonero lo acepta en el mapa de mesas antes de que vaya a cocina: una foto del QR desde la calle no manda pedidos."}
                                            </span>
                                        </span>
                                        <Segmented className="shrink-0" value={settings.mesa_qr_pedidos || "confirmar"}
                                            onChange={v => setSettings(p => ({ ...p, mesa_qr_pedidos: v }))}
                                            options={[{ key: "confirmar", label: "Confirmar" }, { key: "directo", label: "Directo" }, { key: "apagado", label: "Apagado" }]} />
                                    </div>
                                    <div className="border-t border-border/60 dark:border-white/[0.06]" />
                                    {/* Pedido por puesto (sale_items.seat). Apagado por defecto. */}
                                    <Interruptor
                                        titulo="Pedir por puesto"
                                        detalle="El mesonero marca a qué puesto de la mesa va cada plato. La comanda dice «P2 · Pasta» para llevarlo a quien lo pidió, y la cuenta se puede dividir por puesto. Lo que no lleva puesto queda para la mesa."
                                        checked={settings.mesa_por_puesto === "true"}
                                        onChange={() => setSettings(p => ({ ...p, mesa_por_puesto: p.mesa_por_puesto === "true" ? "false" : "true" }))}
                                    />
                                    <div className="border-t border-border/60 dark:border-white/[0.06]" />
                                    {/* Reconocer al cliente en el QR (services/mesaClientes.js). Apagado por defecto. */}
                                    <Interruptor
                                        titulo="Reconocer al cliente en la mesa"
                                        detalle="El QR saluda al cliente por su nombre y le sugiere lo que suele pedir. Si no lo reconoce, le pide su cédula (puede decir «Ahora no»). Un teléfono queda ligado al cliente cuando escribe su cédula o cuando se le cobra una cuenta pedida desde ese teléfono."
                                        checked={settings.mesa_clientes === "true"}
                                        onChange={() => setSettings(p => ({ ...p, mesa_clientes: p.mesa_clientes === "true" ? "false" : "true" }))}
                                    />
                                    <div className="border-t border-border/60 dark:border-white/[0.06]" />
                                    {/* Avisos al teléfono (services/avisosPush.js). Apagado por defecto. */}
                                    <Interruptor
                                        titulo="Avisar al cliente cuando su pedido esté listo"
                                        detalle="Desde el QR de la mesa, el cliente acepta los avisos y le llega una notificación al teléfono cuando la cocina marca su ronda como lista, aunque haya cerrado la página. Gratis. En Android funciona directo; en iPhone solo si agregó la página a su pantalla de inicio."
                                        checked={settings.mesa_avisos === "true"}
                                        onChange={() => setSettings(p => ({ ...p, mesa_avisos: p.mesa_avisos === "true" ? "false" : "true" }))}
                                    />
                                </div>
                            </Seccion>
                        )}

                        <Seccion titulo="Catálogo y clasificación" detalle="Subcategorías opcionales para agrupar productos y analizarlos en reportes." className="h-full">
                            <div className="rounded-xl border border-border/70 dark:border-white/[0.08]">
                                <Interruptor
                                    titulo="Habilitar subcategorías de productos"
                                    detalle="Permite agregar subcategorías dentro de cada categoría, elegirlas en la ficha del producto y consultar el reporte de ventas por subcategoría."
                                    checked={settings.subcategorias_enabled === "true"}
                                    onChange={() => setSettings(p => ({ ...p, subcategorias_enabled: p.subcategorias_enabled === "true" ? "false" : "true" }))}
                                />
                            </div>
                        </Seccion>

                        {/* Cobro a tasa de divisas: opción de cada comercio, apagada por defecto. Sin
                            ella no aparece el interruptor ni al facturar ni al cobrar, y el servidor
                            lo rechaza (services/sales/fxRate.js). */}
                        <Seccion titulo="Cobro en divisas" detalle="Recibir el dólar por encima de la tasa oficial." className="h-full">
                            <div className="rounded-xl border border-border/70 dark:border-white/[0.08]">
                                <Interruptor
                                    titulo="Permitir cobrar a tasa de divisas"
                                    detalle="Al facturar o al cobrar, el cajero escribe la tasa a la que recibe la divisa y el cliente paga menos en dólares; en bolívares paga lo de siempre. Es de contado: si la venta se deja a crédito, pierde la tasa. Además hace falta el permiso «Cobrar a tasa de divisas»."
                                    checked={fxCobroOn}
                                    onChange={() => setSettings(p => ({ ...p, pos_fx_cobro: fxCobroOn ? "false" : "true" }))}
                                />
                            </div>
                        </Seccion>

                        {/* Avances de efectivo: apagados por defecto. Sin la opción no aparece el
                            botón en la caja ni el bloque en el cobro, y el servidor los rechaza
                            (services/cashAdvances). */}
                        <Seccion titulo="Avances de efectivo" detalle="Entregar billetes de la caja y cobrarlos por el punto." className="h-full">
                            <div className="space-y-4">
                                <div className="rounded-xl border border-border/70 dark:border-white/[0.08]">
                                    <Interruptor
                                        titulo="Permitir avances de efectivo"
                                        detalle="El cliente se lleva efectivo de la caja y lo paga por el punto o pago móvil con la comisión encima, solo o junto a una compra. Sale de la caja como egreso y entra como ingreso, sin factura. Además hace falta el permiso «Dar avances de efectivo»."
                                        checked={avanceOn}
                                        onChange={() => setSettings(p => ({ ...p, pos_cash_advance: avanceOn ? "false" : "true" }))}
                                    />
                                </div>
                                {avanceOn && (
                                    <Campo label="Comisión sugerida (%)"
                                        ayuda="Con la que arranca cada avance; el cajero la puede cambiar. Vacío = sin comisión.">
                                        <input type="text" inputMode="decimal" placeholder="0"
                                            value={settings.cash_advance_pct || ""}
                                            onChange={e => setSettings(p => ({ ...p, cash_advance_pct: e.target.value.replace(",", ".").replace(/[^\d.]/g, "").slice(0, 6) }))}
                                            className={`${INPUT} tabular-nums sm:max-w-[200px]`} />
                                    </Campo>
                                )}
                            </div>
                        </Seccion>

                        {/* Ventas con Cashea: apagadas por defecto. Sin la opción no aparece el
                            botón en la caja ni la pestaña en Contabilidad, y el servidor las
                            rechaza (services/cashea). */}
                        <Seccion titulo="Cashea" detalle="Vender con financiamiento de Cashea." className="h-full">
                            <div className="rounded-xl border border-border/70 dark:border-white/[0.08]">
                                <Interruptor
                                    titulo="Permitir ventas con Cashea"
                                    detalle="Al cobrar, el cajero escribe la inicial que le indica Cashea y la cobra como siempre; el resto queda por cobrar a Cashea, no al cliente. Cuando Cashea deposita, se registra en Contabilidad → Cuentas → Cashea y lo que no llegó queda como su comisión."
                                    checked={settings.pos_cashea === "true"}
                                    onChange={() => setSettings(p => ({ ...p, pos_cashea: p.pos_cashea === "true" ? "false" : "true" }))}
                                />
                            </div>
                        </Seccion>

                        {/* Tope de descuento. Mismo criterio que el de exoneración: limita a quien
                            tiene el permiso "Dar descuentos" sin ser administrador. */}
                        <Seccion titulo="Descuentos" detalle="Cuánto puede rebajar un empleado, por línea o en toda la venta." className="h-full">
                            <Campo label="Tope de descuento (%)"
                                ayuda="Vale para el descuento de cada línea y para el de la venta. Aplica a quien tiene el permiso de dar descuentos sin ser administrador; el administrador no tiene tope. Con 0 o vacío no hay límite.">
                                <input type="text" inputMode="decimal" placeholder="0 = sin límite"
                                    value={settings.discount_max_pct || ""}
                                    onChange={e => setSettings(p => ({ ...p, discount_max_pct: e.target.value.replace(",", ".").replace(/[^\d.]/g, "").slice(0, 5) }))}
                                    className={`${INPUT} tabular-nums sm:max-w-[200px]`} />
                            </Campo>
                        </Seccion>
                    </div>
                )}

                {/* ── Crédito y cobranza ──
                    Reglas de cuentas por cobrar: quién puede perdonar deuda y cuándo vence una
                    factura a crédito. Vivían en Factura, pero no tienen que ver con el papel. */}
                {section === "credito" && (
                    <div>
                        <div className="grid gap-4 lg:grid-cols-2">
                            {/* Plazo general de crédito a clientes. La ficha de cada cliente puede
                                tener su excepción; si está vacía, manda este. */}
                            <Seccion titulo="Plazo de crédito" detalle="Cuándo una factura a crédito pasa a estar vencida." className="h-full">
                                <Campo label="Días para pagar"
                                    ayuda="Vale para todos los clientes. Para darle otro plazo a uno en particular, cárgalo en su ficha de Contactos.">
                                    <input type="text" inputMode="numeric" placeholder="0 = de contado"
                                        value={settings.customer_credit_days || ""}
                                        onChange={e => setSettings(p => ({ ...p, customer_credit_days: e.target.value.replace(/\D/g, "").slice(0, 3) }))}
                                        className={`${INPUT} tabular-nums sm:max-w-[200px]`} />
                                </Campo>
                            </Seccion>

                            {/* Tope de exoneración. Solo limita a quien tenga el permiso "Exonerar
                                saldo por cobrar" sin ser administrador: el admin no tiene tope. */}
                            <Seccion titulo="Exoneración de saldos" detalle="Cuánta deuda puede perdonar un empleado por factura." className="h-full">
                                <Campo label={`Tope por factura (${baseCurrency?.symbol || "Ref."})`}
                                    ayuda="Aplica a quien tiene el permiso de exonerar sin ser administrador. El administrador no tiene tope. Con 0 o vacío no hay límite.">
                                    <input type="number" step="0.01" min="0" placeholder="0 = sin límite"
                                        value={settings.forgive_limit || ""} onChange={set("forgive_limit")}
                                        className={`${INPUT} tabular-nums sm:max-w-[200px]`} />
                                </Campo>
                            </Seccion>
                        </div>
                    </div>
                )}

                {section === "pedidos_web" && <WebOrdersSettings notify={notify} />}

                {section === "asistente" && <AsistenteIASettings notify={notify} />}

                {/* ── Respaldo ── */}
                {section === "respaldo" && (
                    <div className="max-w-2xl space-y-4">
                        <div className={`${SECTION} p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4`}>
                            <div className="min-w-0">
                                <p className="text-[14px] font-semibold text-content dark:text-white">Respaldo automático</p>
                                <p className="mt-0.5 text-[13px] text-content-subtle leading-relaxed max-w-md">
                                    Se genera cada 24 horas en la carpeta <code className="px-1.5 py-0.5 rounded bg-surface-2 dark:bg-white/10 text-[12px] text-content dark:text-white">POSSYSTEM/backups/</code> y se conservan los últimos 7 días.
                                </p>
                            </div>
                            <Button onClick={triggerBackup} loading={triggering} className="shrink-0">
                                Respaldar ahora
                            </Button>
                        </div>

                        <div className={`${SECTION} overflow-hidden`}>
                            <div className="px-5 py-3 flex items-center justify-between gap-3 border-b border-border/60 dark:border-white/[0.06]">
                                <p className="text-[14px] font-semibold text-content dark:text-white">
                                    Respaldos disponibles
                                    {backups.length > 0 && <span className="ml-1.5 font-normal text-content-subtle">· {backups.length}</span>}
                                </p>
                                <button
                                    onClick={loadBackups}
                                    disabled={backupLoading}
                                    className="h-8 px-3 -mr-2 rounded-lg inline-flex items-center gap-1.5 text-[13px] font-medium text-content-subtle hover:text-content dark:hover:text-white hover:bg-surface-2 dark:hover:bg-white/[0.05] transition-colors disabled:opacity-50"
                                >
                                    <svg className={`w-4 h-4 ${backupLoading ? "animate-spin" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                                    Actualizar
                                </button>
                            </div>

                            {backupLoading && backups.length === 0 ? (
                                <p className="px-5 py-10 text-center text-[13px] text-content-subtle">Cargando…</p>
                            ) : backups.length === 0 ? (
                                <div className="px-5 py-10 text-center">
                                    <p className="text-[14px] font-semibold text-content dark:text-white">Sin respaldos aún</p>
                                    <p className="text-[13px] text-content-subtle mt-1">El primero se genera al iniciar el servicio.</p>
                                </div>
                            ) : (
                                <ul className="divide-y divide-border/60 dark:divide-white/[0.06]">
                                    {backups.map((b, i) => (
                                        <li key={b.filename} className="pl-5 pr-3 py-3 flex items-center gap-3">
                                            <div className="min-w-0 flex-1">
                                                <p className="text-[13px] font-medium text-content dark:text-white truncate">{b.filename}</p>
                                                <p className="text-[12px] text-content-subtle tabular-nums">
                                                    {fmtDate(b.created_at)} · {fmtSize(b.size)}
                                                </p>
                                            </div>
                                            {i === 0 && <StatusMark status="ultimo" map={{ ultimo: { label: "Último", tone: "success", quiet: "check" } }} />}
                                            <a
                                                href={`${api.backup.download(b.filename)}`}
                                                download={b.filename}
                                                className="btn-outline h-8 px-3 rounded-lg text-[12px] font-medium inline-flex items-center shrink-0"
                                            >
                                                Descargar
                                            </a>
                                            <RowIcon icon="trash" tone="danger" title="Eliminar respaldo" onClick={() => deleteBackup(b.filename)} />
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </div>
                )}

            </div>}
            {["empresa", "factura", "pos", "credito"].includes(section) && barraGuardar}
        </Page>
    );
}

// ── helpers ──────────────────────────────────────────────────────────────────

// Tarjeta de sección: título en caja de oración y una línea que explica para qué sirve.
function Seccion({ titulo, detalle, className = "", children }) {
    return (
        <section className={`${SECTION} p-4 sm:p-5 ${className}`}>
            <div className="mb-4">
                <h3 className="text-[14px] font-semibold text-content dark:text-white">{titulo}</h3>
                {detalle && <p className="text-[12px] text-content-subtle mt-0.5">{detalle}</p>}
            </div>
            {children}
        </section>
    );
}

// Rótulo arriba, "Opcional" a la derecha y, si hace falta, una ayuda debajo del campo.
function Campo({ label, hint, ayuda, className = "", children }) {
    return (
        <div className={`min-w-0 ${className}`}>
            <p className="mb-1.5 flex items-baseline justify-between gap-2">
                <span className="text-[12px] font-medium text-content-subtle">{label}</span>
                {hint && <span className="text-[11px] text-content-subtle/70">{hint}</span>}
            </p>
            {children}
            {ayuda && <p className="mt-1.5 text-[12px] text-content-subtle leading-relaxed">{ayuda}</p>}
        </div>
    );
}

// Fila de interruptor: título, qué implica y el switch. La fila entera es la etiqueta.
function Interruptor({ titulo, detalle, checked, onChange }) {
    return (
        <label className="flex items-center justify-between gap-4 px-4 py-3 cursor-pointer hover:bg-surface-2/60 dark:hover:bg-white/[0.02] rounded-xl transition-colors">
            <span className="min-w-0">
                <span className="block text-[13px] font-medium text-content dark:text-white">{titulo}</span>
                <span className="block text-[12px] text-content-subtle mt-0.5 leading-snug">{detalle}</span>
            </span>
            <span className="relative inline-flex items-center shrink-0">
                <input type="checkbox" className="sr-only peer" checked={!!checked} onChange={onChange} />
                <span className="block w-10 h-6 rounded-full bg-border dark:bg-white/15 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/40 peer-checked:bg-brand-600 dark:peer-checked:bg-brand-500 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:w-5 after:h-5 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-4" />
            </span>
        </label>
    );
}
