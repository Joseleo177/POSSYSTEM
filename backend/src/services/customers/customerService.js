const { Sequelize, sequelize, Customer, Sale, SaleItem, Purchase, Payment, Currency, Expense, ExpenseCategory, PaymentJournal, CustomerCreditMovement } = require("../../models");
const { resolveMethod } = require("../../utils/journalMethod");
const { assertWarehouseAccess, employeeWarehouseIds, scopeWarehouseIds } = require("../../middleware/auth");
const { toLocalDate } = require("../../utils/localDate");
const { SETTLED_SQL, SETTLED_STATUSES, RECEIVABLE_STATUSES } = require("../../utils/saleBalance");
const { creditAvailable, addCreditMovement } = require("./creditLedger");
const { assertJournalsInWarehouse } = require("../../utils/journalWarehouse");
const { FX_PAGO_DIVISAS_SQL } = require("../sales/fxRate");

// Deuda, gasto y cantidad de compras de un contacto, acotados a las sucursales del empleado.
// El contacto es de la empresa —el mismo cliente compra en varias sucursales— pero sus
// saldos se leen desde la sucursal que los consulta: si no, un cajero ve una deuda que no
// se generó en su caja y que no puede explicar ni cobrar.
//
// `wid`: la sucursal ACTIVA de quien pregunta, no todas las que tiene asignadas. Un cajero
// con acceso a dos sucursales que está vendiendo en la A no debería ver la deuda que ese
// mismo cliente arrastra en la B: no la generó su caja, no la puede cobrar desde ahí, y verla
// aparecer sin poder hacer nada es puro ruido. Sin `wid` se cae al recorte de siempre (todas
// las asignadas, o ninguna restricción si es admin) para las pantallas que miran la empresa
// completa a propósito (el buscador de "deudores" de Contabilidad, por ejemplo).
async function warehouseFragments(req, wid = null) {
  if (wid) {
    await assertWarehouseAccess(req, wid);
    const id = parseInt(wid);
    return { whS: `AND s.warehouse_id = ${id}`, whP: `AND p.warehouse_id = ${id}` };
  }
  const allowed = await scopeWarehouseIds(req);
  if (allowed === null) return { whS: '', whP: '' };          // admin: todas las sucursales

  const ids = allowed.filter(Number.isInteger);
  if (!ids.length) return { whS: 'AND FALSE', whP: 'AND FALSE' };

  const list = ids.join(',');
  return { whS: `AND s.warehouse_id IN (${list})`, whP: `AND p.warehouse_id IN (${list})` };
}

// Cliente y proveedor a la vez (cruce de cuentas, services/cruces): el mismo RIF con una ficha de
// cada tipo. Por dentro son dos cuentas —lo que él compra y lo que se le compra—, pero en
// Contactos se ve UN contacto. Estas piezas encuentran la otra ficha y su deuda.
const PAREJA_SQL = `(SELECT t.id FROM customers t
   WHERE t.company_id = "Customer"."company_id" AND t.type <> "Customer"."type" AND t.rif = "Customer"."rif" LIMIT 1)`;
const deudaParejaSql = (whS, whP) => `(
  CASE WHEN "Customer"."type" = 'proveedor' THEN (
    SELECT COALESCE(SUM(s.total - s.forgiven_amount - COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.sale_id = s.id), 0)), 0)
      FROM sales s JOIN customers t ON t.id = s.customer_id
     WHERE t.company_id = "Customer"."company_id" AND t.type = 'cliente' AND t.rif = "Customer"."rif"
       AND s.status IN ('borrador','pendiente','parcial') ${whS}
  ) ELSE (
    SELECT COALESCE(SUM(p.total - COALESCE((SELECT SUM(pp.amount) FROM purchase_payments pp WHERE pp.purchase_id = p.id), 0)), 0)
      FROM purchases p JOIN customers t ON t.id = p.supplier_id
     WHERE t.company_id = "Customer"."company_id" AND t.type = 'proveedor' AND t.rif = "Customer"."rif"
       AND p.payment_status IN ('pendiente','parcial') ${whP}
  ) END
)`;

