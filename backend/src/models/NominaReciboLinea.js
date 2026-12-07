'use strict';
const { Model } = require('sequelize');

// Una línea del recibo de nómina. Suman: sueldo, bono, comision, propina. Restan: adelanto,
// prestamo (apuntan a nomina_anticipos), compra (apunta a la venta que saldó) y descuento.
module.exports = (sequelize, DataTypes) => {
  class NominaReciboLinea extends Model {
    static associate(models) {
      if (models.NominaRecibo) NominaReciboLinea.belongsTo(models.NominaRecibo, { foreignKey: 'recibo_id', as: 'Recibo' });
      if (models.NominaAnticipo) NominaReciboLinea.belongsTo(models.NominaAnticipo, { foreignKey: 'anticipo_id', as: 'Anticipo' });
      if (models.Sale) NominaReciboLinea.belongsTo(models.Sale, { foreignKey: 'sale_id', as: 'Venta' });
    }
  }
  NominaReciboLinea.init({
    id:          { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    company_id:  { type: DataTypes.INTEGER, allowNull: true },
    recibo_id:   { type: DataTypes.INTEGER, allowNull: false },
    tipo:        { type: DataTypes.STRING(12), allowNull: false },
    descripcion: { type: DataTypes.STRING(200), allowNull: true },
    // Siempre positivo, en moneda base: el tipo dice si suma o resta.
    monto:       { type: DataTypes.DECIMAL(14, 5), allowNull: false },
    anticipo_id: { type: DataTypes.INTEGER, allowNull: true },
    sale_id:     { type: DataTypes.INTEGER, allowNull: true },
  }, {
    sequelize,
    tableName: 'nomina_recibo_lineas',
    modelName: 'NominaReciboLinea',
    timestamps: false,
  });
  return NominaReciboLinea;
};
