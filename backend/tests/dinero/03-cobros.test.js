/**
 * Flujos de cobro contra el servidor real: contado, abonos, cobro combinado, vuelto,
 * idempotencia, quitar un cobro, cobro conjunto, crédito, exoneración y nota de crédito.
 *
 * Cada prueba deja dicho, en su nombre, la regla de negocio que protege.
 */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { iniciar, cerrar, exigir } = require("./apoyo/servidor");
const { crearEmpresa } = require("./apoyo/empresa");
const { cargarFrontend } = require("./apoyo/frontend");

const r2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;
const hoy = () => new Date().toISOString().slice(0, 10);
let F, E, P;

// Lo que pide la pantalla de cobro en Bs para el saldo de una factura (PaymentFormModal.pendingBsAt).
function pendienteBs(venta, tasa, credito = 0) {
  return Math.max(0, r2(F.currency.saleTotalAtRate(venta, tasa)
    - r2(parseFloat(venta.amount_paid || 0) * tasa)
    - r2(parseFloat(venta.total_returned || 0) * tasa)
    - r2(parseFloat(venta.forgiven_amount || 0) * tasa)
    - r2(credito * tasa)));
}

before(async () => {
  await iniciar();
  F = await cargarFrontend();
  E = await crearEmpresa({ tasa: 884.75 });
  P = {
    margen: await E.producto({ nombre: "Margen 4.06569", precio: 4.06569, costo: 2.5 }),
    redondo: await E.producto({ nombre: "Redondo 12.50", precio: 12.5, costo: 8 }),
    caro: await E.producto({ nombre: "Caro 150", precio: 150, costo: 90 }),
  };
});

after(cerrar);

async function facturar(lineas, opts) {
  return exigir(await E.vender(lineas, opts), "facturar").data;
}

describe("Contado", () => {
  it("cobrar el total en $ deja la factura pagada, con correlativo y sin saldo", async () => {
    const v = await facturar([{ producto: P.redondo, qty: 2 }]);
    assert.equal(parseFloat(v.total), 25);
    assert.equal(v.status, "borrador");
    const pago = exigir(await E.cobrar(v, { usd: 25 }), "cobro");
    assert.equal(pago.sale_status, "pagado");
    assert.equal(pago.balance, 0);
    assert.match(pago.invoice_number, /-0*\d+$/);
    const leida = await E.venta(v.id);
    assert.equal(leida.status, "pagado");
    assert.equal(leida.balance, 0);
    assert.equal(r2(leida.amount_paid), 25);
  });

  it("la factura descuenta la existencia al crearse", async () => {
    const antes = exigir(await E.api.get(`/products/${P.caro.id}`), "producto").data;
    await facturar([{ producto: P.caro, qty: 3 }]);
    const despues = exigir(await E.api.get(`/products/${P.caro.id}`), "producto").data;
    assert.equal(parseFloat(antes.stock) - parseFloat(despues.stock), 3);
  });

  it("precio con 5 decimales: cobrar en Bs lo que pide la pantalla salda exacto, sin sobrante", async () => {
    const v = await facturar([{ producto: P.margen, qty: 3 }]);
    assert.equal(parseFloat(v.total), 12.21); // 3 × 4.07 en la pista en $
    const bs = pendienteBs(v, E.tasa);
    assert.equal(bs, r2(r2(4.06569 * E.tasa) * 3)); // y por línea en Bs: 3 × 3597.10
    const pago = exigir(await E.cobrar(v, { bs }), "cobro");
    assert.equal(pago.sale_status, "pagado");
    assert.doesNotMatch(pago.data.notes || "", /sobrante/i);
  });

  it("los correlativos son consecutivos y no se repiten", async () => {
    const numeros = [];
    for (let k = 0; k < 4; k++) {
      const v = await facturar([{ producto: P.redondo, qty: 1 }]);
      numeros.push((await E.cobrar(v, { usd: 12.5 })).invoice_number);
    }
    const n = numeros.map((s) => parseInt(s.split("-").pop(), 10));
    for (let k = 1; k < n.length; k++) assert.equal(n[k], n[k - 1] + 1, `correlativos ${numeros.join(", ")}`);
  });
});

