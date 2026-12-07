'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class Company extends Model {
    static associate(models) {
      // Definir asociaciones aquí si es necesario
    }
  }
  Company.init({
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(200), allowNull: false },
    tax_id: { type: DataTypes.STRING(50), allowNull: true },
    address: { type: DataTypes.TEXT, allowNull: true },
    phone: { type: DataTypes.STRING(20), allowNull: true },
    email: { type: DataTypes.STRING(150), allowNull: true },
    active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    logo_url: { type: DataTypes.STRING(255), allowNull: true },
    plan_name: { type: DataTypes.STRING(50), allowNull: false, defaultValue: 'Básico' },
    subscription_status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'Demo' },
    expires_at: { type: DataTypes.DATE, allowNull: true },
    max_users: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 5 },
    // Extra que solo el superusuario enciende por empresa (ver Gestión de Empresas). No es
    // un ajuste de la propia empresa: aunque configure tema, banners y slug, el catálogo no
    // responde en público mientras esto siga en false (ver resolveCompanyId en
    // publicCatalogService).
    catalog_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Módulo Fábrica (láminas y órdenes de fabricación). Igual que la vitrina: lo enciende
    // el superusuario para la empresa que lo contrata.
    fabrica_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Pantalla de cocina para restaurantes (ver routes/kitchen.js). Mismo criterio: un extra
    // que el superusuario enciende.
    cocina_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Pedidos del catálogo con delivery y pago reportado (ver services/catalogCheckout.js). Un
    // extra más, y solo tiene sentido con el catálogo encendido.
    pedidos_web_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Comisiones por vendedor (ver services/commissions): vendedores sin usuario, el vendedor
    // en cada venta y su liquidación. Extra que enciende el superusuario.
    comisiones_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Propinas por mesonero o pozo (migración 20261121120000-propinas). Extra, apagado.
    propinas_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Nómina básica (migración 20261207100000-nomina): sueldo, horario referencial, adelantos,
    // préstamos y el pago del período. Extra, apagado.
    nomina_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Cobranza por sectores: cobradores de calle que abonan y dejan mercancía a crédito.
    cobranza_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Agenda de citas (barberías, consultorios, autolavados; ver services/agenda). Extra que
    // enciende el superusuario.
    citas_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Extra: catálogo PDF al mayor (ver migración 20261118110000-catalogo-pdf).
    catalogo_pdf_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Vende al mayor: precio al mayor y mínimo por sucursal, clientes mayoristas (12-11-2026).
    mayor_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // La vitrina aparece en Google: entra al sitemap y su cabecera no lleva noindex. Encendido
    // por defecto (el catálogo ya es público); lo apaga el superusuario a quien no lo quiera.
    seo_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    // Factura con IVA (ver services/fiscal/iva.js): alícuota por producto, desglose en el papel
    // y Libro de ventas. Lo enciende el superusuario a la empresa que lo necesita.
    iva_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Módulo Farmacia: principio activo, equivalentes en caja, venta fraccionada por caja/unidad
    // y control de récipes/psicotrópicos con foto. Extra que enciende el superusuario.
    farmacia_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Formato de comprobante habitual: 'ticket' (58/80mm), 'carta' (Hoja Carta/PDF), 'digital' (Solo digital/Sin impresora).
    print_format: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'ticket' },
    // Módulo Máquina Fiscal (The Factory HKA / NXUS Bridge). Extra que enciende el superusuario.
    fiscal_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Asistente con IA (ver services/asistente). Extra cobrado en dos niveles con la misma
    // función: 'basico' y 'full' solo cambian el tope de preguntas al mes. asistente_limite lo
    // pisa por empresa; NULL = el tope del nivel.
    asistente_enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    asistente_plan: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'basico' },
    asistente_limite: { type: DataTypes.INTEGER, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updated_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW }
  }, {
    sequelize,
    tableName: 'companies',
    modelName: 'Company',
    timestamps: false
  });
  return Company;
};
