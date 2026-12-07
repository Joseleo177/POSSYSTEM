const { Expense, ExpenseCategory, PaymentJournal, Employee, Currency, Warehouse, PurchasePayment } = require('../models');
const { Op, literal } = require('sequelize');
const { recalcPurchaseStatus, recalcBatch } = require('../services/purchasePayments/purchasePaymentService');
const { toLocalDate, endOfLocalDay } = require('../utils/localDate');
const { resolveMethod } = require("../utils/journalMethod");
const { scopeWarehouseIds, assertWarehouseAccess } = require('../middleware/auth');
const { assertJournalsInWarehouse } = require('../utils/journalWarehouse');
const { expenseRefSql } = require('../utils/expenseReference');
const { anularAvance } = require('../services/cashAdvances');
const { anularLiquidacion } = require('../services/cashea');
const { datosFiscalesGasto } = require('../services/fiscal/gastoFiscal');

// ── Listar egresos (paginado + filtros) ──────────────────────
exports.getAll = async (req, res, next) => {
  try {
    const { limit = 50, offset = 0, date_from, date_to, search, status, category_id, warehouse_id } = req.query;
    const company_id = req.employee?.company_id ?? null;

    const where = {};
    if (company_id) where.company_id = company_id;
    if (status)      where.status = status;
    if (category_id) where.category_id = category_id;
    if (search)      where.description = { [Op.iLike]: `%${search}%` };

    // Cada quien ve los egresos de sus sucursales; el admin, los de todas.
    const allowedWarehouses = await scopeWarehouseIds(req);
    if (warehouse_id) {
      await assertWarehouseAccess(req, warehouse_id);
      where.warehouse_id = parseInt(warehouse_id);
    } else if (allowedWarehouses) {
      where.warehouse_id = { [Op.in]: allowedWarehouses };
    }

    if (date_from || date_to) {
      where.created_at = {};
      if (date_from) where.created_at[Op.gte] = toLocalDate(date_from);
      if (date_to)   where.created_at[Op.lte] = endOfLocalDay(date_to);
    }

    const { count, rows } = await Expense.findAndCountAll({
      // La clave interna de los pagos a proveedor no se muestra (ver utils/expenseReference).
      attributes: { include: [
        [literal(expenseRefSql('"Expense"')), 'display_reference'],
        // Casado con una línea del extracto del banco (Conciliación).
        [literal(`EXISTS (SELECT 1 FROM bank_reconciliation_matches m WHERE m.source_type = 'expense' AND m.source_id = "Expense"."id")`), 'reconciled'],
      ] },
      where,
      include: [
        { model: ExpenseCategory, as: 'category', attributes: ['id', 'name'] },
        { model: PaymentJournal,  as: 'journal',  attributes: ['id', 'name', 'color'] },
        { model: Employee,        as: 'employee', attributes: ['id', 'full_name'] },
        { model: Currency,        as: 'currency', attributes: ['id', 'code', 'symbol'] },
        { model: Warehouse,       as: 'warehouse', attributes: ['id', 'name'], required: false },
      ],
      order: [['created_at', 'DESC']],
      limit: parseInt(limit),
      offset: parseInt(offset),
    });

    const data = rows.map(e => ({
      id:            e.id,
      // Sin ?? e.reference: nulo es justamente "clave interna, mostrar el número".
      reference:     e.get('display_reference'),
      description:   e.description,
      amount:        parseFloat(e.amount),
      rate:          parseFloat(e.rate || 1),
      status:        e.status,
      reconciled:    !!e.get('reconciled'),
      notes:         e.notes,
      date:          e.date ?? null,
      created_at:    e.created_at,
      category_name: e.category?.name || '',
      category_id:   e.category_id,
      journal_name:  e.journal?.name  || '',
      journal_color: e.journal?.color || null,
      journal_id:    e.payment_journal_id,
      employee_name: e.employee?.full_name || '',
      currency_code: e.currency?.code || '',
      currency_symbol: e.currency?.symbol || '',
      warehouse_id:   e.warehouse_id,
      warehouse_name: e.warehouse?.name || '',
      // Factura del gasto (Libro de compras).
      fiscal:         !!e.fiscal,
      supplier_rif:   e.supplier_rif,
      supplier_name:  e.supplier_name,
      invoice_number: e.invoice_number,
      control_number: e.control_number,
      invoice_date:   e.invoice_date,
      iva_rate:       e.iva_rate != null ? parseFloat(e.iva_rate) : null,
      iva_amount:     parseFloat(e.iva_amount || 0),
      invoice_total:  e.invoice_total != null ? parseFloat(e.invoice_total) : null,
    }));

    res.json({ ok: true, data, total: count });
  } catch (err) { next(err); }
};