describe("Abonos", () => {
  it("Bs.0,10 de menos NO cierra la factura; el resto que pide la pantalla sí", async () => {
    const v = await facturar([{ producto: P.margen, qty: 7 }, { producto: P.redondo, qty: 1 }]);
    const total = pendienteBs(v, E.tasa);
    const primero = exigir(await E.cobrar(v, { bs: r2(total - 0.10) }), "abono");
    assert.equal(primero.sale_status, "parcial");
    const leida = await E.venta(v.id);
    const resto = pendienteBs(leida, E.tasa);
    assert.ok(resto > 0 && resto <= 0.11, `resto Bs ${resto}`);
    const segundo = exigir(await E.cobrar(leida, { bs: resto }), "resto");
    assert.equal(segundo.sale_status, "pagado");
  });

  it("dos abonos en $ suman el total y la cierran", async () => {
    const v = await facturar([{ producto: P.caro, qty: 1 }]);
    assert.equal(exigir(await E.cobrar(v, { usd: 100 })).sale_status, "parcial");
    assert.equal(exigir(await E.cobrar(v, { usd: 50 })).sale_status, "pagado");
  });

  // Por diseño (createPayment, "vuelto redondeado"): lo entregado de más sin vuelto declarado
  // entró a la gaveta, así que el cobro lo registra completo y lo deja anotado. La pantalla obliga
  // a elegir vuelto, caja o crédito antes de llegar aquí.
  it("cobrar de más sin vuelto: salda la factura y el sobrante queda anotado en el cobro", async () => {
    const v = await facturar([{ producto: P.redondo, qty: 1 }]);
    const r = exigir(await E.cobrar(v, { usd: 20 }));
    assert.equal(r.sale_status, "pagado");
    assert.equal(r2(r.data.amount), 20, "el cobro guarda todo lo que entró a la caja");
    assert.match(r.data.notes || "", /sobrante de 7\.50/i);
  });
});

describe("Cobro combinado y vuelto", () => {
  it("parte en $ y el resto en Bs: dos cobros, factura pagada", async () => {
    const v = await facturar([{ producto: P.margen, qty: 3 }, { producto: P.redondo, qty: 2 }]);
    // $10 en efectivo; el resto en Bs a la tasa, como lo calcula la pantalla.
    const restoBs = Math.max(0, r2(F.currency.saleTotalAtRate(v, E.tasa) - r2(10 * E.tasa)));
    const r = exigir(await E.api.post("/payments", {
      sale_id: v.id, employee_id: E.empleado.id, reference_date: hoy(),
      pay_parts: [
        { journal_id: E.diarios.efectivoUsd.id, payment_method: "efectivo", amount: 10, currency_id: E.monedas.usd.id, exchange_rate: 1 },
        { journal_id: E.diarios.pagoMovil.id, payment_method: "pago_movil", amount: restoBs / E.tasa, currency_id: E.monedas.ves.id, exchange_rate: E.tasa, reference_number: "555" },
      ],
    }), "cobro combinado");
    assert.equal(r.sale_status, "pagado");
    assert.equal(r.payments.length, 2);
  });

  it("entrega $20 por $12,21: vuelto $7,79 sale de la caja de $ como egreso", async () => {
    const v = await facturar([{ producto: P.margen, qty: 3 }]);
    const r = exigir(await E.cobrar(v, {
      usd: 20,
      extra: {
        received_amount: 20, change_given: 7.79,
        change_parts: [{ journal_id: E.diarios.efectivoUsd.id, payment_method: "efectivo", amount: 7.79 }],
      },
    }), "cobro con vuelto");
    assert.equal(r.sale_status, "pagado");
    assert.equal(r2(r.data.change_given), 7.79);
    const leida = await E.venta(v.id);
    assert.equal(r2(leida.amount_paid), 12.21, "lo aplicado a la factura es el total, no lo entregado");
    const egresos = exigir(await E.api.get(`/expenses?limit=200`), "egresos");
    const lista = egresos.data || egresos.expenses || [];
    const vuelto = lista.find((x) => /Cambio entregado/.test(x.description) && x.description.includes(r.invoice_number));
    assert.ok(vuelto, "el vuelto quedó registrado como egreso");
    assert.equal(r2(vuelto.amount), 7.79);
  });
});

