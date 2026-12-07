'use strict';

// Nómina básica (migración 20261207100000-nomina). Un extra general (companies.nomina_enabled):
// sirve a cualquier rubro y NO aplica las reglas de la LOTTT (IVSS, FAOV, INCES, prestaciones,
// utilidades ni vacaciones). Si algún día hacen falta, entran como bono o descuento a mano.
//
//  - La persona es la de Comisiones y Propinas (sellers) con sus datos de nómina: sueldo de UN
//    período, frecuencia (semanal, quincenal, mensual), cargo, ingreso y un horario referencial.
//  - Adelantos y préstamos (nomina_anticipos) salen como egreso desde este módulo. Lo que queda
//    por descontar es el monto menos lo descontado en recibos vivos.
//  - El recibo (nomina_recibos + líneas) se arma con lo sugerido y se edita al pagar. Suman el
//    sueldo, los bonos, las comisiones y las propinas pendientes; restan adelantos, la cuota del
//    préstamo, las compras que la tienda elige cruzar y otros descuentos. El neto no puede ser
//    negativo y sale como UN egreso "Nómina" (ninguno si el neto es 0).
//  - Comisiones y propinas se pagan dentro del recibo: commission_payouts / tip_payouts con
//    nomina_recibo_id, que cuentan mientras el recibo esté vivo.
//  - Las compras se saldan sin mover caja, como el cruce de cuentas: pagos sin diario, método
//    'nomina', lote 'nomina:<id>'. Los reportes de dinero ya excluyen los pagos sin diario.
//  - Anular el recibo, o su egreso en Contabilidad, lo deshace entero: las facturas vuelven a
//    deberse, los adelantos y la cuota vuelven a quedar por descontar y las comisiones y
//    propinas vuelven a deberse.

const {
  sequelize, Sequelize, Seller, Customer, Company, Expense, ExpenseCategory, Warehouse, Sale, Payment, Return,
  CommissionPayout, TipPayout, NominaAnticipo, NominaRecibo, NominaReciboLinea,
} = require("../../models");
const { sanitizeDate, TZ } = require("../reports/shared");
const { toLocalDate } = require("../../utils/localDate");
const { resolveMethod } = require("../../utils/journalMethod");
const { assertWarehouseAccess, visibleWarehouseIds } = require("../../middleware/auth");
const { assertJournalsInWarehouse } = require("../../utils/journalWarehouse");
const { resolveSaleStatus, saleSettleTolerance, settleToleranceSql } = require("../../utils/saleBalance");
const { getSaleBalance } = require("../payments/shared");
const comisiones = require("../commissions");
const propinas = require("../tips");

const QT = Sequelize.QueryTypes;
const { Op } = Sequelize;
const r2 = (n) => Math.round((parseFloat(n) || 0) * 100) / 100;
const r5 = (n) => Math.round((parseFloat(n) || 0) * 1e5) / 1e5;
const num = (v) => parseFloat(String(v ?? "").replace(",", "."));
const fail = (message, status = 400) => Object.assign(new Error(message), { status, isOperational: true });
const q = (sql, replacements, transaction) => sequelize.query(sql, { replacements, type: QT.SELECT, transaction });

const FRECUENCIAS = ["semanal", "quincenal", "mensual"];
const DIAS = ["lun", "mar", "mie", "jue", "vie", "sab", "dom"];
const SUMAN = ["sueldo", "bono", "comision", "propina"];
const CATEGORIA = { recibo: "Nómina", adelanto: "Adelantos de nómina", prestamo: "Préstamos a trabajadores" };

// ── Extra de la empresa ──────────────────────────────────────────────────────

async function nominaActiva(companyId) {
  if (!companyId) return false;
  const c = await Company.findByPk(companyId, { attributes: ["nomina_enabled"] });
  return !!c?.nomina_enabled;
}

async function extras(companyId) {
  const c = await Company.findByPk(companyId, { attributes: ["comisiones_enabled", "propinas_enabled"] });
  return { comisiones: !!c?.comisiones_enabled, propinas: !!c?.propinas_enabled };
}

// ── Fechas (YYYY-MM-DD, sin hora) ────────────────────────────────────────────

const hoy = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const aFecha = (s) => new Date(`${s}T00:00:00Z`);
const aTexto = (d) => d.toISOString().slice(0, 10);
const sumarDias = (s, n) => { const d = aFecha(s); d.setUTCDate(d.getUTCDate() + n); return aTexto(d); };
const finDeMes = (s) => { const d = aFecha(s); return aTexto(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))); };
const sumarMes = (s) => {
  const d = aFecha(s);
  const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 0)).getUTCDate();
  return aTexto(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, Math.min(d.getUTCDate(), ultimo))));
};

function finDelPeriodo(desde, frecuencia) {
  const dia = parseInt(desde.slice(8, 10), 10);
  if (frecuencia === "semanal") return sumarDias(desde, 6);
  if (frecuencia === "mensual") return dia === 1 ? finDeMes(desde) : sumarDias(sumarMes(desde), -1);
  if (dia === 1) return `${desde.slice(0, 8)}15`;
  if (dia === 16) return finDeMes(desde);
  return sumarDias(desde, 14);
}

// El que sigue al último pago; sin pagos, el período en que cae hoy.
function periodoSugerido(frecuencia, ultimoHasta, hoyStr = hoy()) {
  let desde;
  if (ultimoHasta) desde = sumarDias(ultimoHasta, 1);
  else if (frecuencia === "semanal") desde = sumarDias(hoyStr, -((aFecha(hoyStr).getUTCDay() + 6) % 7));
  else if (frecuencia === "mensual") desde = `${hoyStr.slice(0, 8)}01`;
  else desde = parseInt(hoyStr.slice(8, 10), 10) <= 15 ? `${hoyStr.slice(0, 8)}01` : `${hoyStr.slice(0, 8)}16`;
  return { desde, hasta: finDelPeriodo(desde, FRECUENCIAS.includes(frecuencia) ? frecuencia : "quincenal") };
}