// ── Listar categorías ────────────────────────────────────────
exports.getCategories = async (req, res, next) => {
  try {
    const cats = await ExpenseCategory.findAll({ where: { active: true }, order: [['name', 'ASC']] });
    res.json({ ok: true, data: cats });
  } catch (err) { next(err); }
};

// ── Crear / Editar categoría ─────────────────────────────────
exports.upsertCategory = async (req, res, next) => {
  try {
    const { id, name, active } = req.body;
    if (!name) return res.status(400).json({ ok: false, message: 'Nombre requerido' });

    let cat;
    if (id) {
      cat = await ExpenseCategory.findByPk(id);
      if (!cat) return res.status(404).json({ ok: false, message: 'Categoría no encontrada' });
      await cat.update({ name, active: active !== undefined ? active : cat.active });
    } else {
      cat = await ExpenseCategory.create({ name, active: true });
    }
    res.json({ ok: true, data: cat });
  } catch (err) { next(err); }
};

// ── Crear egreso ─────────────────────────────────────────────
exports.create = async (req, res, next) => {
  try {
    const { description, amount, category_id, payment_journal_id, payment_method, reference, notes, currency_id, rate, date, warehouse_id } = req.body;

    if (!description || !amount || !category_id) {
      return res.status(400).json({ ok: false, message: 'Descripción, monto y categoría son obligatorios' });
    }
    if (!warehouse_id) {
      return res.status(400).json({ ok: false, message: 'Debes indicar el almacén al que corresponde el egreso' });
    }
    // Solo se puede cargar un gasto a una sucursal propia.
    await assertWarehouseAccess(req, warehouse_id);
    // Y contra un almacén que atienda público: un depósito no maneja caja.
    const almacenMov = await Warehouse.findByPk(warehouse_id, { attributes: ['id', 'name', 'sells'] });
    if (almacenMov && almacenMov.sells === false) {
      return res.status(400).json({ ok: false, message: `${almacenMov.name} es un depósito: los movimientos se registran en un punto de venta` });
    }
    // El diario elegido tiene que ser compartido o de esa misma sucursal.
    if (payment_journal_id) await assertJournalsInWarehouse(payment_journal_id, warehouse_id);

    // Factura del gasto (opcional): RIF, número, control, alícuota e IVA. Ver gastoFiscal.js.
    let fiscales;
    try {
      fiscales = await datosFiscalesGasto(req.body.factura || {}, { amount, rate, company_id: req.employee?.company_id, fecha: date });
    } catch (e) {
      if (e.isOperational) return res.status(400).json({ ok: false, message: e.message });
      throw e;
    }

    const expense = await Expense.create({
      ...fiscales,
      description,
      amount,
      category_id,
      payment_journal_id: payment_journal_id || null,
      // Por qué método salió/entró: la cuenta acepta varios (ver utils/journalMethod).
      payment_method: await resolveMethod(payment_journal_id, payment_method, "out"),
      reference: reference || null,
      notes: notes || null,
      currency_id: currency_id || null,
      rate: rate || 1,
      employee_id: req.employee.id,
      warehouse_id: parseInt(warehouse_id),
      status: 'activo',
      date: toLocalDate(date),
    });

    // Reload con asociaciones
    const full = await Expense.findByPk(expense.id, {
      include: [
        { model: ExpenseCategory, as: 'category', attributes: ['id', 'name'] },
        { model: PaymentJournal,  as: 'journal',  attributes: ['id', 'name', 'color'] },
        { model: Employee,        as: 'employee', attributes: ['id', 'full_name'] },
      ],
    });

    res.status(201).json({ ok: true, data: full });
  } catch (err) { next(err); }
};