describe("Idempotencia", () => {
  it("el mismo cobro enviado dos veces (reintento de red) entra una sola vez", async () => {
    const v = await facturar([{ producto: P.redondo, qty: 1 }]);
    const clave = `reintento-${Date.now()}`;
    const a = exigir(await E.cobrar(v, { usd: 12.5, extra: { idempotency_key: clave } }));
    const b = exigir(await E.cobrar(v, { usd: 12.5, extra: { idempotency_key: clave } }));
    assert.equal(b.duplicated, true);
    assert.equal(a.data.id, b.data.id);
    assert.equal((await E.venta(v.id)).Payments.length, 1);
  });

  it("la misma venta enviada dos veces se factura una sola vez", async () => {
    const clave = `venta-${Date.now()}`;
    const a = exigir(await E.vender([{ producto: P.redondo, qty: 1 }], { extra: { idempotency_key: clave } }));
    const b = exigir(await E.vender([{ producto: P.redondo, qty: 1 }], { extra: { idempotency_key: clave } }));
    assert.equal(a.data.id, b.data.id);
  });
});

describe("Quitar un cobro", () => {
  it("la factura vuelve a deber lo que debía", async () => {
    const v = await facturar([{ producto: P.caro, qty: 1 }]);
    exigir(await E.cobrar(v, { usd: 100 }));
    const r = exigir(await E.cobrar(v, { usd: 50 }));
    assert.equal(r.sale_status, "pagado");
    exigir(await E.api.del(`/payments/${r.data.id}`), "quitar cobro");
    const leida = await E.venta(v.id);
    assert.equal(leida.status, "parcial");
    assert.equal(r2(leida.balance), 50);
  });

  it("quitar un cobro con vuelto anula también el egreso del vuelto", async () => {
    const v = await facturar([{ producto: P.margen, qty: 3 }]);
    const r = exigir(await E.cobrar(v, {
      usd: 20,
      extra: { received_amount: 20, change_given: 7.79, change_parts: [{ journal_id: E.diarios.efectivoUsd.id, payment_method: "efectivo", amount: 7.79 }] },
    }));
    exigir(await E.api.del(`/payments/${r.data.id}`), "quitar cobro");
    const egresos = exigir(await E.api.get(`/expenses?limit=200`), "egresos");
    const lista = egresos.data || egresos.expenses || [];
    const vivo = lista.find((x) => x.description?.includes(r.invoice_number) && /Cambio entregado/.test(x.description) && x.status === "activo");
    assert.equal(vivo, undefined, "el egreso del vuelto sigue activo aunque el cobro que lo originó ya no existe");
  });
});

describe("Sobrante al saldo a favor del cliente", () => {
  const saldoAFavor = async () => parseFloat(exigir(await E.api.get(`/customers/${E.cliente.id}`), "cliente").data.credit_balance || 0);

  it("entrega $20 por $12,50 y los $7,50 van a su favor; quitar el cobro se los quita", async () => {
    const antes = await saldoAFavor();
    const v = await facturar([{ producto: P.redondo, qty: 1 }]);
    // Lo que manda PaymentFormModal con "Abonar al cliente": el monto entregado y el sobrante.
    const r = exigir(await E.cobrar(v, { usd: 20, extra: { received_amount: 20, change_to_credit: 7.5 } }));
    assert.equal(r.sale_status, "pagado");
    assert.equal(r2((await saldoAFavor()) - antes), 7.5);
    exigir(await E.api.del(`/payments/${r.data.id}`), "quitar cobro");
    assert.equal(r2((await saldoAFavor()) - antes), 0, "el cliente conserva un saldo a favor de un cobro que ya no existe");
  });

  it("si el cliente ya gastó ese saldo, el cobro no se puede quitar", async () => {
    const v = await facturar([{ producto: P.redondo, qty: 1 }]);
    const r = exigir(await E.cobrar(v, { usd: 20, extra: { received_amount: 20, change_to_credit: 7.5 } }));
    // Lo gasta en otra factura.
    const otra = await facturar([{ producto: P.margen, qty: 1 }]);
    exigir(await E.cobrar(otra, { usd: 0, extra: { amount: 0, credit_amount: 4.07 } }), "pagar con saldo a favor");
    const saldo = await saldoAFavor();
    const q = await E.api.del(`/payments/${r.data.id}`);
    assert.equal(q.ok, false);
    assert.match(q.message, /ya se aplicó/);
    assert.equal(await saldoAFavor(), saldo, "nada cambió");
    assert.equal((await E.venta(v.id)).status, "pagado");
  });

  it("quitar el primer tramo de un combinado no toca el sobrante del último", async () => {
    const antes = await saldoAFavor();
    const v = await facturar([{ producto: P.redondo, qty: 2 }]); // 25
    const r = exigir(await E.api.post("/payments", {
      sale_id: v.id, employee_id: E.empleado.id, reference_date: hoy(),
      received_amount: 30, change_to_credit: 5,
      pay_parts: [
        { journal_id: E.diarios.zelle.id, payment_method: "zelle", amount: 10, currency_id: E.monedas.usd.id, exchange_rate: 1 },
        { journal_id: E.diarios.efectivoUsd.id, payment_method: "efectivo", amount: 20, currency_id: E.monedas.usd.id, exchange_rate: 1 },
      ],
    }), "combinado con sobrante");
    assert.equal(r2((await saldoAFavor()) - antes), 5);
    exigir(await E.api.del(`/payments/${r.payments[0].id}`), "quitar el primer tramo");
    assert.equal(r2((await saldoAFavor()) - antes), 5, "el sobrante es del último tramo, que sigue en pie");
  });
});