// ── Personal ─────────────────────────────────────────────────────────────────

// { lun: { desde: "08:00", hasta: "17:00" }, ... }: el día que no está es libre.
function normalizarHorario(h) {
  const fuente = h && typeof h === "object" ? h : {};
  const hora = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || "")) ? String(v) : null);
  const out = {};
  for (const d of DIAS) {
    const v = fuente[d];
    if (!v) continue;
    const desde = hora(v.desde), hasta = hora(v.hasta);
    if (!desde || !hasta) throw fail(`Revisa el horario del ${NOMBRE_DIA[d]}: falta la hora de entrada o de salida`);
    out[d] = { desde, hasta };
  }
  return out;
}
const NOMBRE_DIA = { lun: "lunes", mar: "martes", mie: "miércoles", jue: "jueves", vie: "viernes", sab: "sábado", dom: "domingo" };

const ficha = (s) => ({
  id: s.id, code: s.code, name: s.name, doc_id: s.doc_id, phone: s.phone, warehouse_id: s.warehouse_id,
  employee_id: s.employee_id, active: s.active, en_nomina: s.en_nomina, cargo: s.cargo,
  fecha_ingreso: s.fecha_ingreso, sueldo: r2(s.sueldo), frecuencia: s.frecuencia, horario: s.horario || {},
  customer_id: s.customer_id, customer_name: s.customer_name ?? null, customer_rif: s.customer_rif ?? null,
});

async function listarPersonal({ all = false } = {}) {
  const filas = await q(`
    SELECT s.*, c.name AS customer_name, c.rif AS customer_rif
      FROM sellers s
      LEFT JOIN customers c ON c.id = s.customer_id
     WHERE s.company_id = :cid ${all ? "" : "AND s.active"}
     ORDER BY s.en_nomina DESC, s.active DESC, s.code, s.name`, { cid: companyIdActual() });
  return filas.map(ficha);
}

// La empresa de la sesión (el filtro de los modelos no alcanza a los SELECT crudos).
function companyIdActual() {
  const { tenantStorage } = require("../../utils/tenantStorage");
  const cid = tenantStorage.getStore()?.company_id;
  if (!cid) throw fail("Falta la empresa de la sesión", 403);
  return cid;
}

/**
 * Crea o edita una persona desde Nómina. Los datos comunes (código, nombre, cédula, sucursal,
 * usuario, % de comisión) se conservan si no vienen: el mismo registro lo usan Comisiones y
 * Propinas.
 */
async function guardarPersona(id, body) {
  const actual = id ? await Seller.findByPk(id) : null;
  if (id && !actual) throw fail("Persona no encontrada", 404);
  const base = actual ? actual.toJSON() : {};

  const sueldo = body.sueldo === undefined ? (actual ? parseFloat(actual.sueldo) : 0) : num(body.sueldo);
  if (!Number.isFinite(sueldo) || sueldo < 0) throw fail("El sueldo no puede ser negativo");
  const frecuencia = body.frecuencia ?? base.frecuencia ?? "quincenal";
  if (!FRECUENCIAS.includes(frecuencia)) throw fail("La frecuencia de pago es semanal, quincenal o mensual");
  const horario = body.horario === undefined ? (base.horario || {}) : normalizarHorario(body.horario);
  const customerId = body.customer_id === undefined ? (base.customer_id || null) : (parseInt(body.customer_id) || null);
  if (customerId) {
    const c = await Customer.findByPk(customerId, { attributes: ["id", "type"] });
    if (!c) throw fail("Esa ficha de cliente no existe");
    if (c.type === "proveedor") throw fail("Enlaza una ficha de cliente, no de proveedor");
    // Una ficha, una persona: si no, las mismas facturas aparecerían para descontar a dos.
    if (customerId !== base.customer_id) {
      const otra = await Seller.findOne({
        where: { customer_id: customerId, ...(id ? { id: { [Op.ne]: id } } : {}) },
        attributes: ["code", "name"],
      });
      if (otra) throw fail(`Esa ficha de cliente ya es de ${otra.name} (${otra.code})`, 409);
    }
  }

  // Un usuario es de una sola persona: con dos, las propinas de la tablet no sabrían a quién ir.
  const employeeId = body.employee_id === undefined ? (base.employee_id || null) : (parseInt(body.employee_id) || null);
  if (employeeId && employeeId !== base.employee_id) {
    const otra = await Seller.findOne({
      where: { employee_id: employeeId, active: true, ...(id ? { id: { [Op.ne]: id } } : {}) },
      attributes: ["code", "name"],
    });
    if (otra) throw fail(`Ese usuario ya está enlazado a ${otra.name} (${otra.code})`, 409);
  }
  // Cédula como en los contactos ("V-12345678"): así su ficha de cliente se encuentra por ella.
  const docId = body.doc_id === undefined ? base.doc_id : String(body.doc_id || "").trim().toUpperCase();

  const comun = await comisiones.saveSeller(id || null, {
    ...base, ...body,
    commission_pct: base.commission_pct ?? 0,
    // saveSeller trata "" y undefined como vacío: lo que no vino queda como estaba.
    doc_id: docId, phone: body.phone ?? base.phone,
    warehouse_id: body.warehouse_id === undefined ? base.warehouse_id : body.warehouse_id,
    employee_id: employeeId,
    active: body.active === undefined ? base.active !== false : body.active !== false,
  });
  const seller = await Seller.findByPk(comun.id);
  await seller.update({
    en_nomina: body.en_nomina === undefined ? (actual ? actual.en_nomina : true) : !!body.en_nomina,
    cargo: body.cargo === undefined ? base.cargo ?? null : String(body.cargo || "").trim().slice(0, 80) || null,
    fecha_ingreso: body.fecha_ingreso === undefined ? base.fecha_ingreso ?? null : sanitizeDate(body.fecha_ingreso) || null,
    sueldo: r2(sueldo),
    frecuencia,
    horario,
    customer_id: customerId,
  });
  return ficha(seller.toJSON());
}