// La otra ficha de un contacto (mismo RIF, el otro tipo), o null.
async function gemelo(customer, transaction) {
  if (!customer?.rif) return null;
  return Customer.findOne({
    where: { rif: customer.rif, type: { [Sequelize.Op.ne]: customer.type }, company_id: customer.company_id },
    transaction,
  });
}

// `agrupar`: solo la lista de Contactos. Muestra al cliente-proveedor en una sola fila (la de
// proveedor, con la deuda de los dos lados). La caja, el modo sin conexión y los buscadores
// NO lo mandan: necesitan cada ficha por separado.
async function getAll({ search, type, debtors, limit = 100, offset = 0, warehouse_id, agrupar }, req) {
  const company_id  = req.employee?.company_id ?? null;
  const { whS, whP } = await warehouseFragments(req, warehouse_id);
  const conPareja = agrupar === true || agrupar === "true" || agrupar === "1";
  const where = {};
  if (company_id) where.company_id = company_id;
  if (type && ["cliente", "proveedor"].includes(type)) where.type = type;
  if (conPareja && !where.type) {
    where[Sequelize.Op.and] = [
      ...(where[Sequelize.Op.and] || []),
      Sequelize.literal(`NOT ("Customer"."type" = 'cliente' AND EXISTS (
        SELECT 1 FROM customers t WHERE t.company_id = "Customer"."company_id" AND t.type = 'proveedor' AND t.rif = "Customer"."rif"))`),
    ];
  }
  if (search) {
    where[Sequelize.Op.or] = [
      { name:     { [Sequelize.Op.iLike]: `%${search}%` } },
      { phone:    { [Sequelize.Op.iLike]: `%${search}%` } },
      { email:    { [Sequelize.Op.iLike]: `%${search}%` } },
      { rif:      { [Sequelize.Op.iLike]: `%${search}%` } },
      { tax_name: { [Sequelize.Op.iLike]: `%${search}%` } },
    ];
  }
  // "Con saldo pendiente" según de qué lado esté el contacto: a un cliente se le cobra, a un
  // proveedor se le paga. Antes el filtro miraba solo las ventas, así que marcar deudores con
  // la lista de proveedores no devolvía a nadie —justo la pregunta de "¿a quién le debo?"—.
  // Es el mismo criterio de la columna `total_debt` de abajo, para que el filtro y la cifra
  // que se muestra no puedan discrepar.
  if (debtors === 'true') {
    where[Sequelize.Op.and] = [
      ...(where[Sequelize.Op.and] || []),
      Sequelize.literal(`((
        CASE WHEN "Customer"."type" = 'proveedor' THEN (
          SELECT COALESCE(SUM(p.total - COALESCE((SELECT SUM(pp.amount) FROM purchase_payments pp WHERE pp.purchase_id = p.id), 0)), 0)
          FROM purchases p WHERE p.supplier_id = "Customer"."id" AND p.payment_status IN ('pendiente','parcial') ${whP}
        ) ELSE (
          SELECT COALESCE(SUM(s.total - s.forgiven_amount - COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.sale_id = s.id), 0)), 0)
          FROM sales s WHERE s.customer_id = "Customer"."id" AND s.status IN ('borrador','pendiente','parcial') ${whS}
        ) END
      ) > 0.01${conPareja && !where.type ? ` OR ${deudaParejaSql(whS, whP)} > 0.01` : ""})`),
    ];
  }

  const { count, rows: customers } = await Customer.findAndCountAll({
    where,
    attributes: {
      include: [
        [Sequelize.literal(`(
          CASE WHEN "Customer"."type" = 'proveedor' THEN (
            SELECT COUNT(p.id) FROM purchases p WHERE p.supplier_id = "Customer"."id" ${whP} 
          ) ELSE (
            SELECT COUNT(s.id) FROM sales s WHERE s.customer_id = "Customer"."id" AND s.is_prior_debt IS NOT TRUE ${whS}
          ) END
        )`), "total_purchases"],
        [Sequelize.literal(`(
          CASE WHEN "Customer"."type" = 'proveedor' THEN (
            SELECT COALESCE(SUM(p.total), 0) FROM purchases p WHERE p.supplier_id = "Customer"."id" AND p.payment_status = 'pagado' ${whP}
          ) ELSE (
            SELECT COALESCE(SUM(s.total), 0) FROM sales s WHERE s.customer_id = "Customer"."id" AND s.status IN (${SETTLED_SQL}) ${whS}
          ) END
        )`), "total_spent"],
        [Sequelize.literal(`(
          CASE WHEN "Customer"."type" = 'proveedor' THEN (
            SELECT COALESCE(SUM(p.total - COALESCE((SELECT SUM(pp.amount) FROM purchase_payments pp WHERE pp.purchase_id = p.id), 0)), 0)
            FROM purchases p WHERE p.supplier_id = "Customer"."id" AND p.payment_status IN ('pendiente','parcial') ${whP}
          ) ELSE (
            SELECT COALESCE(SUM(s.total - s.forgiven_amount - COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.sale_id = s.id), 0)), 0)
            FROM sales s WHERE s.customer_id = "Customer"."id" AND s.status IN ('borrador','pendiente','parcial') ${whS}
          ) END
        )`), "total_debt"],
        ...(conPareja ? [
          [Sequelize.literal(PAREJA_SQL), "pareja_id"],
          [Sequelize.literal(deudaParejaSql(whS, whP)), "pareja_debt"],
        ] : []),
      ]
    },
    // Sin JOIN a sales: todas las cifras salen de las subconsultas de arriba. El join no
    // aportaba ninguna columna y traía una fila por venta —miles para "Cliente General"—
    // solo para volver a agruparlas; fue de las consultas que colgaron la base.
    order:    [['name', 'ASC']],
    limit:    parseInt(limit),
    offset:   parseInt(offset),
    raw:      true,
  });

  customers.forEach(c => {
    c.total_purchases = parseInt(c.total_purchases || 0);
    c.total_spent     = parseFloat(c.total_spent   || 0);
    c.total_debt      = parseFloat(c.total_debt    || 0);
    if (conPareja) {
      c.pareja_id   = c.pareja_id || null;
      c.pareja_debt = c.pareja_id ? parseFloat(c.pareja_debt || 0) : 0;
    }
  });

  return { data: customers, total: Array.isArray(count) ? count.length : count };
}

