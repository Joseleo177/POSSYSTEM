/**
 * Pantalla = factura = cobro, contra el servidor de verdad.
 *
 * Cada carrito al azar se pasa por el MISMO cálculo de totales que la caja
 * (frontend/src/helpers/cartTotals.js), se factura por POST /sales con el cuerpo que manda
 * CartContext.checkout y se cobra por POST /payments con lo que pide la pantalla de cobro. Con
 * cualquier combinación de precios, tasas, descuentos, promociones y recargos:
 *
 *   1. el total en $ que vio el cliente es el de la factura,
 *   2. el total en Bs que vio el cliente es el que pide el cobro,
 *   3. pagar exactamente eso deja la factura pagada, sin sobrante ni saldo.
 */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { iniciar, cerrar, exigir } = require("./apoyo/servidor");
const { crearEmpresa } = require("./apoyo/empresa");
const { cargarFrontend } = require("./apoyo/frontend");
const { crearAzar } = require("./apoyo/azar");

const r2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;
const az = crearAzar();
const POR_ESCENARIO = parseInt(process.env.VENTAS_POR_ESCENARIO || "12", 10);
const TASAS = [36.5, 845, 884.75, 1050.919];

let F;
const empresas = [];

before(async () => {
  await iniciar();
  F = await cargarFrontend();
  console.log(`# semilla ${az.semilla}`);
  for (const tasa of TASAS) {
    const e = await crearEmpresa({ tasa });
    // Precios con todo tipo de decimales: redondos, de margen calculado (5 decimales), céntimos.
    const precios = [0.35, 1, 2.5, 4.06569, 7.333, 12.5, 19.99, 0.9999, 33.12345, 150, 59.027, 23.47];
    e.productos = [];
    for (const precio of precios) e.productos.push(await e.producto({ nombre: `P ${precio}`, precio }));
    // Productos solo para promociones: así no tocan los demás escenarios.
    e.promoPct = await e.producto({ nombre: "Promo 15%", precio: 12.5 });
    e.promo2x1 = await e.producto({ nombre: "Promo 2x1", precio: 4.06569 });
    const hoy = new Date().toISOString().slice(0, 10);
    exigir(await e.api.post("/promotions", { name: "15 %", type: "percentage", discount_pct: 15, starts_at: hoy, product_ids: [e.promoPct.id] }), "promo %");
    exigir(await e.api.post("/promotions", { name: "2x1", type: "buy_x_get_y", buy_qty: 1, get_qty: 1, starts_at: hoy, product_ids: [e.promo2x1.id] }), "promo 2x1");
    e.promos = exigir(await e.api.get(`/promotions/active?warehouse_id=${e.almacen.id}`), "promos activas").data;
    empresas.push(e);
  }
});

after(cerrar);

function carrito(e, { promos = false, manual = false }) {
  const elegidos = [...e.productos].sort(() => az.num(-1, 1)).slice(0, az.ent(1, 5));
  if (promos) elegidos.push(az.prob(0.5) ? e.promoPct : e.promo2x1);
  const cart = elegidos.map((p) => ({ id: p.id, name: p.name, price: parseFloat(p.price), qty: az.ent(1, 9) }));
  if (manual) {
    const i = cart[az.ent(0, cart.length - 1)];
    i.ld_mode = az.elegir(["pct", "amount"]);
    i.ld_value = i.ld_mode === "pct" ? az.elegir([5, 10, 15, 50]) : parseFloat(az.num(0.01, i.price * i.qty).toFixed(5));
  }
  return cart;
}

const ESCENARIOS = [
  { nombre: "sin descuentos", opts: {} },
  { nombre: "descuento global en %", opts: { discountMode: "pct", discountRaw: () => az.elegir([5, 10, 12.5, 15]) } },
  { nombre: "descuento global por monto en $", opts: { discountMode: "amount", discountRaw: () => r2(az.num(0.1, 3)) } },
  { nombre: "descuento global por monto tecleado en Bs (pantalla en Bs)", opts: { discountMode: "amount", vesPrimary: true, discountRaw: () => r2(az.num(5, 60)) } },
  { nombre: "promoción en % y 2x1", opts: { promos: true } },
  { nombre: "descuento manual por línea", opts: { manual: true } },
  { nombre: "recargo de servicio en %", opts: { chargeMode: "pct", chargeRaw: () => az.elegir([10, 12.5]) } },
  { nombre: "recargo de servicio por monto en $", opts: { chargeMode: "amount", chargeRaw: () => r2(az.num(0.5, 5)) } },
  { nombre: "todo junto", opts: { promos: true, manual: true, discountMode: "pct", discountRaw: () => 10, chargeMode: "pct", chargeRaw: () => 10 } },
];

