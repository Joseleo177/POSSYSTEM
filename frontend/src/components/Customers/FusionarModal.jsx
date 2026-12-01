// Fusionar contactos duplicados (services/customers/fusion.js en el backend): la misma persona
// cargada dos veces. Se busca el otro contacto, se marca cuál se conserva y se ve cómo queda
// antes de confirmar. Las cifras las calcula el servidor; aquí no se suma nada.
//
// Se abre desde la ficha (CustomerDetail) y pide el permiso customers.merge.
import { useEffect, useRef, useState } from "react";
import { api } from "../../services/api";
import { useApp } from "../../context/AppContext";
import { fmtBase, toNameCase } from "../../helpers";
import Modal from "../ui/Modal";
import Money from "../ui/Money";
import Check from "../ui/Check";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";

const CAJA = "rounded-xl border border-border/70 dark:border-white/[0.08]";
const tipoTexto = (tipos) => (tipos.length > 1 ? "Cliente y proveedor" : tipos[0] === "proveedor" ? "Proveedor" : "Cliente");
const cuantos = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

const Flecha = () => (
    <svg className="w-4 h-4 text-content-subtle/60 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
    </svg>
);

// Lo que tiene un contacto: documentos y saldos de cada lado.
function Cuentas({ c, fmt }) {
    const filas = [
        c.cliente && ["Cliente", cuantos(c.cliente.documentos, "venta", "ventas"), c.cliente.saldo, "Te debe"],
        c.proveedor && ["Proveedor", cuantos(c.proveedor.documentos, "compra", "compras"), c.proveedor.saldo, "Le debes"],
    ].filter(Boolean);
    const favor = (c.cliente?.a_favor || 0) + (c.proveedor?.a_favor || 0);
    return (
        <dl className="mt-3 space-y-2">
            {filas.map(([lado, docs, saldo, rotulo]) => (
                <div key={lado} className="flex items-baseline justify-between gap-3 text-[12px] text-content-subtle">
                    <dt>{lado} · <span className="tabular-nums">{docs}</span></dt>
                    <dd className="shrink-0 tabular-nums">
                        {saldo > 0.005
                            ? <>{rotulo} <Money value={fmt(saldo)} className="text-[13px] font-semibold text-content dark:text-white" /></>
                            : "Al día"}
                    </dd>
                </div>
            ))}
            {favor > 0.005 && (
                <div className="flex items-baseline justify-between gap-3 text-[12px] text-content-subtle">
                    <dt>Saldo a favor</dt>
                    <dd><Money value={fmt(favor)} className="text-[13px] font-semibold text-content dark:text-white" /></dd>
                </div>
            )}
        </dl>
    );
}

// Una de las dos opciones de "¿Cuál se conserva?".
function Opcion({ c, activa, onElegir, fmt, disabled }) {
    return (
        <button type="button" role="radio" aria-checked={activa} onClick={onElegir} disabled={disabled}
            className={`w-full text-left p-4 rounded-xl border transition-colors ${activa
                ? "border-brand-500 ring-1 ring-brand-500 bg-brand-500/[0.04]"
                : "border-border dark:border-white/10 hover:bg-surface-2/60 dark:hover:bg-white/[0.03]"}`}>
            <span className="flex items-start gap-3">
                <span className={`mt-0.5 w-[18px] h-[18px] rounded-full border-[1.5px] flex items-center justify-center shrink-0 ${activa ? "border-brand-600 dark:border-brand-500" : "border-content-subtle/60"}`}>
                    {activa && <span className="w-2.5 h-2.5 rounded-full bg-brand-600 dark:bg-brand-500" />}
                </span>
                <span className="min-w-0 flex-1">
                    <span className="block text-[12px] text-content-subtle">{activa ? "Se conserva" : "Se une al otro y desaparece"}</span>
                    <span className="block text-[15px] font-semibold text-content dark:text-white tabular-nums">{c.rif || "Sin documento"}</span>
                    <span className="block text-[13px] text-content dark:text-white break-words">{toNameCase(c.name)}</span>
                    <span className="block text-[12px] text-content-subtle">{tipoTexto(c.tipos)}</span>
                </span>
            </span>
            <Cuentas c={c} fmt={fmt} />
        </button>
    );
}

