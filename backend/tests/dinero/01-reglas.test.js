/**
 * Reglas de dinero sin base de datos: los espejos del frontend contra sus originales del
 * servidor, y el total del carrito contra lo que el cobro va a pedir por esa misma venta.
 *
 * "Espejo" quiere decir que dos archivos hacen la misma cuenta en dos lados (la caja y el
 * servidor). Si se separan aunque sea un céntimo, la pantalla anuncia un número y la factura
 * registra otro. Estas pruebas los obligan a seguir iguales.
 */
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");

const saldo = require("../../src/utils/saleBalance");
const { netoLineaEnTasa, calcDescuentoLinea, leerDescuentoLinea } = require("../../src/services/sales/lineDiscount");
const { calcLineDiscount } = require("../../src/services/sales/promoDiscounts");
const { factorDevolucion } = require("../../src/services/returns/shared");
const { cargarFrontend } = require("./apoyo/frontend");
const { crearAzar } = require("./apoyo/azar");

const r2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;
const az = crearAzar();
let F; // helpers del frontend

before(async () => {
  F = await cargarFrontend();
  console.log(`# semilla ${az.semilla} (repetir con SEMILLA=${az.semilla})`);
});

// Línea como la guarda sale_items: descuento POR UNIDAD con 5 decimales y, si hubo descuento
// manual, el modo y el valor.
function lineaAlAzar() {
  const price = az.precio();
  const quantity = az.prob(0.8) ? az.ent(1, 12) : parseFloat(az.num(0.1, 9).toFixed(3));
  const l = { price, quantity, discount: 0 };
  const tipo = az.elegir(["nada", "nada", "promo", "pct", "monto"]);
  if (tipo === "promo") l.discount = parseFloat((price * az.elegir([0.1, 0.15, 0.333])).toFixed(5));
  if (tipo === "pct") { l.line_discount_mode = "pct"; l.line_discount_value = az.elegir([5, 10, 12.5, 33.333, 100]); }
  if (tipo === "monto") { l.line_discount_mode = "amount"; l.line_discount_value = parseFloat(az.num(0.01, price * quantity * 1.2).toFixed(5)); }
  return l;
}

describe("Espejos frontend = servidor", () => {
  it("la tolerancia de un céntimo es la misma", () => {
    assert.equal(F.currency.PAYMENT_TOLERANCE, saldo.PAYMENT_TOLERANCE);
  });

  it("netoLineaEnTasa da el mismo céntimo en los dos lados (20.000 líneas)", () => {
    for (let k = 0; k < 20000; k++) {
      const l = lineaAlAzar();
      const tasa = az.prob(0.2) ? 1 : az.tasa();
      const front = F.currency.netoLineaEnTasa(l, tasa);
      const back = netoLineaEnTasa(l, tasa);
      assert.equal(front, back, `línea ${JSON.stringify(l)} a ${tasa}`);
    }
  });

  it("settleTolerance da el mismo margen en los dos lados", () => {
    for (let k = 0; k < 5000; k++) {
      const lineas = Array.from({ length: az.ent(1, 6) }, lineaAlAzar);
      const total = r2(lineas.reduce((s, l) => s + r2(l.price) * l.quantity - l.discount * l.quantity, 0));
      const precise = lineas.reduce((s, l) => s + (l.price - l.discount) * l.quantity, 0);
      const discount = az.prob(0.3) ? parseFloat(az.num(0, total / 3).toFixed(5)) : 0;
      const service_charge = az.prob(0.2) ? r2(az.num(0, 10)) : 0;
      const front = F.currency.settleTolerance({ total, total_precise: precise, discount_amount: discount, service_charge });
      const back = saldo.settleTolerance({ saleTotal: total, linesPrecise: precise, discount, serviceCharge: service_charge });
      assert.ok(Math.abs(front - back) < 1e-12, `front ${front} ≠ servidor ${back}`);
    }
  });

  it("factorDevolucion valora igual la nota de crédito", () => {
    for (let k = 0; k < 3000; k++) {
      const items = Array.from({ length: az.ent(1, 5) }, lineaAlAzar);
      const sale = { items, discount_amount: az.prob(0.5) ? az.num(0, 20) : 0, fx_forgiven: az.prob(0.2) ? az.num(0, 5) : 0 };
      assert.equal(F.currency.factorDevolucion(sale), factorDevolucion(sale, items));
    }
  });

  it("el descuento de promoción por línea es el mismo en caja y servidor", () => {
    for (let k = 0; k < 5000; k++) {
      const id = az.ent(1, 3);
      const promo = az.prob(0.5)
        ? { type: "percentage", discount_pct: az.elegir([5, 10, 15, 33.33]) }
        : { type: "buy_x_get_y", buy_qty: az.ent(1, 3), get_qty: az.ent(1, 2) };
      const item = { id, price: az.precio(), qty: az.ent(1, 15) };
      const linea = F.carrito.lineasFactura([item], [{ ...promo, product_ids: [id] }])[0];
      const servidor = calcLineDiscount(id, item.price, item.qty, [{ ...promo, Products: [{ id }] }]);
      // La caja guarda el descuento por unidad con 5 decimales; el servidor, el de la línea.
      assert.ok(Math.abs(linea.discount * item.qty - servidor) <= 0.00001 * item.qty + 1e-9,
        `promo ${JSON.stringify(promo)} sobre ${JSON.stringify(item)}: caja ${linea.discount}×${item.qty} servidor ${servidor}`);
    }
  });
});

