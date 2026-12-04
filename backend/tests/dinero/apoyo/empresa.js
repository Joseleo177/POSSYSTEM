/**
 * Una empresa de prueba completa, armada por la API como la arma el superusuario: roles,
 * monedas, métodos de pago y administrador salen del alta real (controllers/companies.js).
 * Encima se le agrega una tienda, su serie, cajas en $ y en Bs, un cliente y productos.
 *
 * Cada llamada crea una empresa nueva y aislada, así las pruebas no se pisan entre sí.
 */
const bcrypt = require("bcryptjs");
const { cliente, exigir } = require("./servidor");
const { Employee } = require("../../../src/models");
const { runWithoutTenant } = require("../../../src/utils/tenantStorage");

const CLAVE_SU = "Superusuario2026";
let superToken = null;
let contador = 0;

async function login(username, password) {
  const r = exigir(await cliente().post("/auth/login", { username, password }), `login ${username}`);
  return r;
}

// El superusuario que siembran las migraciones, con una clave conocida. Solo existe en la base de
// pruebas (preparar-base.js se niega a tocar otra).
async function superusuario() {
  if (superToken) return cliente(superToken);
  const hash = await bcrypt.hash(CLAVE_SU, 4);
  await runWithoutTenant(() => Employee.update(
    { password_hash: hash, must_change_password: false },
    { where: { username: "admin", is_superuser: true } },
  ));
  superToken = (await login("admin", CLAVE_SU)).token;
  return cliente(superToken);
}

/**
 * @param {object} opts
 * @param {number} opts.tasa        tasa del bolívar (Bs por $)
 * @param {object} opts.extras      banderas de la empresa (iva_enabled, cocina_enabled…)
 */