// Su ficha de cliente para venderle a crédito: la que tenga su cédula, o una nueva.
async function fichaCliente(id) {
  const seller = await Seller.findByPk(id);
  if (!seller) throw fail("Persona no encontrada", 404);
  if (seller.customer_id) {
    const c = await Customer.findByPk(seller.customer_id, { attributes: ["id", "name", "rif"] });
    if (c) return { customer_id: c.id, customer_name: c.name, customer_rif: c.rif, creada: false };
  }
  let cliente = null;
  if (seller.doc_id) {
    cliente = await Customer.findOne({ where: { rif: seller.doc_id, type: { [Op.ne]: "proveedor" } }, attributes: ["id", "name", "rif"] });
    const otra = cliente && await Seller.findOne({ where: { customer_id: cliente.id, id: { [Op.ne]: seller.id } }, attributes: ["code", "name"] });
    if (otra) throw fail(`La ficha de cliente con la cédula ${seller.doc_id} ya es de ${otra.name} (${otra.code})`, 409);
  }
  const creada = !cliente;
  if (!cliente) {
    cliente = await Customer.create({
      type: "cliente", name: seller.name, rif: seller.doc_id || null, phone: seller.phone || null,
      notes: "Trabajador (Nómina): sus compras a crédito se descuentan de su pago.",
    });
  }
  await seller.update({ customer_id: cliente.id });
  return { customer_id: cliente.id, customer_name: cliente.name, customer_rif: cliente.rif, creada };
}

// ── Lo pendiente ─────────────────────────────────────────────────────────────

// Adelantos y préstamos vivos con lo que falta por descontar.
async function anticipos({ sellerId = null, soloPendientes = false, transaction } = {}) {
  const cid = companyIdActual();
  const filas = await q(`
    SELECT a.id, a.seller_id, a.tipo, a.monto::float AS monto, a.cuota::float AS cuota, a.fecha, a.notas, a.estado,
           a.expense_id, a.created_at, s.name AS persona, s.code,
           COALESCE((SELECT SUM(l.monto) FROM nomina_recibo_lineas l JOIN nomina_recibos r ON r.id = l.recibo_id
                      WHERE l.anticipo_id = a.id AND r.estado = 'activo'), 0)::float AS descontado,
           j.name AS journal_name, e.amount::float AS expense_amount, COALESCE(e.rate, 1)::float AS rate, cu.symbol AS currency_symbol,
           em.full_name AS employee_name
      FROM nomina_anticipos a
      JOIN sellers s ON s.id = a.seller_id
      LEFT JOIN expenses e ON e.id = a.expense_id
      LEFT JOIN payment_journals j ON j.id = e.payment_journal_id
      LEFT JOIN currencies cu ON cu.id = e.currency_id
      LEFT JOIN employees em ON em.id = a.employee_id
     WHERE a.company_id = :cid ${sellerId ? "AND a.seller_id = :sid" : ""}
     ORDER BY a.fecha DESC, a.id DESC`, { cid, sid: sellerId }, transaction);
  return filas
    .map(a => ({ ...a, monto: r2(a.monto), cuota: a.cuota == null ? null : r2(a.cuota), descontado: r2(a.descontado), saldo: a.estado === "activo" ? r2(a.monto - a.descontado) : 0 }))
    .filter(a => !soloPendientes || (a.estado === "activo" && a.saldo > 0.005));
}

// Facturas a crédito de una o varias fichas de cliente con saldo. Mismo saldo que Cuentas por
// cobrar (services/sales/receivables): total − cobrado − devuelto − exonerado, con su margen.
async function comprasPendientes(customerIds, req, transaction) {
  const ids = (Array.isArray(customerIds) ? customerIds : [customerIds]).map(Number).filter(Boolean);
  if (!ids.length) return [];
  const visibles = await visibleWarehouseIds(req);
  const filtro = visibles ? (visibles.length ? `AND s.warehouse_id IN (${visibles.filter(Number.isInteger).join(",")})` : "AND FALSE") : "";
  const filas = await q(`
    SELECT * FROM (
      SELECT s.id, s.invoice_number, s.customer_id, s.created_at, s.total::float AS total, s.warehouse_id, w.name AS warehouse_name,
             (COALESCE((SELECT SUM(py.amount) - COALESCE(SUM(py.change_given) FILTER (WHERE py.change_journal_id IS NOT NULL), 0)
                          FROM payments py WHERE py.sale_id = s.id), 0) + COALESCE(s.credit_applied, 0))::float AS pagado,
             COALESCE((SELECT SUM(r.total) FROM returns r WHERE r.sale_id = s.id AND r.status <> 'anulado'), 0)::float AS devuelto,
             COALESCE(s.forgiven_amount, 0)::float AS exonerado,
             ${settleToleranceSql("s")}::float AS tolerancia
        FROM sales s
        LEFT JOIN warehouses w ON w.id = s.warehouse_id
       WHERE s.company_id = :cid AND s.customer_id IN (:ids) AND s.status IN ('pendiente', 'parcial') ${filtro}
    ) x
    WHERE x.total - x.pagado - x.devuelto - x.exonerado > x.tolerancia
    ORDER BY x.created_at, x.id`, { cid: companyIdActual(), ids }, transaction);
  return filas.map(f => ({
    id: f.id, invoice_number: f.invoice_number, customer_id: f.customer_id, created_at: f.created_at,
    warehouse_name: f.warehouse_name, total: r2(f.total), saldo: r2(f.total - f.pagado - f.devuelto - f.exonerado),
  }));
}