describe("Pantalla = factura = cobro (servidor real)", () => {
  for (const esc of ESCENARIOS) {
    it(esc.nombre, async () => {
      const fallos = [];
      for (let k = 0; k < POR_ESCENARIO; k++) {
        const e = empresas[k % empresas.length];
        const cart = carrito(e, esc.opts);
        const promos = esc.opts.promos ? e.promos : [];
        const vesPrimary = !!esc.opts.vesPrimary;
        const t = F.carrito.totalesCarrito({
          cartEf: cart, promos, vesRate: e.tasa, isVesPrimary: vesPrimary,
          discountMode: esc.opts.discountMode || "pct", discountRaw: esc.opts.discountRaw ? esc.opts.discountRaw() : 0,
          chargeMode: esc.opts.chargeMode || "amount", chargeRaw: esc.opts.chargeRaw ? esc.opts.chargeRaw() : 0,
        });

        // Lo que manda CartContext.checkout (createPayload).
        const r = await e.vender(
          cart.map((i) => ({ product_id: i.id, quantity: i.qty, line_discount: F.carrito.manualDe(i) })),
          { descuento: parseFloat((t.discountAmountUsd + t.fxDiscount).toFixed(5)), recargo: t.chargeUsd, moneda: vesPrimary ? "VES" : "USD" },
        );
        if (!r.ok) { fallos.push({ paso: "facturar", error: r.message, cart }); continue; }
        const venta = r.data;

        // Lo que se ve: el carrito formatea con toFixed(2).
        const pantallaUsd = parseFloat(t.totalUsdCobro.toFixed(2));
        const pantallaBs = parseFloat((t.totalBsCobro ?? 0).toFixed(2));
        const cobroBs = Math.max(0, F.currency.saleTotalAtRate(venta, e.tasa));
        const caso = { tasa: e.tasa, cart, promos: promos.map((p) => ({ type: p.type, pct: p.discount_pct, ids: p.product_ids })) };

        if (pantallaUsd !== r2(venta.total)) fallos.push({ paso: "$ pantalla ≠ factura", pantalla: pantallaUsd, factura: r2(venta.total), ...caso });
        if (pantallaBs !== cobroBs) fallos.push({ paso: "Bs pantalla ≠ cobro", pantalla: pantallaBs, cobro: cobroBs, dif: r2(pantallaBs - cobroBs), ...caso });
        if (!(cobroBs > 0)) continue;

        // Se cobra exactamente lo que pide la pantalla de cobro.
        const pago = await e.cobrar(venta, { bs: cobroBs });
        if (!pago.ok) { fallos.push({ paso: "cobrar", error: pago.message, cobroBs, ...caso }); continue; }
        if (pago.sale_status !== "pagado") fallos.push({ paso: "cobrar lo pedido no salda", estado: pago.sale_status, saldo: pago.balance, cobroBs, ...caso });
        const notas = pago.payment?.notes || "";
        if (/sobrante/i.test(notas)) fallos.push({ paso: "cobro con sobrante", notas, ...caso });
        const leida = await e.venta(venta.id);
        if (leida.status !== "pagado") fallos.push({ paso: "estado al releer", estado: leida.status, ...caso });
        if (!leida.invoice_number) fallos.push({ paso: "sin correlativo", ...caso });
      }
      if (fallos.length) {
        const pasos = [...new Set(fallos.map((f) => f.paso))];
        assert.fail(`${fallos.length} problema(s) en ${POR_ESCENARIO} ventas: ${pasos.join(" | ")}\n` +
          fallos.slice(0, 3).map((f) => "  " + JSON.stringify(f)).join("\n"));
      }
    });
  }
});
