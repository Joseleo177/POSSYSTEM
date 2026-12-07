'use strict';
const { Model } = require('sequelize');

// Vendedor que gana comisión (ver migración 20261105100000-comisiones). No es un usuario: en la
// joyería que lo pidió, 8 de sus 10 vendedores no entran al sistema. employee_id lo enlaza a uno
// si lo tiene. `code` es el número corto que se teclea en la caja ("01", "07").
module.exports = (sequelize, DataTypes) => {
  class Seller extends Model {
    static associate(models) {
      // Su ficha de cliente (Nómina): lo que compra a crédito se cruza con su pago. Declarada para
      // que utils/tenantRefs valide que el cliente es de la misma empresa.
      if (models.Customer) Seller.belongsTo(models.Customer, { foreignKey: 'customer_id', as: 'FichaCliente' });
      // Su usuario del sistema, si tiene. Declarada para que tenantRefs valide que es de la empresa.
      if (models.Employee) Seller.belongsTo(models.Employee, { foreignKey: 'employee_id', as: 'Usuario' });
    }
  }
  Seller.init({
    id:             { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    // La llena el hook de empresa al crear (models/index.js); en la base es NOT NULL.
    company_id:     { type: DataTypes.INTEGER, allowNull: true },
    code:           { type: DataTypes.STRING(10), allowNull: false },
    name:           { type: DataTypes.STRING(120), allowNull: false },
    doc_id:         { type: DataTypes.STRING(20), allowNull: true },
    phone:          { type: DataTypes.STRING(30), allowNull: true },
    commission_pct: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 0 },
    // Sucursal donde trabaja. Nula = vende en todas. Solo ordena la lista de la caja.
    warehouse_id:   { type: DataTypes.INTEGER, allowNull: true },
    employee_id:    { type: DataTypes.INTEGER, allowNull: true },
    active:         { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    // Nómina (migración 20261207100000-nomina). Sin el extra no se usan.
    en_nomina:      { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    cargo:          { type: DataTypes.STRING(80), allowNull: true },
    fecha_ingreso:  { type: DataTypes.DATEONLY, allowNull: true },
    // Sueldo de UN período (semana, quincena o mes según frecuencia), en moneda base.
    sueldo:         { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    frecuencia:     { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'quincenal' },
    // Solo referencial: { lun: { desde: "08:00", hasta: "17:00" }, ... }; el día que no está, libre.
    horario:        { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    customer_id:    { type: DataTypes.INTEGER, allowNull: true },
    created_at:     { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  }, {
    sequelize,
    tableName: 'sellers',
    modelName: 'Seller',
    timestamps: false,
  });
  return Seller;
};