// El último recibo vivo de cada persona (el período que cubrió y cuándo se pagó).
async function ultimosRecibos(sellerIds) {
  if (!sellerIds.length) return new Map();
  const filas = await q(`
    SELECT DISTINCT ON (r.seller_id) r.seller_id, r.id, r.period_from, r.period_to, r.paid_at, r.neto::float AS neto
      FROM nomina_recibos r
     WHERE r.company_id = :cid AND r.estado = 'activo' AND r.seller_id IN (:ids)
     ORDER BY r.seller_id, COALESCE(r.period_to, r.paid_at) DESC, r.id DESC`, { cid: companyIdActual(), ids: sellerIds });
  return new Map(filas.map(f => [f.seller_id, f]));
}

// ── Resumen: a quién hay que pagarle ─────────────────────────────────────────

async function resumen(req) {
  const cid = companyIdActual();
  const ex = await extras(cid);
  const gente = (await listarPersonal({ all: true })).filter(s => s.en_nomina);
  const ids = gente.map(s => s.id);
  const [ultimos, pend, compras, com, prop] = await Promise.all([
    ultimosRecibos(ids),
    anticipos({ soloPendientes: true }),
    comprasPendientes(gente.map(s => s.customer_id).filter(Boolean), req),
    ex.comisiones ? comisiones.saldos(cid) : new Map(),
    ex.propinas ? propinas.saldos(cid) : new Map(),
  ]);
  const hoyStr = hoy();
  const data = gente.map(s => {
    const ult = ultimos.get(s.id) || null;
    const misAnt = pend.filter(a => a.seller_id === s.id);
    const adelantos = r2(misAnt.filter(a => a.tipo === "adelanto").reduce((t, a) => t + a.saldo, 0));
    const prestamos = r2(misAnt.filter(a => a.tipo === "prestamo").reduce((t, a) => t + a.saldo, 0));
    const cuotas = r2(misAnt.filter(a => a.tipo === "prestamo").reduce((t, a) => t + Math.min(a.saldo, a.cuota || a.saldo), 0));
    const deuda = r2(compras.filter(c => c.customer_id === s.customer_id).reduce((t, c) => t + c.saldo, 0));
    const comision = Math.max(0, com.get(s.id) || 0);
    const propina = Math.max(0, prop.get(s.id) || 0);
    const periodo = periodoSugerido(s.frecuencia, ult?.period_to || null, hoyStr);
    return {
      ...s, ultimo: ult, periodo,
      // Vencido: el período sugerido ya terminó y no se ha pagado.
      vencido: periodo.hasta < hoyStr,
      comision: r2(comision), propina: r2(propina),
      adelantos, prestamos, cuotas, compras: deuda,
      estimado: r2(Math.max(0, s.sueldo + comision + propina - adelantos - cuotas)),
    };
  });
  const sum = (k) => r2(data.filter(s => s.active).reduce((t, s) => t + (s[k] || 0), 0));
  return {
    extras: ex,
    data,
    totals: { sueldos: sum("sueldo"), estimado: sum("estimado"), adelantos: sum("adelantos"), prestamos: sum("prestamos"), compras: sum("compras") },
  };
}

// ── Lo que se sugiere al pagar a una persona ─────────────────────────────────

async function prepago(sellerId, req) {
  const cid = companyIdActual();
  const seller = await Seller.findByPk(sellerId);
  if (!seller) throw fail("Persona no encontrada", 404);
  const s = ficha(seller.toJSON());
  const ex = await extras(cid);
  const [ultimos, pend, compras, com, prop] = await Promise.all([
    ultimosRecibos([s.id]),
    anticipos({ sellerId: s.id, soloPendientes: true }),
    s.customer_id ? comprasPendientes(s.customer_id, req) : [],
    ex.comisiones ? comisiones.balanceOf(s.id, cid) : 0,
    ex.propinas ? propinas.saldoPersona(s.id, cid) : 0,
  ]);
  const ult = ultimos.get(s.id) || null;
  return {
    persona: s,
    extras: ex,
    ultimo: ult,
    periodo: periodoSugerido(s.frecuencia, ult?.period_to || null),
    sueldo: s.sueldo,
    comision: r2(Math.max(0, com)),
    propina: r2(Math.max(0, prop)),
    anticipos: pend.map(a => ({ ...a, sugerido: a.tipo === "prestamo" ? r2(Math.min(a.saldo, a.cuota || a.saldo)) : a.saldo })),
    compras,
  };
}

// ── Egresos ──────────────────────────────────────────────────────────────────

async function validarSalida(body, req) {
  if (!body.payment_journal_id) throw fail("Elige de qué caja o banco sale el pago");
  const warehouse_id = parseInt(body.warehouse_id);
  if (!warehouse_id) throw fail("Falta la sucursal del egreso");
  await assertWarehouseAccess(req, warehouse_id);
  const almacen = await Warehouse.findByPk(warehouse_id, { attributes: ["id", "name", "sells"] });
  if (almacen && almacen.sells === false) throw fail(`${almacen.name} es un depósito: los movimientos se registran en un punto de venta`);
  return warehouse_id;
}

