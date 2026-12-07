import { useCallback, useState } from "react";
import { useApp } from "../context/AppContext";
import Page from "../components/ui/Page";
import { Button } from "../components/ui/Button";
import PagosView from "../components/nomina/PagosView";
import RecibosView from "../components/nomina/RecibosView";
import AnticiposView from "../components/nomina/AnticiposView";
import HorarioView from "../components/nomina/HorarioView";
import PersonalView from "../components/nomina/PersonalView";
import PersonaModal from "../components/nomina/PersonaModal";
import ReciboModal from "../components/nomina/ReciboModal";
import ReciboDetalleModal from "../components/nomina/ReciboDetalleModal";
import AnticipoModal from "../components/nomina/AnticipoModal";

// Nómina básica (extra por empresa, ver services/nomina en el backend). Sin las reglas de la LOTTT.
//   Por pagar   a quién le toca, su período y lo que se le va a descontar; Pagar arma el recibo
//   Recibos     lo pagado, con el PDF para firmar; anular deshace el pago entero
//   Adelantos   adelantos y préstamos: salen de la caja y se descuentan al pagar
//   Horario     quién trabaja cada día (solo de referencia)
//   Personal    la ficha: sueldo, frecuencia, horario y su ficha de cliente para las compras
const TABS = [
    { id: "pagos", label: "Por pagar" },
    { id: "recibos", label: "Recibos" },
    { id: "anticipos", label: "Adelantos y préstamos" },
    { id: "horario", label: "Horario" },
    { id: "personal", label: "Personal" },
];
const TAB_KEY = "nomina_pestana";

export default function NominaPage() {
    const { can } = useApp();
    const canManage = can("nomina.manage");
    const canPay = can("nomina.pay");

    const [tab, setTabState] = useState(() => {
        try { const t = localStorage.getItem(TAB_KEY); return TABS.some(x => x.id === t) ? t : "pagos"; } catch { return "pagos"; }
    });
    const setTab = (t) => {
        setTabState(t);
        try { localStorage.setItem(TAB_KEY, t); } catch { /* modo privado */ }
    };

    const [version, setVersion] = useState(0);
    const refresh = useCallback(() => setVersion(v => v + 1), []);
    const [editing, setEditing] = useState(null);    // persona: null · {} nueva · fila
    const [paying, setPaying] = useState(null);      // persona a pagar
    const [recibo, setRecibo] = useState(null);      // id del recibo abierto
    const [anticipo, setAnticipo] = useState(null);  // null · { seller_id? }

    const subheader = (
        <div className="flex gap-1 px-4 border-b border-border/20 dark:border-white/5 overflow-x-auto scrollbar-hide">
            {TABS.map(t => (
                <button key={t.id} onClick={() => setTab(t.id)}
                    ref={tab === t.id ? (el) => el?.scrollIntoView({ block: "nearest", inline: "nearest" }) : undefined}
                    className={["px-4 py-2 text-[13px] font-semibold border-b-2 transition-all whitespace-nowrap shrink-0",
                        tab === t.id ? "border-brand-500 text-brand-700 dark:text-brand-300" : "border-transparent text-content-subtle dark:text-white/30 hover:text-content dark:hover:text-white"
                    ].join(" ")}>
                    {t.label}
                </button>
            ))}
        </div>
    );

    const actions = (
        (tab === "personal" && canManage && <Button onClick={() => setEditing({})}>+ Nueva persona</Button>)
        || ((tab === "anticipos" || tab === "pagos") && canPay && <Button variant={tab === "pagos" ? "ghost" : "primary"} onClick={() => setAnticipo({})}>+ Adelanto o préstamo</Button>)
        || null
    );
    const titulo = { pagos: "Nómina por pagar", recibos: "Recibos de pago", anticipos: "Adelantos y préstamos", horario: "Horario de la semana", personal: "Personal" }[tab];
    const editar = canManage ? setEditing : null;

    return (
        <Page module="Nómina" title={titulo} subheader={subheader} actions={actions}>
            {tab === "pagos" && <PagosView version={version} onPay={setPaying} onOpenPersona={editar} />}
            {tab === "recibos" && <RecibosView version={version} onOpen={setRecibo} />}
            {tab === "anticipos" && <AnticiposView version={version} onChanged={refresh} />}
            {tab === "horario" && <HorarioView version={version} onEdit={editar} />}
            {tab === "personal" && <PersonalView version={version} onEdit={editar} onNew={canManage ? () => setEditing({}) : null} />}

            <PersonaModal persona={editing} onClose={() => setEditing(null)}
                onSaved={() => { setEditing(null); refresh(); }} onFicha={refresh} />
            <ReciboModal persona={paying} onClose={() => setPaying(null)}
                onPaid={(r) => { setPaying(null); refresh(); setRecibo(r.id); }} />
            <ReciboDetalleModal id={recibo} onClose={() => setRecibo(null)} onChanged={refresh} />
            <AnticipoModal abierto={anticipo} onClose={() => setAnticipo(null)}
                onSaved={() => { setAnticipo(null); refresh(); }} />
        </Page>
    );
}
