const { Payment, Sale, SaleItem, Customer, Employee, Currency, PaymentJournal, Warehouse, Return, Sequelize, sequelize } = require("../../models");
const { Op } = Sequelize;

async function getSaleBalance(saleId, transaction) {
  const paid = parseFloat(await Payment.sum("amount", {
    where: { sale_id: saleId, amount: { [Op.gt]: 0 } },
    transaction,
  }) || 0);
  // Cuando el cambio viene de otro diario, el monto recibido (amount) incluye el exceso
  // físico del cliente. Restamos change_given para obtener el crédito real a la factura.
  const changeGiven = parseFloat(await Payment.sum("change_given", {
    where: { sale_id: saleId, change_journal_id: { [Op.not]: null } },
    transaction,
  }) || 0);
  // Crédito de cliente y saldo exonerado: se aplican directo sobre la venta y no generan un
  // Payment. Los dos saldan factura sin que entre dinero a caja, así que suman acá —donde se
  // calcula cuánto le queda por cobrar— pero nunca en los reportes que leen `payments`.
  const saleRecord = await Sale.findByPk(saleId, {
    attributes: ['credit_applied', 'forgiven_amount'],
    transaction,
  });
  const creditApplied = parseFloat(saleRecord?.credit_applied || 0);
  const forgiven = parseFloat(saleRecord?.forgiven_amount || 0);
  return paid - changeGiven + creditApplied + forgiven;
}

// Clave interna con la que el egreso de un vuelto encuentra el cobro que lo originó. Va en
// `expenses.reference`, como las de los pagos a proveedor, y no se muestra (utils/expenseReference).
const refVuelto = (paymentId) => `cobro_vuelto:${paymentId}`;

/**
 * Anula los egresos "Cambio / Vuelto" de unos cobros que se están quitando.
 *
 * El vuelto se registra como egreso de la caja de la que salió. Quitar el cobro sin anularlo
 * dejaba la gaveta con una salida que ya no tenía la entrada que la explicaba: el arqueo
 * reclamaba de faltante exactamente el vuelto (pruebas de dinero, 02-12-2026).
 *
 * Los vueltos registrados desde esa fecha llevan la clave del cobro. Los anteriores no: se
 * reconocen por ser de la categoría de vuelto, de la misma sucursal y cajero, sin referencia, y
 * grabados en la misma transacción que el cobro (unos segundos de diferencia como mucho).
 */
async function anularVueltos(pagos, sale, transaction) {
  const conVuelto = pagos.filter((p) => parseFloat(p.change_given) > 0);
  if (!conVuelto.length) return 0;
  const { Expense, ExpenseCategory } = require("../../models");
  let anulados = 0;
  for (const p of conVuelto) {
    const [n] = await Expense.update(
      { status: "anulado" },
      { where: { reference: refVuelto(p.id), status: "activo" }, transaction },
    );
    anulados += n;
    if (n) continue;
    const cat = await ExpenseCategory.findOne({ where: { name: "Cambio / Vuelto" }, attributes: ["id"], transaction });
    if (!cat) continue;
    const t0 = new Date(p.created_at).getTime();
    // La descripción dice de qué cobro salió (createPayment / createBulkPayment).
    const descripcion = p.batch_id
      ? "Cambio entregado% — cobro conjunto de %"
      : `Cambio entregado% — Factura ${sale.invoice_number || `#${sale.id}`}`;
    const [m] = await Expense.update({ status: "anulado" }, {
      where: {
        category_id: cat.id, status: "activo", reference: null,
        warehouse_id: sale.warehouse_id,
        employee_id: p.employee_id ?? null,
        description: { [Op.like]: descripcion },
        created_at: { [Op.between]: [new Date(t0 - 10000), new Date(t0 + 10000)] },
      },
      transaction,
    });
    anulados += m;
  }
  return anulados;
}

/**
 * Revierte el sobrante que unos cobros dejaron a favor del cliente ("Abonar al cliente"), al
 * quitar esos cobros.
 *
 * Sin esto el cliente conservaba el saldo a favor de un dinero que, al borrarse el cobro, ya no
 * había entrado (pruebas de dinero, 02-12-2026). Misma regla que anular una nota de crédito
 * (returns/annulReturn): si ese saldo ya se gastó, no se quita el cobro —se avisa—, porque
 * dejarlo en negativo no es revertir, es inventar una deuda.
 *
 * El movimiento no guarda el id del cobro: se reconoce por ser 'sobrante_cobro' de alguna de
 * estas facturas, del mismo cajero, grabado en la misma transacción que el cobro.
 */
async function revertirSobrantes(pagos, { saleIds, customerId, warehouseId, companyId }, transaction) {
  if (!customerId || !pagos.length) return 0;
  const { CustomerCreditMovement } = require("../../models");
  const { addCreditMovement, creditAvailable } = require("../customers/creditLedger");
  const tiempos = pagos.map((p) => new Date(p.created_at).getTime());
  const movs = await CustomerCreditMovement.findAll({
    where: {
      customer_id: customerId,
      reason: "sobrante_cobro",
      sale_id: saleIds,
      amount: { [Op.gt]: 0 },
      employee_id: pagos[0].employee_id ?? null,
      created_at: { [Op.between]: [new Date(Math.min(...tiempos) - 10000), new Date(Math.max(...tiempos) + 10000)] },
    },
    transaction,
  });
  const acreditado = parseFloat(movs.reduce((a, m) => a + parseFloat(m.amount), 0).toFixed(6));
  if (!(acreditado > 0)) return 0;
  const disponible = await creditAvailable(customerId, warehouseId, transaction);
  if (disponible + 0.01 < acreditado) {
    throw Object.assign(new Error(
      `No se puede quitar este cobro: dejó ${acreditado.toFixed(2)} a favor del cliente y solo quedan ` +
      `${disponible.toFixed(2)} disponibles. El resto ya se aplicó a otra factura o se reembolsó; ` +
      `reversa ese movimiento primero.`
    ), { status: 400, isOperational: true });
  }
  await addCreditMovement({
    customer_id: customerId,
    warehouse_id: warehouseId,
    amount: -acreditado,
    reason: "anulacion_sobrante",
    sale_id: saleIds[0],
    employee_id: pagos[0].employee_id ?? null,
    company_id: companyId ?? null,
  }, transaction);
  return acreditado;
}

module.exports = {
  refVuelto,
  anularVueltos,
  revertirSobrantes,
  Payment,
  Sale,
  SaleItem,
  Customer,
  Employee,
  Currency,
  PaymentJournal,
  Warehouse,
  Return,
  Sequelize,
  sequelize,
  Op,
  getSaleBalance,
};
