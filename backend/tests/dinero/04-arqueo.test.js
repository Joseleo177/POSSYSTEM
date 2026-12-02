/**
 * Arqueo de caja contra el servidor real.
 *
 * Esperado de cada gaveta = fondo + cobros + ingresos − egresos (vueltos incluidos), del cajero
 * que REGISTRÓ cada movimiento. Lo que muestra el resumen del turno abierto tiene que ser lo
 * mismo que queda asentado al cerrarlo.
 */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { iniciar, cerrar, cliente, exigir } = require("./apoyo/servidor");
const { crearEmpresa, login } = require("./apoyo/empresa");

const r2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;
const hoy = () => new Date().toISOString().slice(0, 10);
let E, P, catEgreso, catIngreso;

before(async () => {
  await iniciar();
  E = await crearEmpresa({ tasa: 884.75 });
  P = {
    margen: await E.producto({ nombre: "Margen", precio: 4.06569 }),
    redondo: await E.producto({ nombre: "Redondo", precio: 12.5 }),
  };
  catEgreso = exigir(await E.api.get("/expenses/categories"), "categorías de egreso").data.find((c) => c.name !== "Cambio / Vuelto");
  catIngreso = exigir(await E.api.get("/incomes/categories"), "categorías de ingreso").data[0];
});

after(cerrar);

// Turno de un cajero con dos gavetas: $ y Bs.
async function abrirTurno(api, empleadoId, { fondoUsd = 50, fondoBs = 1000 } = {}) {
  const r = exigir(await api.post("/cash-sessions/open", {
    employee_id: empleadoId, warehouse_id: E.almacen.id,
    journals: [
      { journal_id: E.diarios.efectivoUsd.id, opening_amount: fondoUsd },
      { journal_id: E.diarios.efectivoBs.id, opening_amount: fondoBs },
    ],
  }), "abrir turno");
  return r.data || r.session || r;
}
const gaveta = (resumen, journal) => resumen.journal_summary.find((j) => j.journal_id === journal.id);
async function resumen(api, sesion) { return exigir(await api.get(`/cash-sessions/${sesion.id}/summary`), "resumen").data || {}; }

async function movimiento(api, tipo, { monto, diario, descripcion }) {
  const ruta = tipo === "egreso" ? "/expenses" : "/incomes";
  const cat = tipo === "egreso" ? catEgreso : catIngreso;
  const enBs = diario.currency_id === E.monedas.ves.id;
  return exigir(await api.post(ruta, {
    description: descripcion, amount: enBs ? monto / E.tasa : monto, category_id: cat.id,
    payment_journal_id: diario.id, payment_method: "efectivo",
    currency_id: diario.currency_id, rate: enBs ? E.tasa : 1, date: hoy(), warehouse_id: E.almacen.id,
  }), tipo);
}