async function getOne(id, req, { warehouse_id } = {}) {
  const { whS, whP } = await warehouseFragments(req, warehouse_id);

  const customer = await Customer.findOne({
    where: { id },
    attributes: {
      include: [
        [Sequelize.literal(`(
          CASE WHEN "Customer"."type" = 'proveedor' THEN (
            SELECT COUNT(p.id) FROM purchases p WHERE p.supplier_id = "Customer"."id" ${whP} 
          ) ELSE (
            SELECT COUNT(s.id) FROM sales s WHERE s.customer_id = "Customer"."id" AND s.is_prior_debt IS NOT TRUE ${whS}
          ) END
        )`), "total_purchases"],
        [Sequelize.literal(`(
          CASE WHEN "Customer"."type" = 'proveedor' THEN (
            SELECT COALESCE(SUM(p.total), 0) FROM purchases p WHERE p.supplier_id = "Customer"."id" AND p.payment_status = 'pagado' ${whP}
          ) ELSE (
            SELECT COALESCE(SUM(s.total), 0) FROM sales s WHERE s.customer_id = "Customer"."id" AND s.status IN (${SETTLED_SQL}) ${whS}
          ) END
        )`), "total_spent"],
        [Sequelize.literal(`(
          CASE WHEN "Customer"."type" = 'proveedor' THEN (
            SELECT MAX(p.created_at) FROM purchases p WHERE p.supplier_id = "Customer"."id" ${whP} 
          ) ELSE (
            SELECT MAX(s.created_at) FROM sales s WHERE s.customer_id = "Customer"."id" AND s.is_prior_debt IS NOT TRUE ${whS}
          ) END
        )`), "last_purchase_at"],
        [Sequelize.literal(`(
          CASE WHEN "Customer"."type" = 'proveedor' THEN (
            SELECT COALESCE(SUM(p.total - COALESCE((SELECT SUM(pp.amount) FROM purchase_payments pp WHERE pp.purchase_id = p.id), 0)), 0)
            FROM purchases p WHERE p.supplier_id = "Customer"."id" AND p.payment_status IN ('pendiente','parcial') ${whP}
          ) ELSE (
            SELECT COALESCE(SUM(s.total - s.forgiven_amount - COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.sale_id = s.id), 0)), 0)
            FROM sales s WHERE s.customer_id = "Customer"."id" AND s.status IN ('borrador','pendiente','parcial') ${whS}
          ) END
        )`), "total_debt"],
      ]
    },
    // Sin JOIN a sales, igual que en getAll: las cifras salen de las subconsultas.
    raw:   true,
  });

  if (!customer) { const e = new Error("Cliente no encontrado"); e.status = 404; throw e; }

  customer.total_purchases = parseInt(customer.total_purchases || 0);
  customer.total_spent     = parseFloat(customer.total_spent   || 0);
  customer.total_debt      = parseFloat(customer.total_debt    || 0);
  // Cliente y proveedor a la vez: la ficha ofrece pasar a la otra cuenta del mismo contacto.
  const otra = await gemelo(customer);
  customer.pareja_id   = otra?.id ?? null;
  customer.pareja_type = otra?.type ?? null;
  // Con sucursal, lo que de verdad se puede aplicar ahí (compartido + lo propio de esa
  // sucursal), no el total global: mostrar el total completo dejaría creer que hay más
  // crédito disponible del que esta caja puede usar. Sin sucursal (una pantalla que mira la
  // empresa entera) se muestra el total, como siempre.
  customer.credit_available = warehouse_id
    ? await creditAvailable(id, warehouse_id)
    : parseFloat(customer.credit_balance || 0);

  // Desglose del ledger por sucursal, para las pantallas que dejan ELEGIR de qué caja sale el
  // dinero (la devolución en efectivo). Ahí el disponible cambia con cada sucursal que se
  // marca y no se puede resolver con un solo número: lo que una sucursal puede devolver es lo
  // compartido (`warehouse_id: null`) más lo que ella misma acreditó. Se manda el desglose
  // completo y la pantalla lo suma sola, en vez de ir al servidor por cada clic.
  const porSucursal = CustomerCreditMovement
    ? await CustomerCreditMovement.findAll({
        where: { customer_id: id },
        attributes: ["warehouse_id", [Sequelize.fn("SUM", Sequelize.col("amount")), "amount"]],
        group: ["warehouse_id"],
        raw: true,
      })
    : [];
  customer.credit_by_warehouse = porSucursal.map(r => ({
    warehouse_id: r.warehouse_id ?? null,
    amount: parseFloat(r.amount || 0),
  }));

  return { data: customer };
}