describe("Reglas del saldo de una factura", () => {
  it("cobrar el total la deja pagada; nada, pendiente; una parte, parcial", () => {
    for (let k = 0; k < 5000; k++) {
      const total = r2(az.num(0.5, 5000));
      const tol = saldo.SETTLE_EPSILON + (az.prob(0.3) ? az.num(0, 0.05) : 0);
      assert.equal(saldo.resolveSaleStatus({ saleTotal: total, paid: total, tolerance: tol }), "pagado");
      assert.equal(saldo.resolveSaleStatus({ saleTotal: total, paid: total - tol / 2, tolerance: tol }), "pagado");
      assert.equal(saldo.resolveSaleStatus({ saleTotal: total, paid: 0, hasInvoice: true }), "pendiente");
      assert.equal(saldo.resolveSaleStatus({ saleTotal: total, paid: 0, hasInvoice: false }), "borrador");
      const parte = r2(az.num(0.01, total - 0.02));
      if (parte < total - tol) {
        assert.equal(saldo.resolveSaleStatus({ saleTotal: total, paid: parte, tolerance: tol }), "parcial");
      }
    }
  });

  it("un céntimo de menos fuera del margen NO la da por pagada", () => {
    for (let k = 0; k < 2000; k++) {
      const total = r2(az.num(1, 5000));
      assert.equal(saldo.resolveSaleStatus({ saleTotal: total, paid: total - 0.01 }), "parcial", `total ${total}`);
    }
  });

  it("lo exonerado salda como exonerado; la rebaja por divisas sola salda como pagado", () => {
    assert.equal(saldo.resolveSaleStatus({ saleTotal: 100, paid: 70, forgiven: 30 }), "exonerado");
    assert.equal(saldo.resolveSaleStatus({ saleTotal: 100, paid: 70, forgiven: 30, forgivenFx: 30 }), "pagado");
    assert.equal(saldo.resolveSaleStatus({ saleTotal: 100, paid: 60, forgiven: 30, forgivenFx: 30 }), "parcial");
  });

  it("la nota de crédito rebaja lo que se debe", () => {
    assert.equal(saldo.resolveSaleStatus({ saleTotal: 100, paid: 70, returned: 30 }), "pagado");
    assert.equal(saldo.resolveSaleStatus({ saleTotal: 100, paid: 60, returned: 30 }), "parcial");
    assert.equal(saldo.resolveSaleStatus({ saleTotal: 100, paid: 0, returned: 100 }), "pagado");
  });

  it("el margen de redondeo nunca pasa de medio céntimo por unidad vendida", () => {
    for (let k = 0; k < 5000; k++) {
      const lineas = Array.from({ length: az.ent(1, 8) }, () => ({ price: az.precio(), quantity: az.ent(1, 20) }));
      const total = r2(lineas.reduce((s, l) => s + r2(l.price) * l.quantity, 0));
      const precise = lineas.reduce((s, l) => s + l.price * l.quantity, 0);
      const unidades = lineas.reduce((s, l) => s + l.quantity, 0);
      const slack = saldo.roundingSlack({ saleTotal: total, linesPrecise: precise });
      assert.ok(slack >= 0 && slack <= 0.005 * unidades + 0.005 + 1e-9, `margen ${slack} con ${unidades} unidades`);
    }
  });

  it("el descuento manual nunca es negativo ni pasa de la línea", () => {
    for (let k = 0; k < 5000; k++) {
      const price = az.precio(); const qty = az.ent(1, 20);
      const mode = az.elegir(["pct", "amount"]);
      const manual = leerDescuentoLinea({ mode, value: mode === "pct" ? az.num(0.01, 100) : az.num(0.01, price * qty * 2) });
      if (!manual) continue;
      const d = calcDescuentoLinea(manual, price, qty);
      assert.ok(d >= 0 && d <= price * qty + 1e-9, `descuento ${d} sobre línea ${price * qty}`);
    }
  });

  it("un descuento de más del 100 % se rechaza", () => {
    assert.throws(() => leerDescuentoLinea({ mode: "pct", value: 100.01 }), /100/);
  });
});

