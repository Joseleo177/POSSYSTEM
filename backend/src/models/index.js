'use strict';

const fs = require('fs');
const path = require('path');
const Sequelize = require('sequelize');
const process = require('process');
const basename = path.basename(__filename);
const env = process.env.NODE_ENV || 'development';
const config = require(__dirname + '/../config/config.js')[env];
const db = {};

let sequelize;
if (config.use_env_variable) {
  sequelize = new Sequelize(process.env[config.use_env_variable], config);
} else {
  sequelize = new Sequelize(config.database, config.username, config.password, config);
}

fs
  .readdirSync(__dirname)
  .filter(file => {
    return (
      file.indexOf('.') !== 0 &&
      file !== basename &&
      file.slice(-3) === '.js' &&
      file.indexOf('.test.js') === -1
    );
  })
  .forEach(file => {
    const model = require(path.join(__dirname, file))(sequelize, Sequelize.DataTypes);
    db[model.name] = model;
  });

const { tenantStorage } = require('../utils/tenantStorage');

const tenantModels = [
  'Employee', 'Category', 'Product', 'Bank', 'PaymentMethod', 'Warehouse',
  'Customer', 'PaymentJournal', 'Serie', 'Sale', 'Purchase', 'Payment',
  'CashSession', 'Expense', 'ProductLot', 'PurchasePayment', 'StockTransfer',
  'ExpenseCategory', 'Return', 'ReturnItem', 'Setting', 'Currency',
  'ProductStock', 'EmployeeWarehouse', 'UserSerie', 'ProductComboItem', 'CashSessionJournal',
  'Quotation', 'Promotion', 'Income', 'IncomeCategory',
  'StockSession', 'CatalogBanner', 'BenefitTag', 'CustomerCreditMovement', 'PaymentJournalWarehouse',
  'ProductAttribute', 'ProductAttributeValue', 'Role',
  'BankStatement', 'BankStatementLine', 'BankReconciliationMatch', 'PaymentJournalMethod',
  'MaterialPiece', 'FabricationOrder', 'FabricationOrderPiece', 'FabricationOrderItem',
  'FabricationRecipe', 'FabricationRecipeItem', 'FabricationOrderPlan',
  'FabricationStage', 'FabricationOrderStage', 'FabricationOrderCut',
  'CashAdvance', 'DiningArea', 'DiningTable', 'KitchenTicket',
  'ModifierGroup', 'ModifierOption', 'ProductModifierGroup', 'RecipeSheet',
  'PreparationItem', 'ProductionBatch', 'ProductionBatchItem', 'TableOrder',
  'PaymentReport', 'ProductImage', 'Seller', 'CommissionPayout',
  'CasheaSettlement', 'CurrencyRate', 'CobranzaSector',
  'AgendaResource', 'AgendaHour', 'AgendaBlock', 'AgendaResourceService', 'Appointment', 'AppointmentItem',
  'IvaDeclaration', 'IvaPriceAdjustment',
  'TipPayout', 'TipReassignment',
  'SalePrescription',
  'NominaAnticipo', 'NominaRecibo', 'NominaReciboLinea',
];

const applyTenantFilter = (modelName, options) => {
  const store = tenantStorage.getStore();
  if (store && store.company_id && !store.bypass_tenant && tenantModels.includes(modelName)) {
    if (!options.where) options.where = {};
    options.where.company_id = store.company_id;
  }
};

// NOTE: sequelize global beforeFind does NOT populate options.model in Sequelize v6,
// so the filter must be registered per-model (see below after models are loaded).
sequelize.addHook('beforeUpdate',      (instance, options) => applyTenantFilter(instance.constructor.name, options));
sequelize.addHook('beforeDestroy',     (instance, options) => applyTenantFilter(instance.constructor.name, options));
sequelize.addHook('beforeBulkUpdate',  (options) => {
  // options.model is a class, not undefined, for bulk hooks
  applyTenantFilter(options.model?.name, options);
});
sequelize.addHook('beforeBulkDestroy', (options) => {
  applyTenantFilter(options.model?.name, options);
});