// ── Factura de un egreso ya registrado ───────────────────────
// El egreso no se edita (se anula), pero su factura sí: el papel del proveedor puede llegar
// después del pago, o haberse cargado con un número mal tecleado.
exports.setFiscal = async (req, res, next) => {
  try {
    const expense = await Expense.findByPk(req.params.id);
    if (!expense) return res.status(404).json({ ok: false, message: 'Egreso no encontrado' });
    await assertWarehouseAccess(req, expense.warehouse_id, { optional: true });
    if (expense.status === 'anulado') return res.status(400).json({ ok: false, message: 'El egreso está anulado' });
    let fiscales;
    try {
      fiscales = await datosFiscalesGasto(req.body || {}, { amount: expense.amount, rate: expense.rate, company_id: expense.company_id, fecha: expense.date || expense.created_at });
    } catch (e) {
      if (e.isOperational) return res.status(400).json({ ok: false, message: e.message });
      throw e;
    }
    await expense.update(fiscales);
    res.json({ ok: true, data: expense });
  } catch (err) { next(err); }
};

// ── Eliminar egreso (solo si está anulado) ───────────────────
exports.deleteExpense = async (req, res, next) => {
  try {
    const expense = await Expense.findByPk(req.params.id);
    if (!expense) return res.status(404).json({ ok: false, message: 'Egreso no encontrado' });
    await assertWarehouseAccess(req, expense.warehouse_id, { optional: true });
    if (expense.status !== 'anulado') return res.status(400).json({ ok: false, message: 'Solo se pueden eliminar egresos anulados' });
    await expense.destroy();
    res.json({ ok: true, message: 'Egreso eliminado permanentemente' });
  } catch (err) { next(err); }
};

// ── Anular egreso ────────────────────────────────────────────
exports.voidExpense = async (req, res, next) => {
  try {
    const expense = await Expense.findByPk(req.params.id);
    if (!expense) return res.status(404).json({ ok: false, message: 'Egreso no encontrado' });
    await assertWarehouseAccess(req, expense.warehouse_id, { optional: true });
    if (expense.status === 'anulado') return res.status(400).json({ ok: false, message: 'Ya está anulado' });

    // Parte de un avance de efectivo: se anula el avance entero (sus ingresos también).
    if (expense.cash_advance_id) {
      await anularAvance(expense.cash_advance_id);
      return res.json({ ok: true, message: 'Avance de efectivo anulado completo (egreso, avance y comisión)' });
    }
    // Parte de una liquidación de Cashea: se anula entera y sus ventas vuelven a deberse.
    if (expense.cashea_settlement_id) {
      await anularLiquidacion(expense.cashea_settlement_id);
      return res.json({ ok: true, message: 'Liquidación de Cashea anulada completa: sus ventas vuelven a estar por liquidar' });
    }
    // Pago de nómina, adelanto o préstamo: se deshace entero desde Nómina (services/nomina).
    {
      const { alAnularEgreso } = require('../services/nomina');
      try {
        const mensaje = await alAnularEgreso(expense, req);
        if (mensaje) return res.json({ ok: true, message: mensaje });
      } catch (e) {
        if (e.isOperational) return res.status(e.status || 400).json({ ok: false, message: e.message });
        throw e;
      }
    }

    await expense.update({ status: 'anulado' });

    // Si el egreso proviene de un pago a proveedor, recalcular el estado de la compra
    if (expense.reference?.startsWith('purchase_payment:')) {
      const paymentId = parseInt(expense.reference.split(':')[1]);
      const payment = await PurchasePayment.findByPk(paymentId);
      if (payment) await recalcPurchaseStatus(payment.purchase_id);
    } else if (expense.reference?.startsWith('purchase_batch:')) {
      // Pago conjunto: el egreso es de todas las compras del lote, así que vuelven todas a
      // deber lo que ese pago les había saldado.
      await recalcBatch(expense.reference.slice('purchase_batch:'.length));
    }

    res.json({ ok: true, message: 'Egreso anulado' });
  } catch (err) { next(err); }
};
