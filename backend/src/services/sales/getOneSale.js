const { Sale, SALE_INCLUDE } = require("./shared");
const { assertWarehouseAccess } = require("../../middleware/auth");
const { effectiveDueDate, resolveCustomerCreditDays } = require("../../utils/dueDate");
const { settleTolerance } = require("../../utils/saleBalance");
const { tienePagoEnDivisas } = require("./fxRate");

module.exports = async function getOneSale(id, req) {
  const s = await Sale.findByPk(id, { include: SALE_INCLUDE });
  if (!s) throw Object.assign(new Error("Venta no encontrada"), { status: 404 });

  // El listado ya filtra por sucursal, pero pedir la factura por su id se saltaba el
  // recorte: bastaba con adivinar el número para leer una venta de otra sucursal.
  await assertWarehouseAccess(req, s.warehouse_id, { optional: true });

  const item = s.toJSON();
  item.customer_name = item.Customer?.name ?? null;
  item.customer_rif  = item.Customer?.rif ?? null;
  // Venta al mayor: el cambio de mercancía muestra lo nuevo al precio que le toca al cliente.
  item.customer_price_level = item.Customer?.price_level ?? null;
  item.employee_name = item.Employee?.full_name ?? null;
  item.currency_symbol = item.Currency?.symbol ?? null;
  item.currency_code = item.Currency?.code ?? null;
  item.warehouse_name = item.Warehouse?.name ?? null;
  item.serie_name = item.Serie?.name ?? null;
  item.seller_name = item.Seller?.name ?? null;
  item.items = item.SaleItems?.map(si => {
    const returned_qty = si.ReturnItems?.reduce((acc, ri) => acc + parseFloat(ri.qty), 0) || 0;
    return {
      ...si,
      // Las líneas sin producto (la factura de una orden de Fábrica) traen su propio nombre.
      name: si.Product?.name || si.name || "Producto",
      returned_qty
    };
  }) ?? [];

  // Con tasa de divisas: si ya entró algún cobro en divisas (ver sales/fxRate.js).
  item.fx_pago_divisas = parseFloat(s.fx_rate) > 0 ? await tienePagoEnDivisas(s) : false;

  // Suma precisa de líneas (precio completo sin truncar a 2 dec).
  // El frontend la usa para convertir a Bs; sale.total queda en 2 dec (monto oficial en $).
  item.total_precise = parseFloat(
    item.items.reduce((s, si) => s + parseFloat(si.subtotal || 0), 0).toFixed(5)
  );

  const { Payment, PaymentJournal, Currency: CurrencyModel, Return } = require("../../models");
  const { Op } = require("sequelize");

  // Pagos con el diario de cobro (asociación existente)
  const payRows = await Payment.findAll({
    where: { sale_id: id, amount: { [Op.gt]: 0 } },
    include: [
      {
        model: PaymentJournal, foreignKey: 'payment_journal_id', attributes: ['name', 'color', 'type'], required: false,
        include: [{ model: CurrencyModel, attributes: ['symbol', 'exchange_rate'], required: false }],
      },
    ],
    order: [['created_at', 'ASC']],
  });

  // Método de cada cobro ("Pago Móvil", "Punto de Venta"). El diario es la cuenta y acepta
  // varios métodos, así que su nombre dice a dónde entró el dinero, no cómo pagó el cliente,
  // que es lo que el comprobante tiene que decir. Cobros viejos sin método caen al tipo del
  // diario, igual que el reporte de ventas.
  const methodCode = (p) => p.payment_method || p.PaymentJournal?.type || null;
  const codes = [...new Set(payRows.map(methodCode).filter(Boolean))];
  const methodNames = {};
  if (codes.length > 0) {
    const { PaymentMethod } = require("../../models");
    const pmRows = await PaymentMethod.findAll({
      where: { code: codes, company_id: s.company_id },
      attributes: ['code', 'name'],
    });
    pmRows.forEach(m => { methodNames[m.code] = m.name; });
  }

  // Info de los diarios de cambio (consulta separada, no hay asociación definida)
  const changeIds = [...new Set(payRows.map(p => p.change_journal_id).filter(Boolean))];
  const changeJournalMap = {};
  if (changeIds.length > 0) {
    const cjRows = await PaymentJournal.findAll({
      where: { id: changeIds },
      attributes: ['id', 'name', 'color'],
      include: [{ model: CurrencyModel, attributes: ['symbol', 'exchange_rate'], required: false }],
    });
    cjRows.forEach(cj => {
      changeJournalMap[cj.id] = {
        name:  cj.name,
        color: cj.color,
        sym:   cj.Currency?.symbol || null,
        rate:  parseFloat(cj.Currency?.exchange_rate || 1),
      };
    });
  }

  item.Payments = payRows.map(p => {
    const pj = p.toJSON();
    const cj = pj.change_journal_id ? changeJournalMap[pj.change_journal_id] : null;
    return {
      id:               pj.id,
      amount:           parseFloat(pj.amount || 0),
      exchange_rate:    parseFloat(pj.exchange_rate || 1),
      journal_sym:      pj.PaymentJournal?.Currency?.symbol || null,
      change_given:     pj.change_given ? parseFloat(pj.change_given) : null,
      created_at:       pj.created_at,
      reference_number: pj.reference_number || null,
      notes:            pj.notes || null,
      journal_name:     pj.PaymentJournal?.name  || null,
      journal_color:    pj.PaymentJournal?.color || null,
      payment_method:   pj.payment_method || null,
      method_name:      methodNames[methodCode(pj)] || null,
      change_journal_name:  cj?.name  || null,
      change_journal_color: cj?.color || null,
      change_journal_rate:  cj?.rate  || 1,
      change_journal_sym:   cj?.sym   || null,
    };
  });

  // Totales financieros
  const creditApplied = parseFloat(item.credit_applied || 0);
  item.credit_applied = creditApplied;
  // Neto del vuelto, con la misma regla de getSaleBalance
  const changeGiven = parseFloat(await Payment.sum('change_given', {
    where: { sale_id: id, change_journal_id: { [Op.not]: null } },
  }) || 0);
  item.amount_paid = parseFloat(await Payment.sum('amount', { where: { sale_id: id } }) || 0)
    - changeGiven + creditApplied;
  // Solo las NC vivas: una anulada nunca pasó, y contarla bajaba el saldo de la factura.
  item.total_returned = parseFloat(await Return.sum('total', { where: { sale_id: id, status: { [Op.ne]: 'anulado' } } }) || 0);
  // El saldo perdonado cierra la factura pero no es un cobro: se resta aparte de amount_paid
  // para que la ficha pueda mostrarlo con su motivo en vez de disfrazarlo de pago.
  const forgiven = parseFloat(item.forgiven_amount || 0);
  item.forgiven_amount = forgiven;
  item.balance = parseFloat(
    (parseFloat(item.total) - item.total_returned - item.amount_paid - forgiven).toFixed(6)
  );
  // Una factura cerrada no tiene saldo: el estado manda sobre la resta. Una abierta muestra lo
  // que debe salvo el desfase de redondeo de sus propias líneas (utils/saleBalance): con los
  // diez céntimos fijos de antes, una factura 'parcial' debiendo Bs.80 se veía sin saldo.
  const tolerance = settleTolerance({
    saleTotal: item.total, linesPrecise: item.total_precise, isPriorDebt: item.is_prior_debt,
    discount: item.discount_amount, serviceCharge: item.service_charge,
  });
  if (item.status === 'pagado' || item.status === 'exonerado' || item.balance <= tolerance) item.balance = 0;

  // Quién autorizó el perdón: en la ficha de la factura importa tanto como el monto.
  if (item.forgiven_by) {
    const { Employee } = require("../../models");
    const quien = await Employee.findByPk(item.forgiven_by, { attributes: ['full_name'] });
    item.forgiven_by_name = quien?.full_name || null;
  } else {
    item.forgiven_by_name = null;
  }

  // Vencimiento con la misma regla que Cuentas por Cobrar: el pactado para esta factura o, si
  // no hay, el de los días de crédito del cliente (su excepción o el plazo general).
  const { Customer } = require("../../models");
  const cliente = item.customer_id
    ? await Customer.findByPk(item.customer_id, { attributes: ['credit_days'] })
    : null;
  const credito = await resolveCustomerCreditDays(cliente, item.company_id);
  item.customer_credit_days       = credito.days;
  item.customer_credit_is_default = credito.isDefault;
  item.effective_due_date         = effectiveDueDate(item, credito.days);

  return item;
};