export default function FusionarModal({ contacto, onClose, onFusionado }) {
    const { baseCurrency, notify } = useApp();
    const fmt = (n) => fmtBase(n, baseCurrency);

    // ── Paso 1: buscar el otro contacto. Sale el mismo nombre ya escrito: los duplicados
    // suelen llamarse igual y cambiar solo en el documento.
    const [buscar, setBuscar] = useState(contacto.name || "");
    const [lista, setLista] = useState(null);
    const [otro, setOtro] = useState(null);

    useEffect(() => {
        if (otro) return;
        let vigente = true;
        const t = setTimeout(async () => {
            try {
                const r = await api.customers.getAll({ search: buscar.trim(), limit: 12, agrupar: 1 });
                if (vigente) setLista((r.data || []).filter(c => c.id !== contacto.id && c.id !== contacto.pareja_id));
            } catch (e) { if (vigente) { setLista([]); notify(e.message, "err"); } }
        }, 300);
        return () => { vigente = false; clearTimeout(t); };
    }, [buscar, otro, contacto.id, contacto.pareja_id]); // eslint-disable-line

    // ── Paso 2: cuál se conserva y cómo queda. La vista previa es de una pareja y un orden
    // concretos: al cambiar cualquiera se descarta, para no confirmar con las cifras de otra.
    const [conservarId, setConservarId] = useState(contacto.id);
    const [previa, setPrevia] = useState(null);
    const [cargando, setCargando] = useState(false);
    const [error, setError] = useState("");
    const [revisado, setRevisado] = useState(false);
    const pedido = useRef(0);

    const cargar = async (conservar, duplicado) => {
        const n = ++pedido.current;
        setCargando(true); setError(""); setRevisado(false); setConservarId(conservar);
        try {
            const r = await api.customers.mergePreview(conservar, duplicado);
            if (n === pedido.current) setPrevia(r.data);
        } catch (e) {
            if (n === pedido.current) { setPrevia(null); setError(e.message); }
        }
        if (n === pedido.current) setCargando(false);
    };
    const elegir = (c) => { setOtro(c); setPrevia(null); cargar(contacto.id, c.id); };
    const volver = () => { pedido.current++; setOtro(null); setPrevia(null); setError(""); setCargando(false); };
    const conservar = (id) => {
        if (id !== conservarId) cargar(id, id === contacto.id ? otro.id : contacto.id);
    };

    const fiscales = previa?.facturas_fiscales || 0;
    const listo = !!previa && !cargando && previa.conservar.id === conservarId && (!fiscales || revisado);

    const fusionar = async () => {
        try {
            const r = await api.customers.merge(previa.conservar.id, {
                duplicado_id: previa.duplicado.id,
                confirmo_fiscal: fiscales > 0 ? revisado : undefined,
            });
            notify(`Contactos fusionados: queda ${toNameCase(r.data.name)}${r.data.rif ? ` · ${r.data.rif}` : ""}`);
            onFusionado(r.data.contacto_id);
        } catch (e) { notify(e.message, "err"); }
    };

    // Las opciones no cambian de sitio al marcar la otra: primero la ficha desde la que se abrió.
    const opciones = previa
        ? [previa.conservar, previa.duplicado].sort((a, b) => (a.id === contacto.id ? -1 : b.id === contacto.id ? 1 : 0))
        : [];
    const res = previa?.resultado;
    const favor = (res?.cliente?.a_favor || 0) + (res?.proveedor?.a_favor || 0);

    return (
        <Modal
            open
            onClose={onClose}
            title="Fusionar contactos"
            width={720}
            footer={otro ? (
                <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
                    <button type="button" onClick={volver} className="btn-outline h-12 sm:h-10 px-5 rounded-lg text-[13px] font-medium">Elegir otro</button>
                    {previa && (
                        <Button onClick={fusionar} disabled={!listo} className="!h-12 sm:!h-10 px-5">
                            {fiscales > 0 && !revisado ? "Confirma la revisión fiscal" : `Fusionar en ${previa.conservar.rif || toNameCase(previa.conservar.name)}`}
                        </Button>
                    )}
                </div>
            ) : null}
        >
            {!otro ? (
                <div className="space-y-3">
                    <p className="text-[13px] text-content-subtle leading-relaxed">
                        ¿Con cuál contacto está repetido <span className="font-medium text-content dark:text-white">{toNameCase(contacto.name)}</span>
                        {contacto.rif && <span className="tabular-nums"> ({contacto.rif})</span>}? En el siguiente paso eliges cuál se conserva.
                    </p>
                    <input value={buscar} onChange={e => setBuscar(e.target.value)} data-autofocus
                        autoComplete="off" spellCheck={false}
                        placeholder="Buscar por nombre, RIF o teléfono" aria-label="Buscar el otro contacto"
                        className="input h-10 w-full text-[13px]" />
                    <div className={`${CAJA} divide-y divide-border/60 dark:divide-white/[0.06] overflow-hidden min-h-[120px]`}>
                        {lista === null ? (
                            <div className="h-[120px] flex items-center justify-center text-content-subtle"><Spinner /></div>
                        ) : lista.length === 0 ? (
                            <div className="px-4 py-8 text-center">
                                <p className="text-[13px] font-medium text-content dark:text-white">No hay otro contacto con esa búsqueda</p>
                                <p className="mt-0.5 text-[12px] text-content-subtle">Prueba con parte del nombre o del documento.</p>
                            </div>
                        ) : lista.map(c => (
                            <button key={c.id} type="button" onClick={() => elegir(c)}
                                className="w-full px-4 py-3 flex items-center gap-3 text-left hover:bg-surface-2/60 dark:hover:bg-white/[0.03] transition-colors">
                                <span className="min-w-0 flex-1">
                                    <span className="block text-[13px] font-semibold text-content dark:text-white truncate">{toNameCase(c.name)}</span>
                                    <span className="block text-[12px] text-content-subtle tabular-nums truncate">
                                        {c.rif || "Sin documento"} · {tipoTexto(c.pareja_id ? ["cliente", "proveedor"] : [c.type])}
                                    </span>
                                </span>
                                <Flecha />
                            </button>
                        ))}
                    </div>
                </div>
            ) : error ? (
                <div className="px-4 py-8 text-center">
                    <p className="text-[13px] font-medium text-content dark:text-white">No se pueden fusionar</p>
                    <p className="mt-1 text-[13px] text-content-subtle leading-relaxed">{error}</p>
                </div>
            ) : !previa ? (
                <div className="h-[220px] flex items-center justify-center text-content-subtle"><Spinner /></div>
            ) : (
                <div className={`space-y-4 transition-opacity ${cargando ? "opacity-60" : ""}`}>
                    <div>
                        <p className="text-[13px] font-semibold text-content dark:text-white mb-2">¿Cuál se conserva?</p>
                        <div role="radiogroup" aria-label="Contacto que se conserva" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {opciones.map(c => (
                                <Opcion key={c.id} c={c} activa={c.id === conservarId} disabled={cargando}
                                    onElegir={() => conservar(c.id)} fmt={fmt} />
                            ))}
                        </div>
                    </div>

                    <div className={`${CAJA} bg-surface-2/60 dark:bg-white/[0.03] px-4 py-3.5`}>
                        <p className="text-[13px] font-semibold text-content dark:text-white">Cómo queda en todas las sucursales</p>
                        <p className="text-[12px] text-content-subtle break-words">
                            {toNameCase(res.name)}{res.rif && <span className="tabular-nums"> · {res.rif}</span>}
                        </p>
                        <dl className="mt-3 grid grid-cols-2 sm:flex sm:flex-wrap gap-x-8 gap-y-3">
                            {res.cliente && (
                                <div>
                                    <dt className="text-[12px] text-content-subtle">Te debe</dt>
                                    <dd><Money value={fmt(res.cliente.saldo)} className="text-[16px] font-semibold text-content dark:text-white" /></dd>
                                    <dd className="text-[12px] text-content-subtle tabular-nums">{cuantos(res.cliente.documentos, "venta", "ventas")}</dd>
                                </div>
                            )}
                            {res.proveedor && (
                                <div>
                                    <dt className="text-[12px] text-content-subtle">Le debes</dt>
                                    <dd><Money value={fmt(res.proveedor.saldo)} className="text-[16px] font-semibold text-content dark:text-white" /></dd>
                                    <dd className="text-[12px] text-content-subtle tabular-nums">{cuantos(res.proveedor.documentos, "compra", "compras")}</dd>
                                </div>
                            )}
                            {favor > 0.005 && (
                                <div>
                                    <dt className="text-[12px] text-content-subtle">Saldo a favor</dt>
                                    <dd><Money value={fmt(favor)} className="text-[16px] font-semibold text-content dark:text-white" /></dd>
                                </div>
                            )}
                        </dl>
                        {previa.avisos.length > 0 && (
                            <ul className="mt-3 pt-3 border-t border-border/60 dark:border-white/[0.06] space-y-1 text-[12px] text-content-subtle">
                                {previa.avisos.map(a => <li key={a}>{a}</li>)}
                            </ul>
                        )}
                    </div>

                    {fiscales > 0 && (
                        <div className="rounded-xl border border-amber-500/40 bg-amber-500/[0.08] px-4 py-3.5">
                            <p className="text-[13px] font-semibold text-content dark:text-white">
                                {cuantos(fiscales, "factura cambia", "facturas cambian")} de datos en el libro de ventas
                            </p>
                            <p className="mt-1 text-[12px] text-content-muted dark:text-white/70 leading-relaxed">
                                {fiscales === 1 ? "Saldrá" : "Saldrán"} a nombre de {toNameCase(res.name)}{res.rif && <span className="whitespace-nowrap"> ({res.rif})</span>}, aunque
                                el papel entregado diga otra cosa y aunque ese mes ya se haya declarado. Consúltalo antes con tu contador.
                            </p>
                            <div className="mt-3 flex items-center gap-2.5 cursor-pointer" onClick={() => setRevisado(v => !v)}>
                                <Check checked={revisado} onChange={setRevisado} title="Ya lo revisé y quiero fusionarlos" />
                                <span className="text-[13px] font-medium text-content dark:text-white">Ya lo revisé y quiero fusionarlos</span>
                            </div>
                        </div>
                    )}

                    <p className="text-[12px] text-content-subtle leading-relaxed">
                        Hazlo solo si es la misma persona o empresa: <span className="font-medium text-content dark:text-white">no se puede deshacer</span>.
                        No cambian los montos, los pagos, las fechas ni los números de factura.
                    </p>
                </div>
            )}
        </Modal>
    );
}