sequelize.addHook('beforeCreate', (instance, options) => {
  const store = tenantStorage.getStore();
  if (store && store.company_id && !store.bypass_tenant && tenantModels.includes(instance.constructor.name)) {
    if (!instance.getDataValue('company_id')) {
      instance.setDataValue('company_id', store.company_id);
    }
    // Ensure company_id is included in the INSERT column list
    if (options.fields && !options.fields.includes('company_id')) {
      options.fields.push('company_id');
    }
  }
});

sequelize.addHook('beforeBulkCreate', (instances, options) => {
  const store = tenantStorage.getStore();
  if (store && store.company_id && !store.bypass_tenant) {
    let patched = false;
    instances.forEach(instance => {
      if (tenantModels.includes(instance.constructor.name) && !instance.getDataValue('company_id')) {
        instance.setDataValue('company_id', store.company_id);
        patched = true;
      }
    });
    // Ensure company_id is included in the INSERT column list
    if (patched && options.fields && !options.fields.includes('company_id')) {
      options.fields.push('company_id');
    }
  }
});

Object.keys(db).forEach(modelName => {
  if (db[modelName].associate) {
    db[modelName].associate(db);
  }
});

// Register per-model beforeFind hooks so `this.name` is available (global beforeFind
// in Sequelize v6 does NOT expose options.model, making tenant filtering impossible).
tenantModels.forEach(modelName => {
  const model = db[modelName];
  if (!model) return;

  const hookFn = function(options) {
    const store = tenantStorage.getStore();
    if (store && store.company_id && !store.bypass_tenant) {
      if (!options.where) options.where = {};
      options.where.company_id = store.company_id;
    }
  };

  model.addHook('beforeFind', hookFn);
  model.addHook('beforeCount', hookFn);
});

// Centralized associations
const { Company, Role, Employee, Category, Product, Bank, PaymentMethod, Currency, PaymentJournal, Warehouse, Customer, Sale, SaleItem, Purchase, PurchaseItem, ProductStock, StockTransfer, StockTransferItem, EmployeeWarehouse, Payment, Serie, SerieRange, UserSerie, ProductComboItem, CashSession, CashSessionJournal, Return, ReturnItem, ProductLot, Expense, ExpenseCategory, PurchasePayment, Setting, Quotation, QuotationItem, Promotion, PromotionProduct, BenefitTag, ProductBenefitTag, CustomerCreditMovement, PaymentJournalWarehouse } = db;

// ── Company Associations ────────────────────────────────────────
if (Company) {
  const tenantModels = [
    Employee, Category, Product, Bank, PaymentMethod, Warehouse,
    Customer, PaymentJournal, Serie, Sale, Purchase, Payment,
    CashSession, Expense, ProductLot, PurchasePayment, StockTransfer,
    ExpenseCategory, Return, ReturnItem, Setting, Currency,
    ProductStock, EmployeeWarehouse, UserSerie, ProductComboItem, CashSessionJournal,
    Quotation, Promotion, CustomerCreditMovement, PaymentJournalWarehouse
  ];
  tenantModels.forEach(model => {
    if (model) {
      model.belongsTo(Company, { foreignKey: 'company_id' });
      Company.hasMany(model, { foreignKey: 'company_id' });
    }
  });
}

if (CustomerCreditMovement && Customer && Warehouse) {
  CustomerCreditMovement.belongsTo(Customer, { foreignKey: 'customer_id' });
  Customer.hasMany(CustomerCreditMovement, { foreignKey: 'customer_id' });
  CustomerCreditMovement.belongsTo(Warehouse, { foreignKey: 'warehouse_id' });
  if (Sale) CustomerCreditMovement.belongsTo(Sale, { foreignKey: 'sale_id' });
  if (Return) CustomerCreditMovement.belongsTo(Return, { foreignKey: 'return_id' });
  if (Employee) CustomerCreditMovement.belongsTo(Employee, { foreignKey: 'employee_id' });
}

if(Return && Sale && Employee && ReturnItem && Product) {
  Return.belongsTo(Sale, { foreignKey: 'sale_id' });
  Sale.hasMany(Return, { foreignKey: 'sale_id' });
  Return.belongsTo(Employee, { foreignKey: 'employee_id' });
  Return.hasMany(ReturnItem, { foreignKey: 'return_id' });
  ReturnItem.belongsTo(Return, { foreignKey: 'return_id' });
  ReturnItem.belongsTo(Product, { foreignKey: 'product_id' });
  ReturnItem.belongsTo(SaleItem, { foreignKey: 'sale_item_id' });
  SaleItem.hasMany(ReturnItem, { foreignKey: 'sale_item_id' });
}

