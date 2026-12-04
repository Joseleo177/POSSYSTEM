/**
 * Sin turno de caja abierto no se factura ni se cobra (services/cashSessions/turnoCaja.js).
 *
 * El caso que lo motivó (04-12-2026): la cajera cerró su turno en una ventana y siguió vendiendo
 * en otra pestaña que lo creía abierto; esas ventas y cobros no cayeron en ningún cierre. Y los
 * administradores cobraban desde Contabilidad sin turno. Vale para todos, admin incluido.
 */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { iniciar, cerrar, cliente, exigir } = require("./apoyo/servidor");
const { crearEmpresa, login } = require("./apoyo/empresa");

let E, P;

before(async () => {
  await iniciar();
  E = await crearEmpresa();
  P = await E.producto({ nombre: "Turno", precio: 10 });
});

after(cerrar);

async function nuevoCajero(nombre) {
  const roles = exigir(await E.api.get("/employees/roles"), "roles").data;
  const rol = roles.find((r) => r.name === "cashier");
  const usuario = `${nombre}_${Date.now().toString(36)}`;
  const clave = "CajeraSegura2026";
  exigir(await E.api.post("/employees", {
    username: usuario, password: clave, full_name: `Cajero ${nombre}`, role_id: rol.id, warehouse_ids: [E.almacen.id],
  }), "alta de cajero");
  const s = await login(usuario, clave);
  return { id: s.employee.id, api: cliente(s.token) };
}

const venta = (c, extra = {}) => c.api.post("/sales", {
  items: [{ product_id: P.id, quantity: 1 }],
  paid: 0, customer_id: E.cliente.id, employee_id: c.id,
  currency_id: E.monedas.usd.id, exchange_rate: 1, serie_id: E.serie.id, warehouse_id: E.almacen.id,
  discount_amount: 0, service_charge: 0, idempotency_key: `qa-t-${c.id}-${Date.now()}-${Math.random()}`,
  ...extra,
});
const cobro = (c, v, key = `qa-tp-${Date.now()}-${Math.random()}`) => c.api.post("/payments", {
  sale_id: v.id, amount: 10, currency_id: E.monedas.usd.id, exchange_rate: 1,
  payment_journal_id: E.diarios.efectivoUsd.id, payment_method: "efectivo", employee_id: c.id,
  reference_date: new Date().toISOString().slice(0, 10), idempotency_key: key,
});
const abrir = async (c) => exigir(await c.api.post("/cash-sessions/open", {
  employee_id: c.id, warehouse_id: E.almacen.id,
  journals: [{ journal_id: E.diarios.efectivoUsd.id, opening_amount: 0 }],
}), "abrir turno").data;
const cerrarTurno = async (c, t) => exigir(await c.api.post(`/cash-sessions/${t.id}/close`, {
  journals: [{ journal_id: E.diarios.efectivoUsd.id, closing_amount: 0 }],
}), "cerrar turno");

describe("Turno de caja obligatorio", () => {
  it("sin turno no se factura; la cuenta en espera sí", async () => {
    const c = await nuevoCajero("sinturno");
    const r = await venta(c);
    assert.equal(r.status, 409);
    assert.equal(r.code, "TURNO_CERRADO");
    assert.equal(r.sin_turno?.[0]?.id, E.almacen.id, "dice en qué sucursal falta el turno");

    const espera = await venta(c, { hold: true });
    assert.equal(espera.status, 201, "pausar una cuenta no es dinero: no pide turno");

    const estado = exigir(await c.api.get(`/cash-sessions/turno-cobro?warehouse_ids=${E.almacen.id}`), "turno-cobro").data;
    assert.equal(estado.exige, true);
    assert.equal(estado.sin_turno.length, 1);
  });

  it("turno cerrado en otra ventana: la venta y el cobro siguientes se rechazan, el reintento no", async () => {
    const c = await nuevoCajero("otraventana");
    const turno = await abrir(c);
    const v1 = exigir(await venta(c), "venta con turno").data;
    const clave = `qa-retry-${Date.now()}`;
    exigir(await cobro(c, v1, clave), "cobro con turno");
    const v2 = exigir(await venta(c), "segunda venta con turno").data;

    await cerrarTurno(c, turno);

    const nueva = await venta(c);
    assert.equal(nueva.status, 409, "la pestaña vieja ya no factura");
    const cobroTarde = await cobro(c, v2);
    assert.equal(cobroTarde.status, 409, "ni cobra lo que quedó pendiente");
    assert.equal(cobroTarde.code, "TURNO_CERRADO");

    // La caja perdió la respuesta del cobro que SÍ entró y reintenta con la misma clave.
    const reintento = exigir(await cobro(c, v1, clave), "reintento");
    assert.equal(reintento.duplicated, true, "devuelve el cobro ya registrado, sin pedir turno");

    // Cerrar dos veces el mismo turno: el código le dice a la caja que vuelva a la apertura.
    const otraVez = await c.api.post(`/cash-sessions/${turno.id}/close`, { journals: [] });
    assert.equal(otraVez.status, 409);
    assert.equal(otraVez.code, "TURNO_YA_CERRADO");
  });

  it("el administrador tampoco cobra sin turno, ni uno suelto ni uno conjunto", async () => {
    const v = exigir(await E.vender([{ producto: P, qty: 1 }]), "venta del admin").data;
    exigir(await E.api.post(`/sales/${v.id}/credit`), "a crédito");
    await cerrarTurno(E, E.turno);
    try {
      const suelto = await E.cobrar(v, { usd: 10 });
      assert.equal(suelto.status, 409);
      assert.equal(suelto.code, "TURNO_CERRADO");

      const conjunto = await E.api.post("/payments/bulk", {
        sale_ids: [v.id], amount: 10, currency_id: E.monedas.usd.id, exchange_rate: 1,
        payment_journal_id: E.diarios.efectivoUsd.id, payment_method: "efectivo",
        reference_date: new Date().toISOString().slice(0, 10), idempotency_key: `qa-bulk-${Date.now()}`,
      });
      assert.equal(conjunto.status, 409);
      assert.equal(conjunto.code, "TURNO_CERRADO");

      // La empresa que no trabaja con turnos apaga la regla.
      exigir(await E.api.put("/settings", { caja_exige_turno: "false" }), "apagar la regla");
      exigir(await E.cobrar(v, { usd: 10 }), "cobro con la regla apagada");
    } finally {
      exigir(await E.api.put("/settings", { caja_exige_turno: "true" }), "encender la regla");
      E.turno = await abrir({ id: E.empleado.id, api: E.api });
    }
  });
});
