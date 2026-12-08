// Recibo de pago de nómina en PDF (Nómina → recibo → PDF), para que el trabajador lo firme o
// para mandárselo por WhatsApp. Texto real con jsPDF + autotable, como el estado de cuenta.
// Dos columnas de montos: lo que gana (asignaciones) y lo que se le descuenta (deducciones).
import { absoluta } from "./catalogPdf";

const M = 16, ANCHO = 210, ALTO = 297;

const hexRgb = (hex) => {
    const h = String(hex || "#111111").replace("#", "");
    const rgb = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
    return rgb.some(Number.isNaN) ? [17, 17, 17] : rgb;
};
const tinta = (hex) => {
    const [r, g, b] = hexRgb(hex);
    const luz = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const k = luz > 0.6 ? 0.55 : 1;
    return [r, g, b].map(v => Math.round(v * k));
};
const fecha = (iso) => (iso ? String(iso).slice(0, 10).split("-").reverse().join("/") : "—");
const monto = (n, s) => `${s} ${(Math.round((Number(n) || 0) * 100) / 100).toFixed(2)}`;
const FRECUENCIA = { semanal: "Semanal", quincenal: "Quincenal", mensual: "Mensual" };

async function logoPng(url) {
    if (!url) return null;
    try {
        const resp = await fetch(absoluta(url), { mode: "cors", credentials: "omit" });
        if (!resp.ok) return null;
        const bmp = await createImageBitmap(await resp.blob());
        const k = Math.min(1, 400 / Math.max(bmp.width, bmp.height));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(bmp.width * k));
        c.height = Math.max(1, Math.round(bmp.height * k));
        c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
        bmp.close?.();
        return c.toDataURL("image/png");
    } catch {
        return null;
    }
}

/**
 * @param r      respuesta de GET /nomina/recibos/:id
 * @param tienda companyInfo de AppContext
 * @param opts   { simbolo, color }
 * @returns Blob PDF
 */