// ── Carrito: lo que muestra la caja contra lo que va a pedir el cobro ───────────────────────
//
// Lo que pide el cobro de una venta recién facturada es saleTotalAtRate(venta, tasa) — la regla
// que comparten PaymentFormModal, SaleConfirmModal y el servidor (createPayment.totalBsAt). La
// venta guarda las líneas como las arma lineasFactura y el descuento global con 5 decimales.
// Lo que se ve en pantalla: el carrito formatea con toFixed(2), igual que createSale fija
// sales.total. Math.round y toFixed no coinciden en los medios céntimos.
const pant = (n) => parseFloat(Number(n || 0).toFixed(2));

function cobroDeCarrito(t, cartEf, promos, tasa) {
  const lineas = F.carrito.lineasFactura(cartEf, promos);
  // sales.total como lo arma createSale: línea por línea, luego descuento y recargo, toFixed(2).
  let acc = 0;
  for (const l of lineas) acc += r2(l.price) * l.quantity - l.descUsd;
  const venta = {
    items: lineas,
    total: Math.max(0, pant(acc - (t.discountAmountUsd + t.fxDiscount) + t.chargeUsd)),
    discount_amount: parseFloat((t.discountAmountUsd + t.fxDiscount).toFixed(5)),
    service_charge: parseFloat(t.chargeUsd.toFixed(5)),
  };
  // La pantalla de cobro nunca pide menos de cero (pendingBsAt).
  return { venta, bs: Math.max(0, F.currency.saleTotalAtRate(venta, tasa)) };
}

function carritoAlAzar({ promos = false, manual = false } = {}) {
  const n = az.ent(1, 6);
  const cart = Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `P${i + 1}`, price: az.precio(), qty: az.ent(1, 10) }));
  if (manual) {
    const i = cart[az.ent(0, n - 1)];
    i.ld_mode = az.elegir(["pct", "amount"]);
    i.ld_value = i.ld_mode === "pct" ? az.elegir([5, 10, 15, 50]) : parseFloat(az.num(0.01, i.price * i.qty).toFixed(5));
  }
  const listaPromos = promos
    ? [az.prob(0.5)
        ? { type: "percentage", discount_pct: az.elegir([10, 15, 20]), product_ids: [1] }
        : { type: "buy_x_get_y", buy_qty: 2, get_qty: 1, product_ids: [1] }]
    : [];
  return { cart, promos: listaPromos };
}