async function egreso({ categoria, amount, description, body, warehouse_id, fecha, req, transaction }) {
  const company_id = req.company_id;
  const [cat] = await ExpenseCategory.findOrCreate({
    where: { name: categoria, company_id },
    defaults: { name: categoria, active: true, company_id },
    transaction,
  });
  const metodo = await resolveMethod(body.payment_journal_id, body.payment_method, "out");
  return Expense.create({
    description: description.slice(0, 255),
    amount,
    currency_id: body.currency_id || null,
    rate: parseFloat(body.exchange_rate) || 1,
    category_id: cat.id,
    payment_journal_id: body.payment_journal_id,
    payment_method: metodo,
    reference: String(body.reference ?? "").trim().slice(0, 50) || null,
    notes: String(body.notes ?? "").trim().slice(0, 300) || null,
    employee_id: req.employee.id,
    company_id,
    warehouse_id,
    status: "activo",
    date: toLocalDate(fecha),
  }, { transaction });
}

// ── Adelantos y préstamos ────────────────────────────────────────────────────

/**
 * body: { seller_id, tipo: 'adelanto'|'prestamo', monto (base), cuota?, date, notes,
 *         payment_journal_id, payment_method, currency_id, exchange_rate, warehouse_id, reference }
 */
async function crearAnticipo(body, req) {
  const tipo = body.tipo === "prestamo" ? "prestamo" : body.tipo === "adelanto" ? "adelanto" : null;
  if (!tipo) throw fail("Elige si es un adelanto o un préstamo");
  const monto = r5(num(body.monto));
  if (!(monto > 0)) throw fail("El monto debe ser mayor a 0");
  let cuota = null;
  if (tipo === "prestamo") {
    cuota = body.cuota === undefined || body.cuota === "" || body.cuota === null ? monto : r5(num(body.cuota));
    if (!(cuota > 0)) throw fail("La cuota del préstamo debe ser mayor a 0");
    if (cuota > monto + 0.005) throw fail("La cuota no puede pasar del monto del préstamo");
  }
  const seller = await Seller.findByPk(parseInt(body.seller_id));
  if (!seller) throw fail("Persona no encontrada", 404);
  if (!seller.active) throw fail(`${seller.name} está inactivo`);
  const warehouse_id = await validarSalida(body, req);
  const fecha = sanitizeDate(body.date) || hoy();

  return sequelize.transaction(async (transaction) => {
    await assertJournalsInWarehouse(body.payment_journal_id, warehouse_id, transaction);
    const expense = await egreso({
      categoria: CATEGORIA[tipo], amount: monto, warehouse_id, fecha, body, req, transaction,
      description: `${tipo === "prestamo" ? "Préstamo" : "Adelanto"} — ${seller.name} (${seller.code})`,
    });
    const a = await NominaAnticipo.create({
      seller_id: seller.id, tipo, monto, cuota, fecha, expense_id: expense.id,
      notas: String(body.notes ?? "").trim().slice(0, 300) || null,
      employee_id: req.employee.id,
    }, { transaction });
    return { id: a.id, expense_id: expense.id };
  });
}

// Anula un adelanto o préstamo y su egreso. Si ya se descontó en un recibo vivo, no: habría que
// anular antes ese recibo.
async function anularAnticipo(id, req) {
  return sequelize.transaction(async (transaction) => {
    const a = await NominaAnticipo.findByPk(parseInt(id), { transaction, lock: true });
    if (!a) throw fail("Adelanto no encontrado", 404);
    if (a.estado === "anulado") throw fail("Ya estaba anulado");
    const [usado] = await q(`
      SELECT r.id FROM nomina_recibo_lineas l JOIN nomina_recibos r ON r.id = l.recibo_id
       WHERE l.anticipo_id = :id AND r.estado = 'activo' ORDER BY r.id LIMIT 1`, { id: a.id }, transaction);
    const que = a.tipo === "prestamo" ? "préstamo" : "adelanto";
    if (usado) throw fail(`Este ${que} ya se descontó en el recibo de nómina #${usado.id}. Anula primero ese recibo.`);
    const expense = a.expense_id ? await Expense.findByPk(a.expense_id, { transaction }) : null;
    if (expense) await assertWarehouseAccess(req, expense.warehouse_id, { optional: true });
    if (expense && expense.status !== "anulado") await expense.update({ status: "anulado" }, { transaction });
    await a.update({ estado: "anulado", anulado_por: req.employee?.id || null, anulado_at: new Date() }, { transaction });
    return { anulado: a.id };
  });
}

// ── Recibo ───────────────────────────────────────────────────────────────────

const lineasLibres = (lista, nombre) => (Array.isArray(lista) ? lista : [])
  .map(x => ({ descripcion: String(x?.descripcion ?? "").trim().slice(0, 200), monto: r5(num(x?.monto)) }))
  .filter(x => x.monto > 0 || x.descripcion)
  .map(x => {
    if (!(x.monto > 0)) throw fail(`Falta el monto de "${x.descripcion}"`);
    if (!x.descripcion) throw fail(`Ponle una descripción a cada ${nombre}`);
    return x;
  });

// Por documento, sin repetir: { id, monto }.
const porId = (lista, campo, nombre) => {
  const out = new Map();
  for (const x of Array.isArray(lista) ? lista : []) {
    const id = parseInt(x?.[campo]);
    const monto = r5(num(x?.monto));
    if (!id || !(monto > 0)) continue;
    if (out.has(id)) throw fail(`Un${nombre === "factura" ? "a" : ""} ${nombre} está repetid${nombre === "factura" ? "a" : "o"}`);
    out.set(id, monto);
  }
  return out;
};