describe("Crédito, cobro conjunto y exoneración", () => {
  async function aCredito(lineas) {
    const v = await facturar(lineas);
    const c = exigir(await E.api.post(`/sales/${v.id}/credit`), "confirmar a crédito");
    assert.equal(c.data.status, "pendiente");
    return v;
  }

  it("una venta a crédito toma correlativo y queda pendiente", async () => {
    const v = await aCredito([{ producto: P.redondo, qty: 1 }]);
    const leida = await E.venta(v.id);
    assert.equal(leida.status, "pendiente");
    assert.ok(leida.invoice_number);
    assert.equal(r2(leida.balance), 12.5);
  });

  it("cobro conjunto: salda de la más vieja a la más nueva y la última queda parcial", async () => {
    const a = await aCredito([{ producto: P.redondo, qty: 2 }]); // 25
    const b = await aCredito([{ producto: P.redondo, qty: 2 }]); // 25
    const c = await aCredito([{ producto: P.redondo, qty: 2 }]); // 25
    // El lote toma la clave de idempotencia como batch_id (createBulkPayment).
    const lote = `lote-${Date.now()}`;
    const r = exigir(await E.api.post("/payments/bulk", {
      sale_ids: [c.id, a.id, b.id], amount: 60, currency_id: E.monedas.usd.id, exchange_rate: 1,
      payment_journal_id: E.diarios.efectivoUsd.id, payment_method: "efectivo",
      employee_id: E.empleado.id, reference_date: hoy(), idempotency_key: lote,
    }), "cobro conjunto");
    const estado = async (v) => (await E.venta(v.id)).status;
    assert.equal(await estado(a), "pagado");
    assert.equal(await estado(b), "pagado");
    assert.equal(await estado(c), "parcial");
    assert.equal(r2((await E.venta(c.id)).balance), 15);
    assert.equal(r2(r.total_applied), 60);

    // Quitar el lote lo deshace entero.
    const quitado = exigir(await E.api.del(`/payments/batch/${encodeURIComponent(lote)}`), "quitar lote");
    assert.equal(quitado.removed, 3);
    for (const v of [a, b, c]) assert.equal(await estado(v), "pendiente");
  });

  it("exonerar el saldo la cierra como exonerada y ya no admite cobros", async () => {
    const v = await aCredito([{ producto: P.caro, qty: 1 }]);
    exigir(await E.cobrar(v, { usd: 100 }));
    const f = exigir(await E.api.post(`/sales/${v.id}/forgive`, { reason: "Cliente frecuente", rate: E.tasa }), "exonerar");
    assert.equal(f.sale_status, "exonerado");
    assert.equal(r2(f.forgiven_now), 50);
    const r = await E.cobrar(v, { usd: 1 });
    assert.equal(r.ok, false);
    const leida = await E.venta(v.id);
    assert.equal(leida.balance, 0);
    assert.equal(r2(leida.amount_paid), 100, "lo exonerado no se disfraza de cobro");
  });

  it("la nota de crédito rebaja la deuda de una factura a crédito", async () => {
    const v = await aCredito([{ producto: P.redondo, qty: 2 }, { producto: P.caro, qty: 1 }]); // 175
    const leida = await E.venta(v.id);
    const linea = leida.items.find((i) => i.product_id === P.caro.id);
    exigir(await E.api.post(`/sales/${v.id}/return`, { items: [{ sale_item_id: linea.id, qty: 1 }], reason: "Defecto" }), "devolución");
    const despues = await E.venta(v.id);
    assert.equal(r2(despues.total_returned), 150);
    assert.equal(r2(despues.balance), 25);
    const pago = exigir(await E.cobrar(despues, { usd: 25 }));
    assert.equal(pago.sale_status, "pagado");
  });
});