export async function reciboNominaAPdf(r, tienda = {}, { simbolo = "Ref.", color } = {}) {
    const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
    const acento = tinta(color);
    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });

    // ── Cabecera ──
    let x = M;
    const logo = await logoPng(tienda.logo_url);
    if (logo) {
        const p = pdf.getImageProperties(logo);
        const h = 15, w = Math.min(34, (p.width / p.height) * h);
        pdf.addImage(logo, "PNG", M, 12, w, h);
        x = M + w + 5;
    }
    pdf.setFont("helvetica", "bold").setFontSize(13).setTextColor(25, 25, 25).text(tienda.name || "", x, 17);
    pdf.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(105, 105, 105);
    const datos = [tienda.rif && `RIF ${tienda.rif}`, tienda.phone && `Tel. ${tienda.phone}`].filter(Boolean).join(" · ");
    if (datos) pdf.text(datos, x, 22);

    pdf.setFont("helvetica", "bold").setFontSize(13).setTextColor(...acento).text("RECIBO DE PAGO", ANCHO - M, 17, { align: "right" });
    pdf.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(105, 105, 105).text(`N° ${r.id} · ${fecha(r.paid_at)}`, ANCHO - M, 22, { align: "right" });
    if (r.estado === "anulado") pdf.setFont("helvetica", "bold").setTextColor(200, 30, 30).text("ANULADO", ANCHO - M, 27, { align: "right" });

    let y = 32;
    pdf.setDrawColor(...acento).setLineWidth(0.6).line(M, y, ANCHO - M, y);
    y += 6;

    // ── Trabajador y período ──
    const fila = (rotulo, valor, xx, yy) => {
        pdf.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(120, 120, 120).text(rotulo.toUpperCase(), xx, yy);
        pdf.setFont("helvetica", "normal").setFontSize(10).setTextColor(30, 30, 30).text(valor || "—", xx, yy + 4.8);
    };
    pdf.setFont("helvetica", "bold").setFontSize(12).setTextColor(25, 25, 25).text(r.persona || "", M, y + 2);
    y += 8;
    fila("Cédula", r.doc_id, M, y);
    // El período ("30/11/2026 al 06/12/2026") mide ~40 mm: su columna empieza antes para no salirse del margen.
    fila("Cargo", r.cargo, M + 42, y);
    fila("Frecuencia", FRECUENCIA[r.frecuencia] || r.frecuencia, M + 94, y);
    fila("Período", r.period_from ? `${fecha(r.period_from)} al ${fecha(r.period_to)}` : "—", M + 132, y);
    y += 13;

    // ── Conceptos ──
    const body = r.lineas.map(l => [
        l.descripcion || l.tipo,
        l.suma ? monto(l.monto, simbolo) : "",
        l.suma ? "" : monto(l.monto, simbolo),
    ]);
    autoTable(pdf, {
        startY: y,
        margin: { left: M, right: M },
        theme: "plain",
        head: [["CONCEPTO", { content: "ASIGNACIONES", styles: { halign: "right" } }, { content: "DEDUCCIONES", styles: { halign: "right" } }]],
        body,
        foot: [
            ["TOTALES", { content: monto(r.ingresos, simbolo), styles: { halign: "right" } }, { content: monto(r.descuentos, simbolo), styles: { halign: "right" } }],
            [{ content: "NETO A PAGAR", colSpan: 2, styles: { halign: "right" } }, { content: monto(r.neto, simbolo), styles: { halign: "right", fontSize: 11 } }],
        ],
        styles: { font: "helvetica", fontSize: 9, cellPadding: { top: 2, bottom: 2, left: 2, right: 2 }, textColor: [34, 34, 34] },
        headStyles: { fontSize: 7.4, fontStyle: "bold", textColor: [100, 100, 100], lineWidth: { bottom: 0.4 }, lineColor: [190, 190, 190] },
        bodyStyles: { lineWidth: { bottom: 0.15 }, lineColor: [228, 228, 228] },
        footStyles: { fontStyle: "bold", textColor: [25, 25, 25], fillColor: [246, 246, 246] },
        columnStyles: { 1: { halign: "right", cellWidth: 42 }, 2: { halign: "right", cellWidth: 42 } },
    });
    y = pdf.lastAutoTable.finalY + 8;

    // ── Cómo se pagó ──
    pdf.setFont("helvetica", "normal").setFontSize(9).setTextColor(70, 70, 70);
    const enMoneda = r.currency_symbol && !r.currency_is_base && r.neto > 0
        ? ` (${r.currency_symbol} ${(r.neto * (r.rate || 1)).toFixed(2)} a tasa ${r.rate})` : "";
    const como = r.neto > 0.005
        ? `Pagado desde ${r.journal_name || "caja"}${enMoneda}${r.reference ? ` · Ref. ${r.reference}` : ""}.`
        : "No salió dinero: el neto quedó en 0 con los descuentos.";
    pdf.text(como, M, y);
    if (r.notas) { y += 5; pdf.text(pdf.splitTextToSize(`Notas: ${r.notas}`, ANCHO - 2 * M), M, y); }

    // ── Firma ──
    y = Math.max(y + 30, ALTO - 60);
    pdf.setDrawColor(150, 150, 150).setLineWidth(0.3);
    pdf.line(M, y, M + 70, y);
    pdf.line(ANCHO - M - 70, y, ANCHO - M, y);
    pdf.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(90, 90, 90);
    pdf.text("Recibí conforme", M, y + 5);
    pdf.text(`${r.persona || ""}${r.doc_id ? ` · C.I. ${r.doc_id}` : ""}`, M, y + 9.5);
    pdf.text("Por la empresa", ANCHO - M - 70, y + 5);
    if (r.employee_name) pdf.text(r.employee_name, ANCHO - M - 70, y + 9.5);

    pdf.setFontSize(7.5).setTextColor(140, 140, 140).text(`Recibo de pago N° ${r.id} · montos en ${simbolo}`, M, ALTO - 10);
    return pdf.output("blob");
}