const ESCENARIOS = [
  { nombre: "sin descuentos", opts: {} },
  { nombre: "descuento global en %", opts: { discountMode: "pct", discountRaw: () => az.elegir([5, 10, 12.5, 15, 33]) } },
  { nombre: "descuento global por monto en $", opts: { discountMode: "amount", discountRaw: () => r2(az.num(0.1, 3)) } },
  { nombre: "descuento global por monto tecleado en Bs", opts: { discountMode: "amount", vesPrimary: true, discountRaw: () => r2(az.num(5, 120)) } },
  { nombre: "promoción en %/2x1", opts: { promos: true } },
  { nombre: "descuento manual por línea", opts: { manual: true } },
  { nombre: "recargo de servicio en %", opts: { chargeMode: "pct", chargeRaw: () => az.elegir([10, 12.5]) } },
  { nombre: "recargo de servicio por monto en $", opts: { chargeMode: "amount", chargeRaw: () => r2(az.num(0.5, 5)) } },
];

describe("Carrito: el total en Bs que ve el cliente es el que pide el cobro", () => {
  for (const esc of ESCENARIOS) {
    it(esc.nombre, () => {
      const fallos = [];
      for (let k = 0; k < 2000; k++) {
        const tasa = az.tasa();
        const { cart, promos } = carritoAlAzar(esc.opts);
        const t = F.carrito.totalesCarrito({
          cartEf: cart, promos, vesRate: tasa, isVesPrimary: !!esc.opts.vesPrimary,
          discountMode: esc.opts.discountMode || "pct", discountRaw: esc.opts.discountRaw ? esc.opts.discountRaw() : 0,
          chargeMode: esc.opts.chargeMode || "amount", chargeRaw: esc.opts.chargeRaw ? esc.opts.chargeRaw() : 0,
        });
        const pantalla = pant(t.totalBsCobro);
        const { bs } = cobroDeCarrito(t, cart, promos, tasa);
        if (pantalla !== bs) fallos.push({ tasa, cart, promos, pantalla, cobro: bs, dif: r2(pantalla - bs) });
      }
      if (fallos.length) {
        const peor = fallos.reduce((a, b) => (Math.abs(b.dif) > Math.abs(a.dif) ? b : a));
        assert.fail(`${fallos.length} de 2000 carritos muestran un total en Bs distinto del que cobra la caja.\n` +
          `Peor caso: pantalla Bs ${peor.pantalla} / cobro Bs ${peor.cobro} (dif ${peor.dif}) a ${peor.tasa}\n` +
          `Ejemplo: ${JSON.stringify(fallos[0])}`);
      }
    });
  }
});

describe("Carrito: el total en $ que ve el cliente es el de la factura", () => {
  for (const esc of ESCENARIOS.filter((e) => !e.opts.vesPrimary)) {
    it(esc.nombre, () => {
      const fallos = [];
      for (let k = 0; k < 2000; k++) {
        const { cart, promos } = carritoAlAzar(esc.opts);
        const t = F.carrito.totalesCarrito({
          cartEf: cart, promos, vesRate: az.tasa(),
          discountMode: esc.opts.discountMode || "pct", discountRaw: esc.opts.discountRaw ? esc.opts.discountRaw() : 0,
          chargeMode: esc.opts.chargeMode || "amount", chargeRaw: esc.opts.chargeRaw ? esc.opts.chargeRaw() : 0,
        });
        const { venta } = cobroDeCarrito(t, cart, promos, 1);
        if (pant(t.totalUsdCobro) !== venta.total) fallos.push({ cart, promos, pantalla: pant(t.totalUsdCobro), factura: venta.total });
      }
      assert.equal(fallos.length, 0, `${fallos.length} carritos con total en $ distinto. Ejemplo: ${JSON.stringify(fallos[0])}`);
    });
  }
});
