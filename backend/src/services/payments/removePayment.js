const { Payment, Sale, Return, Sequelize, sequelize, getSaleBalance, anularVueltos, revertirSobrantes } = require("./shared");
const { resolveSaleStatus, saleSettleTolerance } = require("../../utils/saleBalance");
const { deshacerTasaDeCobro } = require("../sales/fxRate");
const { anularAvance } = require("../cashAdvances");
const { CashAdvance } = require("../../models");
const { assertWarehouseAccess } = require("../../middleware/auth");

module.exports = async function removePayment(id, req) {
  const t = await sequelize.transaction();
  try {
    const payment = await Payment.findByPk(id, { transaction: t, lock: true });
    if (!payment) throw new Error("Pago no encontrado");
    const { esDeCruce, ERROR_PAGO_DE_CRUCE } = require("../cruces");
    if (esDeCruce(payment.batch_id)) throw Object.assign(new Error(ERROR_PAGO_DE_CRUCE), { status: 400, isOperational: true });
    const { esDeNomina, ERROR_PAGO_DE_NOMINA } = require("../nomina");
    if (esDeNomina(payment.batch_id)) throw Object.assign(new Error(ERROR_PAGO_DE_NOMINA), { status: 400, isOperational: true });
    // Lo financiado por Cashea que Cashea ya pagó: quitarlo dejaría su liquidación descuadrada.
    if (payment.cashea_settlement_id) {
      throw Object.assign(new Error(`Cashea ya pagó este cobro (liquidación #${payment.cashea_settlement_id}). Anula primero la liquidación.`), { status: 400, isOperational: true });
    }

    const sale = await Sale.findByPk(payment.sale_id, { transaction: t, lock: true });
    if (!sale) throw new Error("Factura no encontrada");
    // El permiso de eliminar no alcanza para borrar cobros de otra sede: el gerente de una
    // sucursal solo toca las facturas de la suya (el admin pasa directo).
    await assertWarehouseAccess(req, sale.warehouse_id, { optional: true });

    await payment.destroy({ transaction: t });
    // El vuelto que salió de la caja con este cobro se anula con él: sin la entrada, esa salida
    // dejaba el arqueo con un faltante inventado.
    await anularVueltos([payment], sale, t);
    // Y el sobrante que dejó a favor del cliente (si ya lo gastó, se avisa y no se quita). El
    // sobrante siempre cuelga del ÚLTIMO cobro de la factura —en un combinado, del último tramo—:
    // si después de este queda otro, el sobrante es de ese y no se toca.
    const posteriores = await Payment.count({ where: { sale_id: sale.id, id: { [Sequelize.Op.gt]: payment.id } }, transaction: t });
    if (!posteriores) {
      await revertirSobrantes([payment], {
        saleIds: [sale.id], customerId: sale.customer_id, warehouseId: sale.warehouse_id, companyId: sale.company_id,
      }, t);
    }
    // El avance de efectivo que pasó por el punto con este cobro: fue el mismo pase, así que se
    // anula con él (egreso de la caja, avance y comisión). Si no, quedaría a medias.
    const avances = await CashAdvance.findAll({ where: { payment_id: payment.id, status: "activo" }, transaction: t });
    for (const a of avances) await anularAvance(a.id, t);
    // Si era el cobro que trajo la tasa de divisas y no queda otro, la rebaja se deshace.
    await deshacerTasaDeCobro(sale, t);

    // Lo cobrado con la misma cuenta que el cobro (getSaleBalance): descuenta el vuelto y suma
    // el crédito aplicado. Sumar los montos a secas daba por pagada una factura que había
    // recibido 5 con 1 de vuelto sobre un total de 4,12. Lo exonerado va aparte.
    const remainingPaid = (await getSaleBalance(sale.id, t)) - parseFloat(sale.forgiven_amount || 0);
    // Una NC anulada no descuenta nada: la factura vuelve a deberse completa.
    const totalReturned = parseFloat(await Return.sum("total", {
      where: { sale_id: sale.id, status: { [Sequelize.Op.ne]: "anulado" } },
      transaction: t,
    }) || 0);
    const saleTotal = parseFloat(sale.total);
    let newStatus = sale.status;

    // 'anulado' y 'devuelto' son estados terminales fijados por otro flujo (anular / devolución
    // total); quitar un pago no debe revivir la factura a "pendiente" si ya no hay nada que cobrar.
    if (sale.status !== "anulado" && sale.status !== "devuelto") {
      // Criterio compartido con cobrar y con anular una NC (ver utils/saleBalance): tolera el
      // desfase de redondeo entre el total en dólares y los subtotales precisos con que se
      // cobra en bolívares. Con el céntimo de margen anterior, quitarle un pago a una factura
      // saldada la dejaba 'parcial' debiendo una centésima inexistente.
      // El saldo exonerado sigue en pie: quitar un cobro no le devuelve al cliente la deuda
      // que ya se le perdonó. Si al subir el saldo el perdón deja de cubrirlo, la factura
      // vuelve sola a 'parcial' con la diferencia que nadie perdonó.
      newStatus = resolveSaleStatus({
        saleTotal, paid: remainingPaid, returned: totalReturned,
        forgiven: sale.forgiven_amount, forgivenFx: sale.fx_forgiven, hasInvoice: !!sale.invoice_number,
        tolerance: await saleSettleTolerance(sale, t),
      });
      await sale.update({ status: newStatus }, { transaction: t });
    }
    await t.commit();

    return { sale_status: newStatus };
  } catch (err) {
    await t.rollback();
    throw err;
  }
};