async function getCustomerPurchases(id, { limit = 50, offset = 0, warehouse_id }, req) {
  const customer = await Customer.findByPk(id, { attributes: ['id', 'name', 'type'] });
  if (!customer) { const e = new Error("Cliente no encontrado"); e.status = 404; throw e; }

  // El detalle de facturas y órdenes del contacto sigue el mismo criterio que sus saldos:
  // solo las de las sucursales del empleado (o, con `warehouse_id`, solo las de la sucursal
  // activa), para que la lista cuadre con el total.
  let scope = {};
  if (warehouse_id) {
    await assertWarehouseAccess(req, warehouse_id);
    scope = { warehouse_id: parseInt(warehouse_id) };
  } else {
    const allowed = await scopeWarehouseIds(req);
    scope = Array.isArray(allowed) ? { warehouse_id: { [Sequelize.Op.in]: allowed } } : {};
  }

  if (customer.type === 'proveedor') {
    const queryPurchases = (where, opts = {}) => Purchase.findAll({
      where: { supplier_id: id, ...scope, ...where },
      attributes: {
        include: [
          'id', 'total', 'payment_status', 'created_at',
          [Sequelize.literal(`(SELECT COALESCE(SUM(amount),0) FROM purchase_payments WHERE purchase_id = "Purchase"."id")`), 'amount_paid'],
        ]
      },
      order: [['created_at', 'DESC']],
      ...opts,
    });

    const mapPurchase = p => {
      const purchase = p.toJSON();
      purchase.status = purchase.payment_status; // Map for the UI
      purchase.amount_paid = parseFloat(purchase.amount_paid || 0);
      purchase.balance = parseFloat((parseFloat(purchase.total) - purchase.amount_paid).toFixed(6));
      return purchase;
    };

    const pendingRows = await queryPurchases({ payment_status: ['pendiente', 'parcial'] });
    const paidTotal = await Purchase.count({ where: { supplier_id: id, ...scope, payment_status: ['pagado'] } });
    const paidRows  = await queryPurchases({ payment_status: ['pagado'] }, { limit: parseInt(limit), offset: parseInt(offset) });

    return {
      customer,
      pending: pendingRows.map(mapPurchase),
      paid: paidRows.map(mapPurchase),
      paidTotal,
    };
  }

  // Cuentas por cobrar para clientes
  const querySales = (where, opts = {}) => Sale.findAll({
    where: { customer_id: id, ...scope, ...where },
    attributes: {
      include: [
        'id', 'total', 'status', 'currency_id', 'exchange_rate', 'created_at',
        // Neto del vuelto, con la misma regla de getSaleBalance
        [Sequelize.literal(`(SELECT COALESCE(SUM(amount),0) - COALESCE(SUM(change_given) FILTER (WHERE change_journal_id IS NOT NULL),0) FROM payments WHERE sale_id = "Sale"."id")`), 'amount_paid'],
        // Por dónde entró el dinero. sale.currency_id solo dice en qué moneda estaba puesta la
        // pantalla al crear la venta, no cómo se cobró: una venta hecha en Ref. y cobrada por
        // CAJA BS aparecía como si hubiera entrado en divisas.
        [Sequelize.literal(`(
          SELECT string_agg(DISTINCT pj.name, ', ')
            FROM payments p JOIN payment_journals pj ON pj.id = p.payment_journal_id
           WHERE p.sale_id = "Sale"."id"
        )`), 'paid_journals'],
        // Con tasa de divisas: si ya entró algún cobro en divisas (ver sales/fxRate.js).
        [Sequelize.literal(FX_PAGO_DIVISAS_SQL), 'fx_pago_divisas'],
      ]
    },
    include: [
      // `discount` viaja porque el cobro en bolívares valora cada línea por su precio NETO y
      // redondea ahí (ver saleTotalAtRate): sin él, una línea con descuento pediría de más.
      { model: SaleItem, attributes: ['name', 'price', 'quantity', 'subtotal', 'discount'] },
      { model: Currency,  attributes: ['symbol', 'code'], required: false },
    ],
    order: [['created_at', 'DESC']],
    ...opts,
  });

  const mapSale = s => {
    const sale = s.toJSON();
    sale.items           = sale.SaleItems ?? [];
    sale.currency_symbol = sale.Currency?.symbol ?? null;
    sale.currency_code   = sale.Currency?.code   ?? null;
    sale.amount_paid     = parseFloat(sale.amount_paid || 0);
    // Lo exonerado no es un cobro, pero sí deja de deberse: sin restarlo, la ficha del
    // cliente le seguiría mostrando como deuda el saldo que se le perdonó.
    sale.forgiven_amount = parseFloat(sale.forgiven_amount || 0);
    sale.balance         = parseFloat(
      (parseFloat(sale.total) - sale.amount_paid - sale.forgiven_amount).toFixed(6)
    );
    delete sale.SaleItems;
    delete sale.Currency;
    return sale;
  };

  const pendingRows = await querySales({ status: RECEIVABLE_STATUSES });
  // El historial cerrado incluye las exoneradas: si no, una factura perdonada desaparecía de
  // la ficha del cliente —ya no está en cuentas por cobrar ni figura entre las pagadas—.
  const paidTotal = await Sale.count({ where: { customer_id: id, ...scope, status: SETTLED_STATUSES } });
  const paidRows  = await querySales({ status: SETTLED_STATUSES }, { limit: parseInt(limit), offset: parseInt(offset) });

  return {
    customer,
    pending:   pendingRows.map(mapSale),
    paid:      paidRows.map(mapSale),
    paidTotal,
  };
}

