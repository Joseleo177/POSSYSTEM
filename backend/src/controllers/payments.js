const paymentsService = require("../services/payments");
const { scopeWarehouseIds, assertWarehouseAccess } = require("../middleware/auth");
const turnoCaja = require("../services/cashSessions/turnoCaja");

// GET /api/payments — historial de pagos registrados
const getAll = async (req, res) => {
  try {
    const company_id = req.employee?.company_id ?? null;
    const isSuperuser = !!req.is_superuser;
    if (req.query.warehouse_id) await assertWarehouseAccess(req, req.query.warehouse_id);
    const allowedWarehouses = await scopeWarehouseIds(req);
    const result = await paymentsService.getAllPayments(req.query, { company_id, isSuperuser, allowedWarehouses });
    // Totales del filtro completo para el sumador al pie: en moneda base (sum_base) y en la
    // moneda real de los cobros (sum_local), esta última solo utilizable si currency_count = 1.
    res.json({
      ok: true, data: result.data, total: result.total,
      sum_base: result.sum_base,
      sum_local: result.sum_local,
      currency_count: result.currency_count,
      currency_id: result.currency_id,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: err.message });
  }
};

// GET /api/payments/pending — facturas pendientes o parciales
const getPending = async (req, res) => {
  try {
    const company_id = req.employee?.company_id ?? null;
    const isSuperuser = !!req.is_superuser;
    if (req.query.warehouse_id) await assertWarehouseAccess(req, req.query.warehouse_id);
    const allowedWarehouses = await scopeWarehouseIds(req);
    const result = await paymentsService.getPendingPayments(req.query, { company_id, isSuperuser, allowedWarehouses });
    res.json({ ok: true, data: result.data, total: result.total });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: err.message });
  }
};

// GET /api/payments/stats
const getStats = async (req, res) => {
  try {
    const data = await paymentsService.getPaymentsStats();
    res.json({ ok: true, data });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: err.message });
  }
};

// POST /api/payments — registrar pago (total o parcial)
const create = async (req, res) => {
  try {
    // Sin turno abierto el cobro no entra en ningún cierre: se bloquea, o —con permiso— se
    // registra solo si la pantalla avisó y lo confirmaron (ver turnoCaja).
    await turnoCaja.revisarCobro(req, req.body);
    const result = await paymentsService.createPayment({ ...req.body, employee_id: req.employee?.id || null }, req);
    res.status(201).json({
      ok: true,
      // `data` es el cobro que cierra el envío (el que lleva el vuelto); `payments` son
      // TODOS los que entraron con él. Un cobro combinado son varios, y el ticket tiene que
      // listarlos completos: con solo el último, el papel perdía la mitad del dinero y —si
      // ese tramo fue en divisas— se imprimía entero en divisas.
      data: result.payment,
      payments: result.payments || (result.payment ? [result.payment] : []),
      // Saldo a favor del cliente consumido en este cobro: salda sin generar un pago, y el
      // ticket lo nombra como forma de pago en vez de dejar el renglón vacío.
      credit_applied: result.credit_applied || 0,
      sale_status: result.sale_status,
      amount_paid: result.amount_paid,
      balance: result.balance,
      invoice_number: result.invoice_number,
      duplicated: result.duplicated || false,
      // Se le aplicó la tasa de divisas en este cobro: la caja recarga la factura.
      fx_aplicada: result.fx_aplicada || false,
      // Avance de efectivo registrado con este cobro: la caja dice cuánto entregar.
      cash_advance: result.cash_advance || null,
    });
  } catch (err) {
    // Los errores con código propio (permiso, tasa de divisas…) lo conservan.
    const status = err.status || (/requerido|no encontrada|ya fue|anulada|excede|mayor/i.test(err.message) ? 400 : 500);
    res.status(status).json({ ok: false, message: err.message, ...turnoCaja.cuerpoRechazo(err) });
  }
};

// POST /api/payments/bulk — un solo monto contra varias facturas del mismo cliente.
// Adentro se registra un cobro por factura; ver createBulkPayment.
const createBulk = async (req, res) => {
  try {
    await turnoCaja.revisarCobroConjunto(req, req.body);
    const result = await paymentsService.createBulkPayment(
      { ...req.body, employee_id: req.employee?.id || null }, req
    );
    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, message: err.message, ...turnoCaja.cuerpoRechazo(err) });
  }
};

// DELETE /api/payments/:id — eliminar pago y recalcular status de la factura
const remove = async (req, res) => {
  try {
    const result = await paymentsService.removePayment(req.params.id, req);
    res.json({ ok: true, message: "Pago eliminado", sale_status: result.sale_status });
  } catch (err) {
    const status = err.status || (/no encontrado|anulada/i.test(err.message) ? 400 : 500);
    res.status(status).json({ ok: false, message: err.message });
  }
};

// DELETE /api/payments/batch/:batchId — deshace un cobro conjunto completo
const removeBatch = async (req, res) => {
  try {
    const result = await paymentsService.removeBatchPayment(req.params.batchId, req);
    res.json({ ok: true, message: `Cobro eliminado (${result.removed} facturas)`, ...result });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, message: err.message });
  }
};

module.exports = { getAll, getPending, getStats, create, createBulk, remove, removeBatch };
