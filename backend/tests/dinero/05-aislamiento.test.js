/**
 * Aislamiento entre empresas, en lo que toca dinero.
 *
 * Dos empresas en la misma base. La B, con su administrador (todos los permisos de SU empresa),
 * intenta leer, cobrar, borrar, exonerar y devolver facturas de la A, y usar las cajas, clientes,
 * productos y series de la A en sus propias ventas. Nada de eso puede pasar, y la A tiene que
 * quedar exactamente como estaba.
 */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { iniciar, cerrar, exigir } = require("./apoyo/servidor");
const { crearEmpresa } = require("./apoyo/empresa");

const hoy = () => new Date().toISOString().slice(0, 10);
let A, B, prodA, prodB, ventaA, pagoA, ventaCreditoA;

before(async () => {
  await iniciar();
  A = await crearEmpresa({ tasa: 40 });
  B = await crearEmpresa({ tasa: 40 });
  prodA = await A.producto({ nombre: "Producto de A", precio: 10 });
  prodB = await B.producto({ nombre: "Producto de B", precio: 10 });
  ventaA = exigir(await A.vender([{ producto: prodA, qty: 2 }])).data;
  pagoA = exigir(await A.cobrar(ventaA, { usd: 5 })).data; // parcial: debe 15
  ventaCreditoA = exigir(await A.vender([{ producto: prodA, qty: 1 }])).data;
  exigir(await A.api.post(`/sales/${ventaCreditoA.id}/credit`));
});

after(cerrar);

// Rechazo de verdad: un 4xx (no un 500, que escondería un acceso a medias).
function rechazado(r, que) {
  assert.ok(r.status >= 400 && r.status < 500, `${que}: debía rechazarse con 4xx y dio ${r.status} ${r.message || ""}`);
}

async function ventaAIntacta() {
  const v = await A.venta(ventaA.id);
  assert.equal(v.status, "parcial");
  assert.equal(v.Payments.length, 1);
  assert.equal(Math.round(v.balance * 100) / 100, 15);
}

describe("La empresa B no toca el dinero de la A", () => {
  it("no ve la factura de A", async () => {
    rechazado(await B.api.get(`/sales/${ventaA.id}`), "leer factura ajena");
  });

  it("no la cobra (ni con su caja ni con la de A)", async () => {
    rechazado(await B.cobrar(ventaA, { usd: 15 }), "cobrar factura ajena con caja propia");
    rechazado(await B.cobrar(ventaA, { usd: 15, diario: A.diarios.efectivoUsd }), "cobrar factura ajena con caja ajena");
    await ventaAIntacta();
  });

  it("no la incluye en un cobro conjunto", async () => {
    rechazado(await B.api.post("/payments/bulk", {
      sale_ids: [ventaCreditoA.id], amount: 10, currency_id: B.monedas.usd.id, exchange_rate: 1,
      payment_journal_id: B.diarios.efectivoUsd.id, payment_method: "efectivo", reference_date: hoy(),
    }), "cobro conjunto con factura ajena");
    assert.equal((await A.venta(ventaCreditoA.id)).status, "pendiente");
  });

  it("no borra el cobro de A", async () => {
    rechazado(await B.api.del(`/payments/${pagoA.id}`), "borrar cobro ajeno");
    await ventaAIntacta();
  });

  it("no exonera ni devuelve la factura de A", async () => {
    rechazado(await B.api.post(`/sales/${ventaCreditoA.id}/forgive`, { reason: "intento", rate: 40 }), "exonerar factura ajena");
    const linea = (await A.venta(ventaA.id)).items[0];
    rechazado(await B.api.post(`/sales/${ventaA.id}/return`, { items: [{ sale_item_id: linea.id, qty: 1 }], reason: "intento" }), "devolver factura ajena");
    rechazado(await B.api.del(`/sales/${ventaCreditoA.id}`), "anular factura ajena");
    assert.equal((await A.venta(ventaCreditoA.id)).status, "pendiente");
    await ventaAIntacta();
  });

  it("no cobra su propia factura con una caja de A", async () => {
    const v = exigir(await B.vender([{ producto: prodB, qty: 1 }])).data;
    rechazado(await B.cobrar(v, { usd: 10, diario: A.diarios.efectivoUsd }), "cobro propio en caja ajena");
    assert.equal((await B.venta(v.id)).status, "borrador");
  });

  it("no factura con el producto, el cliente, la serie ni el almacén de A", async () => {
    const base = {
      items: [{ product_id: prodB.id, quantity: 1 }], paid: 0, customer_id: B.cliente.id, employee_id: B.empleado.id,
      currency_id: B.monedas.usd.id, exchange_rate: 1, serie_id: B.serie.id, warehouse_id: B.almacen.id,
    };
    rechazado(await B.api.post("/sales", { ...base, items: [{ product_id: prodA.id, quantity: 1 }] }), "producto ajeno");
    rechazado(await B.api.post("/sales", { ...base, customer_id: A.cliente.id }), "cliente ajeno");
    rechazado(await B.api.post("/sales", { ...base, serie_id: A.serie.id }), "serie ajena");
    rechazado(await B.api.post("/sales", { ...base, warehouse_id: A.almacen.id }), "almacén ajeno");
  });

  it("sus reportes de ventas y cobros no suman nada de A", async () => {
    const pendientes = exigir(await B.api.get("/payments/pending"), "pendientes de B");
    const ids = (pendientes.data || []).map((s) => s.id);
    assert.ok(!ids.includes(ventaA.id) && !ids.includes(ventaCreditoA.id), "cuentas por cobrar de B muestran facturas de A");
    const cobros = exigir(await B.api.get("/payments"), "cobros de B");
    assert.ok(!(cobros.data || []).some((p) => p.id === pagoA.id), "la lista de cobros de B muestra un cobro de A");
  });
});