async function estadoDeVenta(venta, transaction) {
  const devuelto = parseFloat(await Return.sum("total", { where: { sale_id: venta.id, status: { [Op.ne]: "anulado" } }, transaction }) || 0);
  const cobrado = (await getSaleBalance(venta.id, transaction)) - parseFloat(venta.forgiven_amount || 0);
  return {
    devuelto,
    saldo: parseFloat(venta.total) - (await getSaleBalance(venta.id, transaction)) - devuelto,
    estado: resolveSaleStatus({
      saleTotal: venta.total, paid: cobrado, returned: devuelto,
      forgiven: venta.forgiven_amount, forgivenFx: venta.fx_forgiven, hasInvoice: !!venta.invoice_number,
      tolerance: await saleSettleTolerance(venta, transaction),
    }),
  };
}

/**
 * Paga el período a una persona.
 * body: { seller_id, period_from, period_to, date, notes,
 *         sueldo, bonos: [{descripcion, monto}], comision, propina,
 *         anticipos: [{anticipo_id, monto}], compras: [{sale_id, monto}], descuentos: [{descripcion, monto}],
 *         payment_journal_id, payment_method, currency_id, exchange_rate, warehouse_id, reference }
 * Montos en moneda base. Si el neto es 0 no sale egreso (no hace falta la caja).
 */