if(Employee && Role) {
  Employee.belongsTo(Role, { foreignKey: 'role_id' });
  Role.hasMany(Employee, { foreignKey: 'role_id' });
}

if(Product && Category) {
  Product.belongsTo(Category, { foreignKey: 'category_id' });
  Category.hasMany(Product, { foreignKey: 'category_id' });
}

if(Product && ProductComboItem) {
  Product.hasMany(ProductComboItem, { as: 'comboItems', foreignKey: 'combo_id' });
  ProductComboItem.belongsTo(Product, { as: 'ingredient', foreignKey: 'product_id' });
}

if(PaymentJournal && Bank && Currency) {
  PaymentJournal.belongsTo(Bank, { foreignKey: 'bank_id' });
  Bank.hasMany(PaymentJournal, { foreignKey: 'bank_id' });
  PaymentJournal.belongsTo(Currency, { foreignKey: 'currency_id' });
  Currency.hasMany(PaymentJournal, { foreignKey: 'currency_id' });
}

if(Sale && Customer && Employee && Currency && PaymentJournal && Warehouse && PaymentMethod && SaleItem && Product) {
  Sale.belongsTo(Customer, { foreignKey: 'customer_id' });
  Customer.hasMany(Sale, { foreignKey: 'customer_id' });
  Sale.belongsTo(Employee, { foreignKey: 'employee_id' });
  Sale.belongsTo(Currency, { foreignKey: 'currency_id' });
  Sale.belongsTo(PaymentJournal, { foreignKey: 'payment_journal_id' });
  Sale.belongsTo(Warehouse, { foreignKey: 'warehouse_id' });
  Sale.belongsTo(Warehouse, { foreignKey: 'requested_warehouse_id', as: 'RequestedWarehouse' });
  Sale.belongsTo(PaymentMethod, { foreignKey: 'payment_method_id' });
  PaymentMethod.hasMany(Sale, { foreignKey: 'payment_method_id' });

  // Inversa necesaria para el summary de diarios de pago
  PaymentJournal.hasMany(Sale, { foreignKey: 'payment_journal_id' });

  Sale.hasMany(SaleItem, { foreignKey: 'sale_id' });
  SaleItem.belongsTo(Sale, { foreignKey: 'sale_id' });
  SaleItem.belongsTo(Product, { foreignKey: 'product_id' });
}

if(Purchase && Customer && Employee && Warehouse && PurchaseItem && Product) {
  Purchase.belongsTo(Customer, { foreignKey: 'supplier_id', as: 'Supplier' });
  Customer.hasMany(Purchase, { foreignKey: 'supplier_id', as: 'SupplierPurchases' });
  Purchase.belongsTo(Employee, { foreignKey: 'employee_id' });
  Purchase.belongsTo(Warehouse, { foreignKey: 'warehouse_id' });

  Purchase.hasMany(PurchaseItem, { foreignKey: 'purchase_id' });
  PurchaseItem.belongsTo(Purchase, { foreignKey: 'purchase_id' });
  PurchaseItem.belongsTo(Product, { foreignKey: 'product_id' });
}

// Otros cargos de la factura del proveedor (flete, servicio): ver models/purchaseCharge.js.
if (Purchase && db.PurchaseCharge) {
  Purchase.hasMany(db.PurchaseCharge, { foreignKey: 'purchase_id', as: 'charges' });
  db.PurchaseCharge.belongsTo(Purchase, { foreignKey: 'purchase_id' });
  if (ExpenseCategory) db.PurchaseCharge.belongsTo(ExpenseCategory, { foreignKey: 'expense_category_id', as: 'category' });
}

if (ProductLot && Product && Warehouse) {
  ProductLot.belongsTo(Product,   { foreignKey: 'product_id' });
  ProductLot.belongsTo(Warehouse, { foreignKey: 'warehouse_id' });
  Product.hasMany(ProductLot,   { foreignKey: 'product_id' });
  Warehouse.hasMany(ProductLot, { foreignKey: 'warehouse_id' });
}

