'use strict';
const { Model } = require('sequelize');

// Pago del período a una persona (migración 20261207100000-nomina). Sus líneas dicen de dónde sale
// el neto; el dinero sale por el egreso de expense_id (nulo si el neto fue 0: todo se cruzó).
// Anularlo, o anular su egreso en Contabilidad, deshace el recibo completo.
module.exports = (sequelize, DataTypes) => {
  class NominaRecibo extends Model {
    static associate(models) {
      if (models.Seller) NominaRecibo.belongsTo(models.Seller, { foreignKey: 'seller_id', as: 'Persona' });
      if (models.Expense) NominaRecibo.belongsTo(models.Expense, { foreignKey: 'expense_id', as: 'Egreso' });
      if (models.Warehouse) NominaRecibo.belongsTo(models.Warehouse, { foreignKey: 'warehouse_id', as: 'Sucursal' });
      if (models.NominaReciboLinea) NominaRecibo.hasMany(models.NominaReciboLinea, { foreignKey: 'recibo_id', as: 'Lineas' });
    }
  }
  NominaRecibo.init({
    id:           { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    company_id:   { type: DataTypes.INTEGER, allowNull: true },
    seller_id:    { type: DataTypes.INTEGER, allowNull: false },
    period_from:  { type: DataTypes.DATEONLY, allowNull: true },
    period_to:    { type: DataTypes.DATEONLY, allowNull: true },
    paid_at:      { type: DataTypes.DATEONLY, allowNull: false },
    // En moneda base.
    ingresos:     { type: DataTypes.DECIMAL(14, 5), allowNull: false, defaultValue: 0 },
    descuentos:   { type: DataTypes.DECIMAL(14, 5), allowNull: false, defaultValue: 0 },
    neto:         { type: DataTypes.DECIMAL(14, 5), allowNull: false, defaultValue: 0 },
    expense_id:   { type: DataTypes.INTEGER, allowNull: true },
    warehouse_id: { type: DataTypes.INTEGER, allowNull: true },
    estado:       { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'activo' },
    notas:        { type: DataTypes.STRING(300), allowNull: true },
    employee_id:  { type: DataTypes.INTEGER, allowNull: true },
    anulado_por:  { type: DataTypes.INTEGER, allowNull: true },
    anulado_at:   { type: DataTypes.DATE, allowNull: true },
    created_at:   { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  }, {
    sequelize,
    tableName: 'nomina_recibos',
    modelName: 'NominaRecibo',
    timestamps: false,
  });
  return NominaRecibo;
};