async function crearRecibo(body, req) {
  const cid = req.company_id;
  const seller = await Seller.findByPk(parseInt(body.seller_id));
  if (!seller) throw fail("Persona no encontrada", 404);

  const paidAt = sanitizeDate(body.date) || hoy();
  const desde = sanitizeDate(body.period_from) || null;
  const hasta = sanitizeDate(body.period_to) || null;
  if (desde && hasta && desde > hasta) throw fail("El período termina antes de empezar");

  const sueldo = r5(num(body.sueldo) || 0);
  if (sueldo < 0) throw fail("El sueldo no puede ser negativo");
  const comision = r5(num(body.comision) || 0);
  const propina = r5(num(body.propina) || 0);
  if (comision < 0 || propina < 0) throw fail("Los montos no pueden ser negativos");
  const bonos = lineasLibres(body.bonos, "bono");
  const descuentos = lineasLibres(body.descuentos, "descuento");
  const ants = porId(body.anticipos, "anticipo_id", "adelanto");
  const ventas = porId(body.compras, "sale_id", "factura");
  if (bonos.length > 30 || descuentos.length > 30) throw fail("Demasiadas líneas en el recibo");

  const ingresos = r5(sueldo + comision + propina + bonos.reduce((t, b) => t + b.monto, 0));
  const restan = r5([...ants.values(), ...ventas.values()].reduce((t, m) => t + m, 0) + descuentos.reduce((t, d) => t + d.monto, 0));
  if (!(ingresos > 0)) throw fail("El recibo no tiene nada que pagar: pon el sueldo, un bono, comisiones o propinas");
  const neto = r5(ingresos - restan);
  if (neto < -0.005) throw fail(`Los descuentos (Ref. ${restan.toFixed(2)}) pasan de lo que gana (Ref. ${ingresos.toFixed(2)}). Baja la cuota o lo que se cruza.`);
  const hayEgreso = neto > 0.005;
  const warehouse_id = hayEgreso ? await validarSalida(body, req) : (parseInt(body.warehouse_id) || seller.warehouse_id || null);
  if (ventas.size && !seller.customer_id) throw fail("Esta persona no tiene ficha de cliente: enlázala en su ficha para cruzar compras");

  const ex = await extras(cid);
  if (comision > 0 && !ex.comisiones) throw fail("Las comisiones no están activas en esta empresa");
  if (propina > 0 && !ex.propinas) throw fail("Las propinas no están activas en esta empresa");

  return sequelize.transaction(async (transaction) => {
    if (hayEgreso) await assertJournalsInWarehouse(body.payment_journal_id, warehouse_id, transaction);
    // Un pago a la vez por persona: dos recibos juntos descontarían dos veces lo mismo.
    await sequelize.query("SELECT id FROM sellers WHERE id = :id FOR UPDATE", { replacements: { id: seller.id }, transaction });

    if (comision > 0) {
      const saldo = await comisiones.balanceOf(seller.id, cid, transaction);
      if (comision > saldo + 0.01) throw fail(`Las comisiones pasan de lo que se le debe (Ref. ${saldo.toFixed(2)})`);
    }
    if (propina > 0) {
      const saldo = await propinas.saldoPersona(seller.id, cid, transaction);
      if (propina > saldo + 0.01) throw fail(`Las propinas pasan de lo que se le debe (Ref. ${saldo.toFixed(2)})`);
    }

    const lineas = [];
    if (sueldo > 0) lineas.push({ tipo: "sueldo", descripcion: desde && hasta ? `Sueldo del ${fechaCorta(desde)} al ${fechaCorta(hasta)}` : "Sueldo", monto: sueldo });
    for (const b of bonos) lineas.push({ tipo: "bono", ...b });
    if (comision > 0) lineas.push({ tipo: "comision", descripcion: "Comisiones por ventas cobradas", monto: comision });
    if (propina > 0) lineas.push({ tipo: "propina", descripcion: "Propinas", monto: propina });

    if (ants.size) {
      const vivos = await anticipos({ sellerId: seller.id, soloPendientes: false, transaction });
      await sequelize.query("SELECT id FROM nomina_anticipos WHERE id IN (:ids) FOR UPDATE", { replacements: { ids: [...ants.keys()] }, transaction });
      for (const [id, monto] of ants) {
        const a = vivos.find(x => x.id === id);
        if (!a || a.estado !== "activo") throw fail("Uno de los adelantos o préstamos ya no está pendiente. Vuelve a abrir el pago.");
        if (monto > a.saldo + 0.01) throw fail(`Del ${a.tipo === "prestamo" ? "préstamo" : "adelanto"} del ${fechaCorta(a.fecha)} solo faltan Ref. ${a.saldo.toFixed(2)}`);
        lineas.push({
          tipo: a.tipo, anticipo_id: a.id, monto: Math.min(monto, a.saldo),
          descripcion: `${a.tipo === "prestamo" ? "Cuota del préstamo" : "Adelanto"} del ${fechaCorta(a.fecha)}`,
        });
      }
    }

    const ventasAbiertas = [];
    for (const [id, monto] of ventas) {
      const venta = await Sale.findByPk(id, { transaction, lock: true });
      if (!venta || venta.customer_id !== seller.customer_id || !["pendiente", "parcial"].includes(venta.status)) {
        throw fail("Una de las compras ya no está pendiente. Vuelve a abrir el pago.");
      }
      await assertWarehouseAccess(req, venta.warehouse_id, { optional: true });
      const { saldo } = await estadoDeVenta(venta, transaction);
      if (monto > saldo + 0.01) throw fail(`De la factura ${venta.invoice_number || `#${venta.id}`} solo quedan Ref. ${r2(saldo).toFixed(2)}`);
      const aplicar = r5(Math.min(monto, saldo));
      lineas.push({ tipo: "compra", sale_id: venta.id, monto: aplicar, descripcion: `Compra ${venta.invoice_number || `#${venta.id}`}` });
      ventasAbiertas.push({ venta, aplicar });
    }
    for (const d of descuentos) lineas.push({ tipo: "descuento", ...d });

    const expense = hayEgreso ? await egreso({
      categoria: CATEGORIA.recibo, amount: neto, warehouse_id, fecha: paidAt, body, req, transaction,
      description: `Nómina — ${seller.name} (${seller.code})${desde && hasta ? ` · ${fechaCorta(desde)} al ${fechaCorta(hasta)}` : ""}`,
    }) : null;

    const recibo = await NominaRecibo.create({
      seller_id: seller.id, period_from: desde, period_to: hasta, paid_at: paidAt,
      ingresos, descuentos: restan, neto: Math.max(0, neto), expense_id: expense?.id || null,
      warehouse_id, notas: String(body.notes ?? "").trim().slice(0, 300) || null,
      employee_id: req.employee.id,
    }, { transaction });
    for (const l of lineas) await NominaReciboLinea.create({ recibo_id: recibo.id, ...l }, { transaction });

    const comun = { seller_id: seller.id, expense_id: expense?.id || null, nomina_recibo_id: recibo.id, paid_at: paidAt, employee_id: req.employee.id, notes: `Recibo de nómina #${recibo.id}` };
    if (comision > 0) await CommissionPayout.create({ ...comun, amount: comision }, { transaction });
    if (propina > 0) await TipPayout.create({ ...comun, amount: propina, from_pool: false }, { transaction });

    const lote = `nomina:${recibo.id}`;
    for (const { venta, aplicar } of ventasAbiertas) {
      await Payment.create({
        company_id: cid, sale_id: venta.id, customer_id: seller.customer_id, amount: aplicar,
        payment_journal_id: null, payment_method: "nomina", employee_id: req.employee.id,
        reference_date: paidAt, reference_number: `Nómina #${recibo.id}`, batch_id: lote,
        currency_id: venta.currency_id || null, exchange_rate: venta.exchange_rate || 1,
        notes: `Descontado del pago de nómina de ${seller.name}`,
      }, { transaction });
      const { estado } = await estadoDeVenta(venta, transaction);
      await venta.update({ status: estado }, { transaction });
    }
    return { id: recibo.id, neto: r2(neto), expense_id: expense?.id || null };
  });
}

const fechaCorta = (s) => { const t = String(s).slice(0, 10); return `${t.slice(8, 10)}/${t.slice(5, 7)}`; };

// Anula un recibo entero (también lo pide Contabilidad al anular su egreso, ver alAnularEgreso).
async function anularRecibo(id, req) {
  return sequelize.transaction(async (transaction) => {
    const recibo = await NominaRecibo.findByPk(parseInt(id), { transaction, lock: true });
    if (!recibo) throw fail("Recibo no encontrado", 404);
    if (recibo.estado === "anulado") throw fail("Este recibo ya estaba anulado");
    const lote = `nomina:${recibo.id}`;

    const pagos = await Payment.findAll({ where: { batch_id: lote }, transaction, lock: true });
    const ventas = await Sale.findAll({ where: { id: [...new Set(pagos.map(p => p.sale_id))] }, transaction, lock: true });
    for (const v of ventas) await assertWarehouseAccess(req, v.warehouse_id, { optional: true });
    await Payment.destroy({ where: { batch_id: lote }, transaction });
    for (const venta of ventas) {
      if (venta.status === "anulado" || venta.status === "devuelto") continue;
      const { estado } = await estadoDeVenta(venta, transaction);
      await venta.update({ status: estado }, { transaction });
    }

    const expense = recibo.expense_id ? await Expense.findByPk(recibo.expense_id, { transaction }) : null;
    if (expense) await assertWarehouseAccess(req, expense.warehouse_id, { optional: true });
    if (expense && expense.status !== "anulado") await expense.update({ status: "anulado" }, { transaction });
    await recibo.update({ estado: "anulado", anulado_por: req.employee?.id || null, anulado_at: new Date() }, { transaction });
    return { anulado: recibo.id };
  });
}

// Contabilidad anula un egreso: si es de Nómina, se deshace lo suyo entero. Devuelve el mensaje
// para la pantalla, o null si el egreso no es de Nómina.
async function alAnularEgreso(expense, req) {
  const recibo = await NominaRecibo.findOne({ where: { expense_id: expense.id }, attributes: ["id", "estado"] });
  if (recibo) {
    if (recibo.estado === "anulado") { await expense.update({ status: "anulado" }); return "Egreso anulado"; }
    await anularRecibo(recibo.id, req);
    return `Recibo de nómina #${recibo.id} anulado completo: las compras que cruzó vuelven a deberse y los adelantos vuelven a quedar por descontar`;
  }
  const ant = await NominaAnticipo.findOne({ where: { expense_id: expense.id }, attributes: ["id", "estado", "tipo"] });
  if (ant) {
    if (ant.estado === "anulado") { await expense.update({ status: "anulado" }); return "Egreso anulado"; }
    await anularAnticipo(ant.id, req);
    return `${ant.tipo === "prestamo" ? "Préstamo" : "Adelanto"} de nómina anulado`;
  }
  return null;
}

// ── Listas y detalle ─────────────────────────────────────────────────────────

async function listarRecibos({ seller_id, desde, hasta, estado } = {}) {
  const cid = companyIdActual();
  const rep = { cid };
  const f = [];
  if (parseInt(seller_id)) { f.push("r.seller_id = :sid"); rep.sid = parseInt(seller_id); }
  if (sanitizeDate(desde)) { f.push("r.paid_at >= :desde"); rep.desde = sanitizeDate(desde); }
  if (sanitizeDate(hasta)) { f.push("r.paid_at <= :hasta"); rep.hasta = sanitizeDate(hasta); }
  if (["activo", "anulado"].includes(estado)) { f.push("r.estado = :estado"); rep.estado = estado; }
  const filas = await q(`
    SELECT r.id, r.seller_id, r.period_from, r.period_to, r.paid_at, r.ingresos::float AS ingresos,
           r.descuentos::float AS descuentos, r.neto::float AS neto, r.estado, r.created_at,
           s.name AS persona, s.code, j.name AS journal_name, cu.symbol AS currency_symbol,
           COALESCE(e.rate, 1)::float AS rate, cu.is_base AS currency_is_base
      FROM nomina_recibos r
      JOIN sellers s ON s.id = r.seller_id
      LEFT JOIN expenses e ON e.id = r.expense_id
      LEFT JOIN payment_journals j ON j.id = e.payment_journal_id
      LEFT JOIN currencies cu ON cu.id = e.currency_id
     WHERE r.company_id = :cid ${f.length ? `AND ${f.join(" AND ")}` : ""}
     ORDER BY r.paid_at DESC, r.id DESC
     LIMIT 300`, rep);
  return filas.map(r => ({ ...r, ingresos: r2(r.ingresos), descuentos: r2(r.descuentos), neto: r2(r.neto) }));
}

async function detalleRecibo(id) {
  const cid = companyIdActual();
  const [r] = await q(`
    SELECT r.*, r.ingresos::float AS ingresos, r.descuentos::float AS descuentos, r.neto::float AS neto,
           s.name AS persona, s.code, s.doc_id, s.cargo, s.frecuencia,
           e.amount::float AS expense_amount, COALESCE(e.rate, 1)::float AS rate, e.reference, e.status AS expense_status,
           j.name AS journal_name, cu.symbol AS currency_symbol, cu.is_base AS currency_is_base,
           w.name AS warehouse_name, em.full_name AS employee_name, an.full_name AS anulado_por_name
      FROM nomina_recibos r
      JOIN sellers s ON s.id = r.seller_id
      LEFT JOIN expenses e ON e.id = r.expense_id
      LEFT JOIN payment_journals j ON j.id = e.payment_journal_id
      LEFT JOIN currencies cu ON cu.id = e.currency_id
      LEFT JOIN warehouses w ON w.id = r.warehouse_id
      LEFT JOIN employees em ON em.id = r.employee_id
      LEFT JOIN employees an ON an.id = r.anulado_por
     WHERE r.id = :id AND r.company_id = :cid`, { id: parseInt(id) || 0, cid });
  if (!r) throw fail("Recibo no encontrado", 404);
  const lineas = await q(`
    SELECT l.id, l.tipo, l.descripcion, l.monto::float AS monto, l.anticipo_id, l.sale_id, s.invoice_number
      FROM nomina_recibo_lineas l
      LEFT JOIN sales s ON s.id = l.sale_id
     WHERE l.recibo_id = :id
     ORDER BY CASE l.tipo WHEN 'sueldo' THEN 0 WHEN 'bono' THEN 1 WHEN 'comision' THEN 2 WHEN 'propina' THEN 3
                          WHEN 'adelanto' THEN 4 WHEN 'prestamo' THEN 5 WHEN 'compra' THEN 6 ELSE 7 END, l.id`, { id: r.id });
  return {
    ...r, ingresos: r2(r.ingresos), descuentos: r2(r.descuentos), neto: r2(r.neto),
    lineas: lineas.map(l => ({ ...l, monto: r2(l.monto), suma: SUMAN.includes(l.tipo) })),
  };
}

// ── Pagos de compras saldadas con nómina: no se borran sueltos ───────────────

const esDeNomina = (batchId) => String(batchId || "").startsWith("nomina:");
const ERROR_PAGO_DE_NOMINA = "Este pago se descontó de un recibo de nómina. Para deshacerlo, anula el recibo en Nómina.";

module.exports = {
  nominaActiva, periodoSugerido, normalizarHorario,
  listarPersonal, guardarPersona, fichaCliente,
  resumen, prepago, anticipos, crearAnticipo, anularAnticipo,
  crearRecibo, anularRecibo, alAnularEgreso, listarRecibos, detalleRecibo,
  esDeNomina, ERROR_PAGO_DE_NOMINA,
};