if(Product && Warehouse && ProductStock) {
  Product.belongsToMany(Warehouse, { through: ProductStock, foreignKey: 'product_id' });
  Warehouse.belongsToMany(Product, { through: ProductStock, foreignKey: 'warehouse_id' });
  Product.hasMany(ProductStock, { as: 'stocks', foreignKey: 'product_id' });
  Warehouse.hasMany(ProductStock, { foreignKey: 'warehouse_id' });
  // Inversas necesarias para eager loading desde ProductStock
  ProductStock.belongsTo(Product, { foreignKey: 'product_id' });
  ProductStock.belongsTo(Warehouse, { foreignKey: 'warehouse_id' });
}

if(Employee && Warehouse && EmployeeWarehouse) {
  Employee.belongsToMany(Warehouse, { through: EmployeeWarehouse, foreignKey: 'employee_id' });
  Warehouse.belongsToMany(Employee, { through: EmployeeWarehouse, foreignKey: 'warehouse_id' });
  Employee.hasMany(EmployeeWarehouse, { foreignKey: 'employee_id' });
  Warehouse.hasMany(EmployeeWarehouse, { foreignKey: 'warehouse_id' });
}

if(StockTransfer && Warehouse && Product && Employee) {
  StockTransfer.belongsTo(Warehouse, { as: 'FromWarehouse', foreignKey: 'from_warehouse_id' });
  StockTransfer.belongsTo(Warehouse, { as: 'ToWarehouse', foreignKey: 'to_warehouse_id' });
  StockTransfer.belongsTo(Product, { foreignKey: 'product_id' });
  // `Employee` (sin alias) es quien despacha; el receptor y quien anula van con alias propio.
  StockTransfer.belongsTo(Employee, { foreignKey: 'employee_id' });
  StockTransfer.belongsTo(Employee, { as: 'Receiver',  foreignKey: 'received_by' });
  StockTransfer.belongsTo(Employee, { as: 'Canceller', foreignKey: 'cancelled_by' });
}

if(StockTransfer && StockTransferItem && Product) {
  StockTransfer.hasMany(StockTransferItem, { as: 'items', foreignKey: 'transfer_id', onDelete: 'CASCADE' });
  StockTransferItem.belongsTo(StockTransfer, { foreignKey: 'transfer_id' });
  StockTransferItem.belongsTo(Product,       { foreignKey: 'product_id' });
}

if(Payment && Sale && Customer && Employee && Currency && PaymentJournal) {
  Payment.belongsTo(Sale,           { foreignKey: 'sale_id' });
  Sale.hasMany(Payment,             { foreignKey: 'sale_id' });
  Payment.belongsTo(Customer,       { foreignKey: 'customer_id' });
  Payment.belongsTo(Employee,       { foreignKey: 'employee_id' });
  Payment.belongsTo(Currency,       { foreignKey: 'currency_id' });
  Payment.belongsTo(PaymentJournal, { foreignKey: 'payment_journal_id' });
  PaymentJournal.hasMany(Payment,   { foreignKey: 'payment_journal_id' });
}

if (Serie && SerieRange && Employee && UserSerie) {
  Serie.hasMany(SerieRange, { foreignKey: 'serie_id', onDelete: 'CASCADE' });
  SerieRange.belongsTo(Serie, { foreignKey: 'serie_id' });

  Serie.belongsToMany(Employee, { through: UserSerie, foreignKey: 'serie_id', otherKey: 'user_id' });
  Employee.belongsToMany(Serie, { through: UserSerie, foreignKey: 'user_id', otherKey: 'serie_id' });
}

if (Serie && Warehouse) {
  Serie.belongsTo(Warehouse, { foreignKey: 'warehouse_id' });
  Warehouse.hasMany(Serie,    { foreignKey: 'warehouse_id' });

  Serie.belongsTo(Serie, { as: 'NCSerie', foreignKey: 'nc_serie_id' });
  Serie.hasMany(Serie, { as: 'LinkedSeries', foreignKey: 'nc_serie_id' });
}