// Nombres en mayúsculas, como el RIF.
//
// El dato entra desde teclados distintos —el de una tablet capitaliza o no según cómo esté
// configurado— y así el mismo cliente quedaba como "Carlos eduardo" en un equipo y "CARLOS
// EDUARDO" en otro. Normalizarlo en el servidor lo deja igual venga de donde venga, y es como
// se lee en las facturas y en los listados. Los espacios de sobra también se colapsan: un
// doble espacio invisible convierte a un cliente en dos.
const normalizarNombre = (v) => {
  const limpio = String(v ?? "").trim().replace(/\s+/g, " ");
  return limpio ? limpio.toUpperCase() : null;
};

function buildPayload({ type, name, phone, email, address, rif, tax_name, notes, credit_days, sector_id, price_level }) {
  if (!name) { const e = new Error("El nombre es requerido");      e.status = 400; throw e; }
  if (!rif)  { const e = new Error("La cédula / RIF es requerida"); e.status = 400; throw e; }
  const recordType = ["cliente", "proveedor"].includes(type) ? type : "cliente";
  // Vacío = sin excepción: un cliente usa el plazo general de la empresa (Configuración), un
  // proveedor queda de contado. 0 SÍ se guarda: es "de contado" a propósito, la excepción de
  // un cliente al que no se le fía aunque el general sea de 15 días. Un plazo mayor a un año
  // es casi seguro un error de tipeo.
  // Solo se toca si viene en el cuerpo: las altas rápidas del POS no lo mandan, y sin esta
  // guarda editar el teléfono desde ahí le borraba el crédito al proveedor.
  const creditDays = {};
  if (credit_days !== undefined) {
    const dias = credit_days === "" || credit_days === null ? null : parseInt(credit_days, 10);
    if (dias !== null && (isNaN(dias) || dias < 0 || dias > 365)) {
      const e = new Error("Los días de crédito deben estar entre 0 y 365"); e.status = 400; throw e;
    }
    creditDays.credit_days = dias;
  }
  // Sector de cobranza: igual que el crédito, solo se toca si viene (el alta rápida del POS no
  // lo manda y no debe sacar al cliente de su ruta).
  const sector = {};
  if (sector_id !== undefined) {
    const sid = sector_id === "" || sector_id === null ? null : parseInt(sector_id, 10);
    if (sid !== null && !(sid > 0)) { const e = new Error("Sector inválido"); e.status = 400; throw e; }
    sector.sector_id = sid;
  }
  // Nivel de precio (venta al mayor): solo se toca si viene, como el crédito. Un proveedor no
  // compra, así que siempre queda en detal.
  const nivel = {};
  if (price_level !== undefined) {
    if (!["detal", "mayor"].includes(price_level)) { const e = new Error("Nivel de precio inválido"); e.status = 400; throw e; }
    nivel.price_level = recordType === "proveedor" ? "detal" : price_level;
  }
  return {
    ...creditDays,
    ...sector,
    ...nivel,
    type:     recordType,
    name:     normalizarNombre(name),
    phone:    phone    || null,
    email:    email    || null,
    address:  address  || null,
    rif:      rif      ? rif.toUpperCase() : null,
    tax_name: recordType === "proveedor" ? normalizarNombre(tax_name) : null,
    notes:    notes    || null,
  };
}

