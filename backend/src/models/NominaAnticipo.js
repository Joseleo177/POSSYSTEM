'use strict';
const { Model } = require('sequelize');

// Adelanto o préstamo a una persona de la nómina (migración 20261207100000-nomina). Sale como
// egreso (expense_id) y se descuenta en los recibos (nomina_recibo_lineas.anticipo_id). Lo que
// falta por descontar es monto − lo descontado en recibos vivos.
module.exports = (sequelize, DataTypes) => {
  class NominaAnticipo extends Model {
    static associate(models) {
      if (models.Seller) NominaAnticipo.belongsTo(models.Seller, { foreignKey: 'seller_id', as: 'Persona' });
      if (models.Expense) NominaAnticipo.belongsTo(models.Expense, { foreignKey: 'expense_id', as: 'Egreso' });
    }
  }
  NominaAnticipo.init({
    id:          { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    company_id:  { type: DataTypes.INTEGER, allowNull: true },
    seller_id:   { type: DataTypes.INTEGER, allowNull: false },
    tipo:        { type: DataTypes.STRING(10), allowNull: false },   // 'adelanto' | 'prestamo'
    // En moneda base.
    monto:       { type: DataTypes.DECIMAL(14, 5), allowNull: false },
    // Préstamos: lo que se sugiere descontar en cada pago (se cambia al pagar).
    cuota:       { type: DataTypes.DECIMAL(14, 5), allowNull: true },
    fecha:       { type: DataTypes.DATEONLY, allowNull: false },
    expense_id:  { type: DataTypes.INTEGER, allowNull: true },
    notas:       { type: DataTypes.STRING(300), allowNull: true },
    estado:      { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'activo' },
    employee_id: { type: DataTypes.INTEGER, allowNull: true },
    anulado_por: { type: DataTypes.INTEGER, allowNull: true },
    anulado_at:  { type: DataTypes.DATE, allowNull: true },
    created_at:  { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  }, {
    sequelize,
    tableName: 'nomina_anticipos',
    modelName: 'NominaAnticipo',
    timestamps: false,
  });
  return NominaAnticipo;
};