if (PaymentJournal && Warehouse) {
  // Cache denormalizada: la primera sucursal asignada (o NULL = todas).
  PaymentJournal.belongsTo(Warehouse, { foreignKey: 'warehouse_id' });
  Warehouse.hasMany(PaymentJournal,   { foreignKey: 'warehouse_id' });
}
if (PaymentJournal && Warehouse && PaymentJournalWarehouse) {
  // Fuente de verdad: a qué sucursales atiende el diario. Sin filas = todas (compartido).
  PaymentJournal.belongsToMany(Warehouse, { through: PaymentJournalWarehouse, as: 'Sucursales', foreignKey: 'journal_id', otherKey: 'warehouse_id' });
  Warehouse.belongsToMany(PaymentJournal, { through: PaymentJournalWarehouse, as: 'DiariosAsignados', foreignKey: 'warehouse_id', otherKey: 'journal_id' });
  PaymentJournal.hasMany(PaymentJournalWarehouse, { foreignKey: 'journal_id' });
  PaymentJournalWarehouse.belongsTo(PaymentJournal, { foreignKey: 'journal_id' });
}

// ── Diario = cuenta, con sus métodos ────────────────────────────────────
const { PaymentJournalMethod } = db;
if (PaymentJournal && PaymentJournalMethod) {
  PaymentJournal.hasMany(PaymentJournalMethod, { as: 'methods', foreignKey: 'journal_id' });
  PaymentJournalMethod.belongsTo(PaymentJournal, { foreignKey: 'journal_id' });
  // El método de cada movimiento lo completan los hooks de utils/journalMethod.js (al final).
}

// ── Relación padre-hijo entre almacenes ─────────────────────────────────
// Un depósito (sells=false) se vincula a su almacén principal / sucursal.
if (Warehouse) {
  Warehouse.belongsTo(Warehouse, { as: 'ParentWarehouse',  foreignKey: 'parent_warehouse_id' });
  Warehouse.hasMany(Warehouse,   { as: 'ChildWarehouses',  foreignKey: 'parent_warehouse_id' });
}

// Mapa de mesas: áreas con sus mesas, y la mesa y el mesonero de cada cuenta.
{
  const { DiningArea, DiningTable } = db;
  if (DiningArea && DiningTable) {
    DiningArea.hasMany(DiningTable, { foreignKey: 'area_id', as: 'tables' });
    DiningTable.belongsTo(DiningArea, { foreignKey: 'area_id', as: 'area' });
    Sale.belongsTo(DiningTable, { foreignKey: 'table_id', as: 'DiningTable' });
    Sale.belongsTo(Employee, { foreignKey: 'waiter_id', as: 'Waiter' });
  }
  const { ModifierGroup, ModifierOption } = db;
  if (ModifierGroup && ModifierOption) {
    ModifierGroup.hasMany(ModifierOption, { foreignKey: 'group_id', as: 'options' });
    ModifierOption.belongsTo(Product, { foreignKey: 'product_id', as: 'product' });
  }
  const { KitchenTicket, KitchenTicketItem } = db;
  if (KitchenTicket && KitchenTicketItem) {
    KitchenTicket.hasMany(KitchenTicketItem, { foreignKey: 'ticket_id', as: 'items' });
  }
  // Vendedor que gana la comisión, aparte del cajero (employee_id) y del mesonero (waiter_id).
  const { Seller } = db;
  if (Seller) Sale.belongsTo(Seller, { foreignKey: 'seller_id', as: 'Seller' });
  // Persona a la que le toca la propina (ver services/tips).
  if (Seller) Sale.belongsTo(Seller, { foreignKey: 'tip_seller_id', as: 'TipSeller' });
}

if (Sale && Serie && SerieRange) {
  Sale.belongsTo(Serie,      { foreignKey: 'serie_id' });
  Sale.belongsTo(SerieRange, { foreignKey: 'serie_range_id' });
}



if (CashSession && Employee && Warehouse && CashSessionJournal && PaymentJournal) {
  CashSession.belongsTo(Employee,  { as: 'employee',  foreignKey: 'employee_id' });
  CashSession.belongsTo(Warehouse, { as: 'warehouse', foreignKey: 'warehouse_id' });
  CashSession.hasMany(CashSessionJournal, { as: 'journals', foreignKey: 'session_id' });
  CashSessionJournal.belongsTo(CashSession,   { foreignKey: 'session_id' });
  CashSessionJournal.belongsTo(PaymentJournal, { as: 'journal', foreignKey: 'journal_id' });
}