function wrapUniqueError(err, { editando = false } = {}) {
  if (err.name === 'SequelizeUniqueConstraintError') {
    const field = err.parent?.constraint?.includes("email") ? "correo" : "RIF/Cédula";
    // Corregir un documento mal escrito choca con la ficha buena: ahí lo que toca es fusionar.
    const e = new Error(editando && field !== "correo"
      ? `Ese ${field} ya lo tiene otro contacto. Si es la misma persona, usa "Fusionar" en su ficha.`
      : `Ese ${field} ya está registrado`);
    e.status = 409;
    throw e;
  }
  throw err;
}

// El sector tiene que ser de la misma empresa: el hook de empresa filtra la búsqueda.
async function assertSector(payload) {
  if (!payload.sector_id) return;
  const { CobranzaSector } = require("../../models");
  const s = await CobranzaSector.findOne({ where: { id: payload.sector_id }, attributes: ["id"] });
  if (!s) { const e = new Error("Sector no encontrado"); e.status = 400; throw e; }
}

async function createCustomer(body) {
  try {
    const payload  = buildPayload(body);
    await assertSector(payload);
    const customer = await Customer.create(payload);
    return { data: customer };
  } catch (err) {
    wrapUniqueError(err);
  }
}

async function updateCustomer(id, body) {
  try {
    const payload  = buildPayload(body);
    await assertSector(payload);
    const customer = await Customer.findByPk(id);
    if (!customer) { const e = new Error("Registro no encontrado"); e.status = 404; throw e; }
    // Cliente y proveedor a la vez: los datos de contacto son de la persona, no de una de sus
    // cuentas. Se cambian en las dos fichas, o el RIF dejaría de unirlas.
    const otra = await gemelo(customer);

    // Cambiar de Cliente a Proveedor (o al revés) a alguien que ya tiene historia no lo
    // convierte: sus facturas o compras se quedarían colgando del tipo equivocado. Queda como
    // los dos, "Cliente y proveedor" (decisión del usuario, 23-11-2026). Sin historia, se cambia.
    if (payload.type !== customer.type) {
      const conHistoria = customer.type === "proveedor"
        ? (await Purchase.count({ where: { supplier_id: customer.id } })) > 0
        : (await Sale.count({ where: { customer_id: customer.id } })) > 0 || parseFloat(customer.credit_balance || 0) > 0.001;
      if (conHistoria || otra) {
        const comun = { name: payload.name, rif: payload.rif, phone: payload.phone, email: payload.email, address: payload.address };
        await sequelize.transaction(async (transaction) => {
          await customer.update({ ...payload, type: customer.type }, { transaction });
          if (otra) await otra.update(comun, { transaction });
          else await Customer.create({ ...payload, company_id: customer.company_id }, { transaction });
        });
        const antes = customer.type === "proveedor" ? "proveedor" : "cliente";
        return {
          data: customer,
          message: otra
            ? `${customer.name} ya es cliente y proveedor. Datos actualizados en los dos lados.`
            : `${customer.name} ahora es cliente y proveedor: conserva todo lo que tenía como ${antes}.`,
        };
      }
    }
    await sequelize.transaction(async (transaction) => {
      await customer.update(payload, { transaction });
      if (otra) {
        await otra.update({
          name: payload.name, rif: payload.rif, phone: payload.phone, email: payload.email, address: payload.address,
        }, { transaction });
      }
    });
    return { data: customer };
  } catch (err) {
    wrapUniqueError(err, { editando: true });
  }
}

