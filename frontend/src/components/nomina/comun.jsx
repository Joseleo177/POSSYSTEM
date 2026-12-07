import Money from "../ui/Money";
import { useApp } from "../../context/AppContext";

// Piezas compartidas por las pantallas de Nómina.

export const INPUT = "w-full h-10 px-3 rounded-lg border border-border dark:border-white/10 bg-white dark:bg-white/[0.04] text-[13px] font-medium text-content dark:text-white placeholder:text-content-subtle/50 dark:placeholder:text-white/25 focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 transition-colors";
export const LABEL = "text-[12px] font-medium text-content-subtle";
export const BUSCAR = "w-full h-9 pl-9 pr-3 rounded-lg border border-border dark:border-white/10 bg-white dark:bg-white/[0.04] text-[13px] text-content dark:text-white placeholder:text-content-subtle/60 focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20";

export const FRECUENCIAS = [
    { key: "semanal", label: "Semanal", periodo: "semana" },
    { key: "quincenal", label: "Quincenal", periodo: "quincena" },
    { key: "mensual", label: "Mensual", periodo: "mes" },
];
export const porPeriodo = (f) => FRECUENCIAS.find(x => x.key === f)?.periodo || "quincena";

export const DIAS = [
    { key: "lun", corto: "Lun", largo: "Lunes" },
    { key: "mar", corto: "Mar", largo: "Martes" },
    { key: "mie", corto: "Mié", largo: "Miércoles" },
    { key: "jue", corto: "Jue", largo: "Jueves" },
    { key: "vie", corto: "Vie", largo: "Viernes" },
    { key: "sab", corto: "Sáb", largo: "Sábado" },
    { key: "dom", corto: "Dom", largo: "Domingo" },
];

// "08:00" → "8:00"
export const hora = (h) => String(h || "").replace(/^0(\d)/, "$1");

// Horas entre dos "HH:MM"; si la salida es antes que la entrada, el turno pasa la medianoche.
export const horasDe = (t) => {
    if (!t?.desde || !t?.hasta) return 0;
    const m = (s) => { const [h, mi] = s.split(":").map(Number); return h * 60 + mi; };
    let d = m(t.hasta) - m(t.desde);
    if (d <= 0) d += 24 * 60;
    return d / 60;
};
export const horasSemana = (horario) => DIAS.reduce((t, d) => t + horasDe(horario?.[d.key]), 0);
export const fmtHoras = (h) => (Number.isInteger(h) ? `${h} h` : `${h.toFixed(1).replace(".", ",")} h`);

// "Lun a vie 8:00–17:00 · Sáb 9:00–13:00": agrupa los días seguidos con el mismo turno.
export function resumenHorario(horario) {
    const grupos = [];
    for (const d of DIAS) {
        const t = horario?.[d.key];
        const clave = t ? `${t.desde}-${t.hasta}` : null;
        const ult = grupos[grupos.length - 1];
        if (clave && ult && ult.clave === clave && ult.hasta === DIAS.indexOf(d) - 1) { ult.hasta = DIAS.indexOf(d); continue; }
        if (clave) grupos.push({ clave, desde: DIAS.indexOf(d), hasta: DIAS.indexOf(d), t });
    }
    if (!grupos.length) return "";
    return grupos.map(g => {
        const dias = g.desde === g.hasta ? DIAS[g.desde].corto
            : g.hasta === g.desde + 1 ? `${DIAS[g.desde].corto} y ${DIAS[g.hasta].corto.toLowerCase()}`
            : `${DIAS[g.desde].corto} a ${DIAS[g.hasta].corto.toLowerCase()}`;
        return `${dias} ${hora(g.t.desde)}–${hora(g.t.hasta)}`;
    }).join(" · ");
}

// Día de la semana de hoy en la clave del horario.
export const hoyClave = () => DIAS[(new Date().getDay() + 6) % 7].key;

// "01/12 al 15/12"
export const periodoTexto = (desde, hasta) => {
    const c = (s) => (s ? `${String(s).slice(8, 10)}/${String(s).slice(5, 7)}` : "");
    if (!desde && !hasta) return "Sin período";
    return `${c(desde)} al ${c(hasta)}`;
};