if (Expense && ExpenseCategory && PaymentJournal && Employee && Currency) {
  ExpenseCategory.hasMany(Expense, { foreignKey: 'category_id' });
  PaymentJournal.hasMany(Expense, { foreignKey: 'payment_journal_id' });
}

if (Quotation && QuotationItem && Customer && Employee && Warehouse && Currency && Sale) {
  Quotation.hasMany(QuotationItem, { foreignKey: 'quotation_id', as: 'items', onDelete: 'CASCADE' });
  QuotationItem.belongsTo(Quotation, { foreignKey: 'quotation_id' });
  Quotation.belongsTo(Customer,  { foreignKey: 'customer_id' });
  Quotation.belongsTo(Employee,  { foreignKey: 'employee_id' });
  Quotation.belongsTo(Warehouse, { foreignKey: 'warehouse_id' });
  Quotation.belongsTo(Currency,  { foreignKey: 'currency_id' });
  Quotation.belongsTo(Sale,      { foreignKey: 'converted_sale_id', as: 'convertedSale' });
}

if (PurchasePayment && Purchase && PaymentJournal && Currency && Employee) {
  Purchase.hasMany(PurchasePayment, { foreignKey: 'purchase_id' });
  PurchasePayment.belongsTo(Purchase,        { foreignKey: 'purchase_id' });
  PurchasePayment.belongsTo(PaymentJournal,  { foreignKey: 'payment_journal_id' });
  PurchasePayment.belongsTo(Currency,        { foreignKey: 'currency_id' });
  PurchasePayment.belongsTo(Employee,        { foreignKey: 'employee_id' });
  PaymentJournal.hasMany(PurchasePayment,    { foreignKey: 'payment_journal_id' });
}

if (Promotion && PromotionProduct && Product) {
  Promotion.belongsToMany(Product, { through: PromotionProduct, foreignKey: 'promotion_id', otherKey: 'product_id' });
  Product.belongsToMany(Promotion, { through: PromotionProduct, foreignKey: 'product_id',   otherKey: 'promotion_id' });
}

if (BenefitTag && ProductBenefitTag && Product) {
  BenefitTag.belongsToMany(Product, { through: ProductBenefitTag, foreignKey: 'benefit_tag_id', otherKey: 'product_id' });
  Product.belongsToMany(BenefitTag, { through: ProductBenefitTag, foreignKey: 'product_id',      otherKey: 'benefit_tag_id' });
}

// Variantes: el modelo y sus variantes son productos; los atributos y valores, listas por empresa.
const { ProductAttribute, ProductAttributeValue, ProductVariantValue } = db;
if (Product && ProductAttribute && ProductAttributeValue && ProductVariantValue) {
  Product.belongsTo(Product, { as: 'parent', foreignKey: 'parent_id' });
  Product.hasMany(Product, { as: 'variants', foreignKey: 'parent_id' });
  ProductAttribute.hasMany(ProductAttributeValue, { as: 'values', foreignKey: 'attribute_id' });
  ProductAttributeValue.belongsTo(ProductAttribute, { as: 'attribute', foreignKey: 'attribute_id' });
  Product.hasMany(ProductVariantValue, { as: 'variantValues', foreignKey: 'product_id' });
  ProductVariantValue.belongsTo(Product, { foreignKey: 'product_id' });
  ProductVariantValue.belongsTo(ProductAttribute, { as: 'attribute', foreignKey: 'attribute_id' });
  ProductVariantValue.belongsTo(ProductAttributeValue, { as: 'value', foreignKey: 'attribute_value_id' });
}

db.sequelize = sequelize;
db.Sequelize = Sequelize;

// Todo movimiento de dinero guarda su método (ver utils/journalMethod.js).
require('../utils/journalMethod').installMethodHooks(db);

// Toda línea de venta congela la alícuota de IVA de su producto (ver services/fiscal/iva.js).
require('../services/fiscal/iva').installIvaHooks(db);

// Ningún registro guarda ids de otra empresa (ver utils/tenantRefs.js).
require('../utils/tenantRefs').installRefHooks(db, tenantModels);

module.exports = db;