async function deleteCustomer(id) {
  const customer = await Customer.findByPk(id);
  if (!customer) { const e = new Error("Registro no encontrado"); e.status = 404; throw e; }

  // Cliente y proveedor a la vez: en Contactos es UN contacto, así que se eliminan sus dos
  // fichas, y solo si ninguna tiene movimientos.
  const otra = await gemelo(customer);
  const ids = [customer.id, ...(otra ? [otra.id] : [])];

  const saleCount     = await Sale.count({ where: { customer_id: ids } });
  if (saleCount > 0)  { const e = new Error("No se puede eliminar: tiene ventas asociadas");  e.status = 400; throw e; }

  const purchaseCount = await Purchase.count({ where: { supplier_id: ids } });
  if (purchaseCount > 0) { const e = new Error("No se puede eliminar: tiene compras asociadas"); e.status = 400; throw e; }

  await sequelize.transaction(async (transaction) => {
    if (otra) await otra.destroy({ transaction });
    await customer.destroy({ transaction });
  });
  return { message: otra ? "Contacto eliminado (sus fichas de cliente y proveedor)" : "Registro eliminado exitosamente" };
}

async function adjustCredit(id, amount, req) {
  const t = await sequelize.transaction();
  try {
    const customer = await Customer.findByPk(id, { transaction: t, lock: true });
    if (!customer) { const e = new Error("Cliente no encontrado"); e.status = 404; throw e; }
    if (isNaN(amount) || amount < 0) { const e = new Error("Monto inválido"); e.status = 400; throw e; }
    // Un ajuste a mano no nace de una venta ni de una sucursal concreta —es una corrección
    // administrativa—, así que se registra como compartido: se puede usar desde cualquiera,
    // igual que el saldo que ya existía antes de este ledger.
    const delta = parseFloat((parseFloat(amount) - parseFloat(customer.credit_balance || 0)).toFixed(6));
    if (delta) {
      await addCreditMovement({
        customer_id: id,
        warehouse_id: null,
        amount: delta,
        reason: 'ajuste_manual',
        employee_id: req?.employee?.id || null,
        company_id: customer.company_id || null,
      }, t);
    }
    await t.commit();
    return { data: await Customer.findByPk(id) };
  } catch (err) {
    await t.rollback();
    throw err;
  }
}