export const num = (v) => {
    const n = parseFloat(String(v ?? "").replace(",", "."));
    return Number.isFinite(n) ? n : 0;
};
export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Símbolo y formato de la moneda base: "Ref. 30.00".
export function useRef2() {
    const { baseCurrency } = useApp();
    const sym = baseCurrency?.symbol || "Ref.";
    return { sym, fmt: (n) => `${sym} ${Number(n || 0).toFixed(2)}` };
}

export function Field({ label, hint, children, className = "" }) {
    return (
        <div className={className}>
            <p className="mb-1.5 flex items-baseline justify-between gap-2">
                <span className={LABEL}>{label}</span>
                {hint && <span className="text-[11px] text-content-subtle/70 truncate">{hint}</span>}
            </p>
            {children}
        </div>
    );
}

// Campo de monto con el símbolo dentro, a la izquierda.
export function MontoInput({ value, onChange, sym, className = "", ...props }) {
    return (
        <div className={`relative ${className}`}>
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[12px] text-content-subtle pointer-events-none">{sym}</span>
            <input type="text" inputMode="decimal" autoComplete="off" value={value} placeholder="0.00"
                onChange={e => onChange(e.target.value.replace(/[^\d.,]/g, ""))}
                className={`${INPUT} pl-11 tabular-nums font-semibold`} {...props} />
        </div>
    );
}

export function Codigo({ code, small }) {
    return (
        <span className={`${small ? "min-w-[30px] h-7" : "min-w-[34px] h-8"} px-1.5 rounded-full bg-surface-3 dark:bg-white/[0.06] text-[12px] font-semibold tabular-nums text-content-muted dark:text-white/70 flex items-center justify-center shrink-0`}>
            {code}
        </span>
    );
}

export function Kpi({ label, value, sub, strong }) {
    return (
        <div className="rounded-2xl border border-border/60 dark:border-white/[0.06] bg-white dark:bg-white/[0.04] shadow-card dark:shadow-none px-3.5 py-3 min-w-0">
            <div className="text-[12px] text-content-subtle truncate">{label}</div>
            <Money value={value} className={`block ${strong ? "text-[22px] font-bold" : "text-[18px] font-semibold"} tracking-tight text-content dark:text-white leading-tight mt-0.5`} />
            {sub && <div className="text-[11px] text-content-subtle tabular-nums truncate mt-0.5">{sub}</div>}
        </div>
    );
}

export function Buscador({ value, onChange, placeholder, className = "w-full sm:w-[260px]" }) {
    return (
        <div className={`relative ${className}`}>
            <svg className="w-4 h-4 text-content-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" />
            </svg>
            <input type="search" value={value} onChange={e => onChange(e.target.value)} autoComplete="off" placeholder={placeholder} className={BUSCAR} />
        </div>
    );
}

// Estados de un recibo y de un adelanto: lo vivo es lo normal (gris con su visto).
export const RECIBO_STATUS = {
    activo:  { label: "Pagado",  tone: "success", quiet: "check" },
    anulado: { label: "Anulado", tone: "neutral", quiet: "void" },
};
export const ANTICIPO_STATUS = {
    pendiente: { label: "Por descontar", tone: "warning" },
    saldado:   { label: "Descontado",    tone: "success", quiet: "check" },
    anulado:   { label: "Anulado",       tone: "neutral", quiet: "void" },
};

// Botón de borde punteado para añadir una línea.
export function Agregar({ children, onClick }) {
    return (
        <button type="button" onClick={onClick}
            className="w-full h-10 rounded-lg border border-dashed border-border dark:border-white/15 text-[13px] font-medium text-content-subtle hover:text-content hover:border-content-subtle dark:hover:text-white transition-colors flex items-center justify-center gap-1.5">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 5v14M5 12h14" /></svg>
            {children}
        </button>
    );
}

export function Quitar({ onClick, title = "Quitar" }) {
    return (
        <button type="button" onClick={onClick} title={title} aria-label={title}
            className="w-10 h-10 shrink-0 rounded-lg flex items-center justify-center text-content-subtle hover:text-red-600 hover:bg-red-500/10 transition-colors">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
        </button>
    );
}