describe("Arqueo de caja", () => {
  it("esperado = fondo + cobros + ingresos − egresos − vueltos, y el cierre asienta lo mismo", async () => {
    // Cajero propio para que el turno no se mezcle con las otras pruebas.
    const cajero = await nuevoCajero("arqueo1", { "accounting.income": true, "accounting.expense": true });
    const turno = await abrirTurno(cajero.api, cajero.id);

    const v1 = exigir(await venderComo(cajero, [{ producto: P.redondo, qty: 2 }])).data;          // $25
    exigir(await cobrarComo(cajero, v1, { usd: 25 }));
    const v2 = exigir(await venderComo(cajero, [{ producto: P.margen, qty: 3 }])).data;           // $12,21
    exigir(await cobrarComo(cajero, v2, {
      usd: 20, extra: { received_amount: 20, change_given: 7.79, change_parts: [{ journal_id: E.diarios.efectivoUsd.id, payment_method: "efectivo", amount: 7.79 }] },
    }));
    const v3 = exigir(await venderComo(cajero, [{ producto: P.margen, qty: 2 }])).data;
    const bs3 = r2(r2(4.06569 * E.tasa) * 2);
    exigir(await cobrarComo(cajero, v3, { bs: bs3, diario: E.diarios.efectivoBs }));
    await movimiento(cajero.api, "ingreso", { monto: 10, diario: E.diarios.efectivoUsd, descripcion: "Fondo extra" });
    await movimiento(cajero.api, "egreso", { monto: 3, diario: E.diarios.efectivoUsd, descripcion: "Hielo" });
    await movimiento(cajero.api, "egreso", { monto: 200, diario: E.diarios.efectivoBs, descripcion: "Bolsas" });

    const esperadoUsd = r2(50 + 25 + 20 + 10 - 7.79 - 3);   // 94.21
    const esperadoBs = r2(1000 + bs3 - 200);
    const abierto = await resumen(cajero.api, turno);
    assert.equal(r2(gaveta(abierto, E.diarios.efectivoUsd).expected_amount), esperadoUsd, "gaveta en $ del turno abierto");
    assert.equal(r2(gaveta(abierto, E.diarios.efectivoBs).expected_amount), esperadoBs, "gaveta en Bs del turno abierto");

    const cierre = exigir(await cajero.api.post(`/cash-sessions/${turno.id}/close`, {
      journals: [
        { journal_id: E.diarios.efectivoUsd.id, closing_amount: esperadoUsd },
        { journal_id: E.diarios.efectivoBs.id, closing_amount: esperadoBs - 5 },
      ],
    }), "cerrar turno");
    assert.ok(cierre);
    const cerrado = await resumen(cajero.api, turno);
    assert.equal(r2(gaveta(cerrado, E.diarios.efectivoUsd).expected_amount), esperadoUsd, "el cierre asienta lo que mostraba el turno");
    assert.equal(gaveta(cerrado, E.diarios.efectivoUsd).difference, 0);
    assert.equal(gaveta(cerrado, E.diarios.efectivoBs).difference, -5, "faltan Bs.5 en la gaveta de bolívares");
  });

  it("quitar un cobro con vuelto deja la gaveta como si no hubiera pasado", async () => {
    const cajero = await nuevoCajero("arqueo2");
    const turno = await abrirTurno(cajero.api, cajero.id, { fondoUsd: 40 });
    const v = exigir(await venderComo(cajero, [{ producto: P.margen, qty: 3 }])).data;
    const r = exigir(await cobrarComo(cajero, v, {
      usd: 20, extra: { received_amount: 20, change_given: 7.79, change_parts: [{ journal_id: E.diarios.efectivoUsd.id, payment_method: "efectivo", amount: 7.79 }] },
    }));
    assert.equal(r2(gaveta(await resumen(cajero.api, turno), E.diarios.efectivoUsd).expected_amount), r2(40 + 20 - 7.79));
    exigir(await E.api.del(`/payments/${r.data.id}`), "quitar cobro");
    assert.equal(r2(gaveta(await resumen(cajero.api, turno), E.diarios.efectivoUsd).expected_amount), 40);
  });

  it("el cobro es de quien lo registró: la factura de otra cajera cobrada aquí entra en esta gaveta", async () => {
    const maria = await nuevoCajero("maria");
    const pedro = await nuevoCajero("pedro");
    const turnoMaria = await abrirTurno(maria.api, maria.id, { fondoUsd: 0 });
    const turnoPedro = await abrirTurno(pedro.api, pedro.id, { fondoUsd: 0 });
    // María vende a crédito; Pedro cobra después.
    const v = exigir(await venderComo(maria, [{ producto: P.redondo, qty: 1 }])).data;
    exigir(await maria.api.post(`/sales/${v.id}/credit`), "a crédito");
    exigir(await cobrarComo(pedro, v, { usd: 12.5 }));
    assert.equal(r2(gaveta(await resumen(maria.api, turnoMaria), E.diarios.efectivoUsd).expected_amount), 0, "a María no le entra lo que cobró Pedro");
    assert.equal(r2(gaveta(await resumen(pedro.api, turnoPedro), E.diarios.efectivoUsd).expected_amount), 12.5, "a Pedro sí");
  });
});

// ── Cajeros ─────────────────────────────────────────────────────────────────────────────
async function nuevoCajero(nombre, excepciones = null) {
  const roles = exigir(await E.api.get("/employees/roles"), "roles").data;
  const rol = roles.find((r) => r.name === "cashier");
  const usuario = `${nombre}_${Date.now().toString(36)}`;
  const clave = "CajeraSegura2026";
  const alta = exigir(await E.api.post("/employees", {
    username: usuario, password: clave, full_name: `Cajero ${nombre}`, role_id: rol.id, warehouse_ids: [E.almacen.id],
  }), "alta de cajero");
  // Permisos de más para esta persona (permisos granulares: rol + excepciones).
  if (excepciones) {
    const id = alta.data?.id ?? alta.employee?.id;
    exigir(await E.api.put(`/employees/${id}/permissions`, { overrides: excepciones }), "excepciones de permisos");
  }
  const s = await login(usuario, clave);
  return { id: s.employee.id, api: cliente(s.token) };
}

// Como E.vender / E.cobrar, pero con la sesión de otro empleado.
async function venderComo(c, lineas) {
  return c.api.post("/sales", {
    items: lineas.map((l) => ({ product_id: l.producto.id, quantity: l.qty })),
    paid: 0, customer_id: E.cliente.id, employee_id: c.id,
    currency_id: E.monedas.usd.id, exchange_rate: 1, serie_id: E.serie.id, warehouse_id: E.almacen.id,
    discount_amount: 0, service_charge: 0, idempotency_key: `qa-${c.id}-${Date.now()}-${Math.random()}`,
  });
}
async function cobrarComo(c, venta, { usd, bs, diario, extra = {} }) {
  const enBs = bs != null;
  const j = diario || (enBs ? E.diarios.pagoMovil : E.diarios.efectivoUsd);
  return c.api.post("/payments", {
    sale_id: venta.id, amount: enBs ? bs / E.tasa : usd,
    currency_id: enBs ? E.monedas.ves.id : E.monedas.usd.id, exchange_rate: enBs ? E.tasa : 1,
    payment_journal_id: j.id, payment_method: j.type, employee_id: c.id, reference_date: hoy(),
    idempotency_key: `qa-pago-${c.id}-${Date.now()}-${Math.random()}`, ...extra,
  });
}