async function creditRefund(id, { amount, journal_id, payment_method, reference_date, notes, employee_id, warehouse_id }, req) {
  if (!amount || isNaN(amount) || parseFloat(amount) <= 0)
    { const e = new Error("El monto debe ser mayor a cero"); e.status = 400; throw e; }
  if (!journal_id)
    { const e = new Error("Selecciona el diario de devolución"); e.status = 400; throw e; }
  if (!reference_date)
    { const e = new Error("La fecha de referencia es requerida"); e.status = 400; throw e; }

  const refundAmt = parseFloat(parseFloat(amount).toFixed(6));

  // El egreso que genera la devolución pertenece a una sucursal. Si la pantalla no manda
  // cuál, se usa el primer almacén asignado al empleado: la alternativa era dejarlo sin
  // sucursal y que no lo viera nadie salvo el admin.
  let refundWarehouseId = warehouse_id ? parseInt(warehouse_id) : null;
  if (refundWarehouseId) {
    await assertWarehouseAccess(req, refundWarehouseId);
  } else {
    const propios = await employeeWarehouseIds(employee_id);
    refundWarehouseId = propios[0] ?? null;
  }
  // El diario tiene que ser compartido o de esa sucursal: si no, el efectivo sale de una
  // caja que no es la suya.
  await assertJournalsInWarehouse(journal_id, refundWarehouseId);

  const t = await sequelize.transaction();
  try {
    const customer = await Customer.findByPk(id, { transaction: t, lock: true });
    if (!customer) { const e = new Error("Cliente no encontrado"); e.status = 404; throw e; }

    // Solo se devuelve en efectivo lo que esta sucursal puede explicar en su arqueo: lo
    // compartido más lo que ella misma acreditó. El crédito de otra sucursal no sale de esta
    // caja.
    const available = await creditAvailable(id, refundWarehouseId, t);
    if (refundAmt > available + 0.001)
      { const e = new Error(`Crédito insuficiente. Disponible: ${available.toFixed(2)}`); e.status = 400; throw e; }

    const journal = await PaymentJournal.findByPk(journal_id, {
      include: [{ model: Currency, attributes: ['id', 'exchange_rate'], required: false }],
      transaction: t,
    });
    if (!journal) { const e = new Error("Diario no encontrado"); e.status = 404; throw e; }

    const rate       = parseFloat(journal.Currency?.exchange_rate || 1);
    const currencyId = journal.currency_id || null;

    const [cat] = await ExpenseCategory.findOrCreate({
      where:    { name: "Devolución de Crédito" },
      defaults: { name: "Devolución de Crédito", active: true },
      transaction: t,
    });

    await Expense.create({
      description:        `Devolución de crédito — ${customer.name}`,
      amount:             refundAmt,
      rate,
      category_id:        cat.id,
      payment_journal_id: journal_id,
      // Por qué método de la cuenta sale (uno que pague).
      payment_method:     await resolveMethod(journal_id, payment_method, "out", { transaction: t }),
      currency_id:        currencyId,
      employee_id:        employee_id || null,
      warehouse_id:       refundWarehouseId,
      // `reference_date` viene del formulario como 'YYYY-MM-DD'. Con `new Date()` a secas JS
      // lo lee como medianoche UTC y el egreso quedaba fechado el día anterior —y este caso
      // fallaba en todos los entornos, no solo en Vercel, porque no depende de la TZ del
      // proceso sino del propio parseo del string.
      date:               toLocalDate(reference_date),
      notes:              notes?.trim() || null,
      status:             'activo',
    }, { transaction: t });

    await addCreditMovement({
      customer_id:  id,
      warehouse_id: refundWarehouseId,
      amount:       -refundAmt,
      reason:       'reembolso_efectivo',
      employee_id:  employee_id || null,
      company_id:   customer.company_id || null,
    }, t);

    await t.commit();
    const updated = await Customer.findByPk(id);
    return { data: updated };
  } catch (err) {
    await t.rollback();
    throw err;
  }
}

module.exports = { getAll, getOne, getCustomerPurchases, createCustomer, updateCustomer, deleteCustomer, adjustCredit, creditRefund };