async function crearEmpresa({ tasa = 36.5, extras = {} } = {}) {
  const su = await superusuario();
  contador += 1;
  // Único aunque se reutilice la base (-Rapido): el PID del contenedor se repite entre corridas.
  // Corto, porque también arma el prefijo de las series.
  const sello = `${Date.now().toString(36).slice(-5)}${contador.toString(36)}`;
  const usuario = `qa_${sello}`;
  const clave = "PruebaDinero2026";

  const alta = exigir(await su.post("/companies", {
    name: `QA Dinero ${sello}`, admin_username: usuario, admin_password: clave, ...extras,
  }), "alta de empresa");
  const company = alta.company;

  const sesion = await login(usuario, clave);
  const api = cliente(sesion.token);
  const empleado = sesion.employee;

  // Monedas que nacen con la empresa: USD base y VES local.
  const monedas = exigir(await api.get("/currencies"), "monedas").data;
  const usd = monedas.find((c) => c.code === "USD");
  const ves = monedas.find((c) => c.code === "VES");
  exigir(await api.put(`/currencies/${ves.id}/rate`, { exchange_rate: tasa }), "tasa VES");
  ves.exchange_rate = tasa;

  const almacen = exigir(await api.post("/warehouses", { name: `Tienda ${sello}` }), "almacén").data;
  const serie = exigir(await api.post("/series", { name: "Factura", prefix: `Q${sello}`.replace(/_/g, ""), warehouse_id: almacen.id }), "serie").data;
  exigir(await api.post(`/series/${serie.id}/ranges`, { start_number: 1, end_number: 999999 }), "rango de la serie");
  // Las devoluciones se numeran con una serie de notas de crédito de la sucursal.
  const serieNc = exigir(await api.post("/series", { name: "Nota de crédito", prefix: `N${sello}`.replace(/_/g, ""), type: "nc", warehouse_id: almacen.id }), "serie NC").data;
  exigir(await api.post(`/series/${serieNc.id}/ranges`, { start_number: 1, end_number: 999999 }), "rango NC");

  const diario = async (name, type, currency_id) => exigir(await api.post("/payment-journals", {
    name, type, currency_id, warehouse_ids: [almacen.id],
  }), `diario ${name}`).data;
  const diarios = {
    efectivoUsd: await diario("Efectivo $", "efectivo", usd.id),
    efectivoBs: await diario("Efectivo Bs", "efectivo", ves.id),
    pagoMovil: await diario("Pago movil Bs", "pago_movil", ves.id),
    zelle: await diario("Zelle", "zelle", usd.id),
  };

  // Sin turno abierto no se factura ni se cobra (services/cashSessions/turnoCaja.js): el
  // administrador de la empresa de prueba trabaja con su turno, como en la caja.
  const turno = exigir(await api.post("/cash-sessions/open", {
    employee_id: empleado.id, warehouse_id: almacen.id,
    journals: [{ journal_id: diarios.efectivoUsd.id, opening_amount: 0 }, { journal_id: diarios.efectivoBs.id, opening_amount: 0 }],
  }), "abrir turno").data;

  const clienteFinal = exigir(await api.post("/customers", { name: "Cliente QA", type: "cliente", rif: `V${sello}`.replace(/_/g, "") }), "cliente").data;

  const empresa = {
    company, api, empleado, usuario, clave, tasa,
    monedas: { usd, ves }, almacen, serie, diarios, cliente: clienteFinal, turno,
  };

  // Producto con existencia en la tienda.
  empresa.producto = async ({ nombre, precio, costo = null, stock = 100000, unidad = "unidad", extra = {} }) => {
    const p = exigir(await api.post("/products", {
      name: nombre || `Prod ${Math.random().toString(36).slice(2, 8)}`,
      price: precio, cost_price: costo, unit: unidad, ...extra,
    }), "producto").data;
    if (stock > 0 && !extra.is_service && !extra.is_combo) {
      exigir(await api.post(`/warehouses/${almacen.id}/stock`, { product_id: p.id, qty: stock }), "existencia");
    }
    return p;
  };

  // Una venta como la manda la caja (CartContext.checkout → createPayload).
  empresa.vender = async (lineas, { descuento = 0, recargo = 0, moneda = "USD", customer = true, extra = {} } = {}) => {
    const enBs = moneda === "VES";
    return api.post("/sales", {
      items: lineas.map((l) => ({
        product_id: l.product_id ?? l.producto.id,
        quantity: l.quantity ?? l.qty,
        line_discount: l.line_discount ?? null,
      })),
      paid: 0,
      customer_id: customer ? clienteFinal.id : null,
      employee_id: empleado.id,
      currency_id: enBs ? ves.id : usd.id,
      exchange_rate: enBs ? tasa : 1,
      serie_id: serie.id,
      warehouse_id: almacen.id,
      discount_amount: descuento,
      fx_rate: null, fx_discount: 0, fx_currency_id: null,
      service_charge: recargo,
      idempotency_key: `qa-${sello}-${Date.now()}-${Math.random()}`,
      ...extra,
    });
  };

  // Un cobro como lo manda PaymentFormModal (pago simple). `bs` = bolívares tecleados; `usd` =
  // dólares tecleados. Lo que viaja es el monto en base: Bs / tasa sin redondear, $ a 2 decimales.
  empresa.cobrar = async (venta, { bs, usd: dolares, diario: journal, tasaCobro, extra = {} } = {}) => {
    const enBs = bs != null;
    const r = enBs ? (tasaCobro ?? tasa) : 1;
    const j = journal || (enBs ? diarios.pagoMovil : diarios.efectivoUsd);
    return api.post("/payments", {
      sale_id: venta.id,
      amount: enBs ? bs / r : Math.round(dolares * 100) / 100,
      currency_id: enBs ? ves.id : usd.id,
      exchange_rate: r,
      payment_journal_id: j.id,
      payment_method: j.type,
      employee_id: empleado.id,
      reference_date: new Date().toISOString().slice(0, 10),
      reference_number: enBs ? "123456" : null,
      idempotency_key: `qa-pago-${sello}-${Date.now()}-${Math.random()}`,
      ...extra,
    });
  };

  empresa.venta = async (id) => exigir(await api.get(`/sales/${id}`), "leer venta").data;

  return empresa;
}

module.exports = { crearEmpresa, superusuario, login };
