const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { Company, Employee, Role, Currency, ExpenseCategory, IncomeCategory, PaymentMethod, PaymentJournal, sequelize } = require("../models");
const models = require("../models");
const { runWithoutTenant } = require("../utils/tenantStorage");
const { invalidateCompanyStatus } = require("../utils/companyStatusCache");
const { invalidarIva } = require("../services/fiscal/iva");
const { DEFAULT_EXPENSE_CATEGORIES, DEFAULT_INCOME_CATEGORIES } = require("../config/defaultCategories");
const { DEFAULT_PAYMENT_METHODS, DEFAULT_CASH_JOURNAL } = require("../config/defaultPaymentMethods");

// La contraseña del dueño, escrita o generada, sigue la regla de toda la plataforma.
const { problemasClave, esClaveDebil } = require("../utils/passwordPolicy");

/**
 * La suscripción vence al FINAL del día elegido.
 *
 * El formulario manda "YYYY-MM-DD" y `expires_at` es timestamptz: guardado tal cual, el
 * navegador/Node lo interpreta como medianoche UTC, que en Caracas (-4) es las 20:00 del
 * día ANTERIOR. Una empresa con "Vence: 17/9" dejaba de trabajar la tarde del 16.
 */
function normalizeExpiry(value) {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value).trim());
  if (!m) return value; // ya viene con hora (ISO completo): se respeta
  return new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59, 999);
}

// Asistente con IA: nivel ('basico' | 'full') y tope propio (vacío = el del nivel). Lo que no
// viene en el body se conserva (`actual`), igual que los demás extras.
function camposAsistente(body, actual = {}) {
  const { asistente_enabled, asistente_plan, asistente_limite } = body;
  const out = {
    asistente_enabled: asistente_enabled === undefined ? !!actual.asistente_enabled : !!asistente_enabled,
    asistente_plan: ['basico', 'full'].includes(asistente_plan) ? asistente_plan : (actual.asistente_plan || 'basico'),
  };
  if (asistente_limite !== undefined) {
    const n = parseInt(asistente_limite, 10);
    out.asistente_limite = asistente_limite === null || asistente_limite === '' || !Number.isInteger(n) || n < 0 ? null : n;
  }
  return out;
}

// GET /api/companies
const getAll = async (req, res) => {
  try {
    if (!req.is_superuser) {
      return res.status(403).json({ ok: false, message: "Acceso denegado" });
    }
    const companies = await Company.findAll({
      order: [['id', 'ASC']]
    });
    res.json({ ok: true, companies });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: "Error al obtener empresas" });
  }
};

// POST /api/companies
const create = async (req, res) => {
  try {
    if (!req.is_superuser) return res.status(403).json({ ok: false, message: "Acceso denegado" });

    const { name, tax_id, address, phone, email, plan_name, subscription_status, expires_at, max_users, catalog_enabled, fabrica_enabled, cocina_enabled, pedidos_web_enabled, seo_enabled, comisiones_enabled, propinas_enabled, nomina_enabled, citas_enabled, cobranza_enabled, iva_enabled, catalogo_pdf_enabled, mayor_enabled, farmacia_enabled, print_format, fiscal_enabled, admin_username, admin_password } = req.body;
    if (!name) return res.status(400).json({ ok: false, message: "Nombre es requerido" });

    const wantedUser = admin_username?.trim() || null;
    const wantedPass = admin_password?.trim() || null;

    // Las credenciales se validan ANTES de tocar la base: si fallaran a mitad del alta, la
    // empresa quedaría creada y sin administrador con quien entrar.
    if (wantedPass) {
      const problemas = problemasClave(wantedPass, { username: wantedUser });
      if (problemas.length)
        return res.status(400).json({ ok: false, message: `La contraseña no es segura: ${problemas[0].toLowerCase()}`, problemas });
    }
    if (wantedUser && !/^[a-zA-Z0-9._-]{3,100}$/.test(wantedUser)) {
      return res.status(400).json({ ok: false, message: "El usuario admite entre 3 y 100 caracteres: letras, números, punto, guion y guion bajo" });
    }
    // employees.username es único en TODA la instalación, no por empresa: sin esta
    // comprobación, repetir "admin" reventaba al final del alta.
    if (wantedUser) {
      const taken = await runWithoutTenant(() => Employee.findOne({ where: { username: wantedUser }, attributes: ['id'] }));
      if (taken) return res.status(409).json({ ok: false, message: `El usuario "${wantedUser}" ya está en uso` });
    }

    // New trial default if not specified
    const expDate = normalizeExpiry(expires_at) || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 days trial

    // 12 caracteres hexadecimales al azar. Pueden salir sin letras o sin números, así que se
    // repite hasta que cumpla la regla (utils/passwordPolicy.js): el dueño no debe arrancar
    // con el aviso de cambiarla.
    let rawPassword = wantedPass;
    while (!rawPassword || esClaveDebil(rawPassword, { username: wantedUser })) rawPassword = crypto.randomBytes(6).toString('hex');
    const password_hash = await bcrypt.hash(rawPassword, 10);

    // Empresa, monedas y administrador nacen juntos o no nace ninguno: una empresa a medias
    // —creada pero sin usuario— solo se puede arreglar a mano en la base.
    //
    // Es una operación de plataforma: todo lo de abajo pertenece a la empresa NUEVA, no a la del
    // superusuario. Sin runWithoutTenant, utils/tenantRefs.js rechazaba el role_id del
    // administrador ("no pertenece a esta empresa") y el alta respondía 500 desde el 20-11-2026.
    // Cada registro lleva su company_id explícito, así que no depende del hook que lo estampa.
    const { company, username } = await runWithoutTenant(() => sequelize.transaction(async (transaction) => {
      const company = await Company.create({
        name, tax_id, address, phone, email,
        plan_name: plan_name || 'Básico',
        subscription_status: subscription_status || 'Demo',
        expires_at: expDate,
        max_users: max_users || 5,
        catalog_enabled: !!catalog_enabled,
        fabrica_enabled: !!fabrica_enabled,
        cocina_enabled: !!cocina_enabled,
        // Sin catálogo no hay dónde pedir: el extra se apaga con él.
        pedidos_web_enabled: !!pedidos_web_enabled && !!catalog_enabled,
        comisiones_enabled: !!comisiones_enabled,
        propinas_enabled: !!propinas_enabled,
        nomina_enabled: !!nomina_enabled,
        cobranza_enabled: !!cobranza_enabled,
        citas_enabled: !!citas_enabled,
        iva_enabled: !!iva_enabled,
        catalogo_pdf_enabled: !!catalogo_pdf_enabled,
        mayor_enabled: !!mayor_enabled,
        farmacia_enabled: !!farmacia_enabled,
        print_format: print_format || 'ticket',
        fiscal_enabled: !!fiscal_enabled,
        seo_enabled: seo_enabled !== false,
        ...camposAsistente(req.body),
      }, { transaction });

      // Los roles son de cada empresa: la nueva recibe su copia de las plantillas (los roles
      // sin empresa). El bypass hace falta para leerlas —el filtro de tenant las ocultaría
      // detrás de la empresa del superusuario— y el `company_id` va explícito por lo mismo.
      const plantillas = await runWithoutTenant(() =>
        Role.findAll({ where: { company_id: null }, order: [['id', 'ASC']], transaction })
      );
      // El Mesonero solo tiene sentido en un restaurante: se copia si la empresa nace con él
      // (o al encenderlo después, ver asegurarRolMesonero).
      const semillas = plantillas.length
        ? plantillas.filter(t => t.name !== ROL_MESONERO || !!cocina_enabled).map(t => ({ name: t.name, label: t.label, permissions: t.permissions }))
        : [{ name: 'admin', label: 'Administrador', permissions: { all: true } }];
      const roles = await Role.bulkCreate(
        semillas.map(r => ({ ...r, company_id: company.id })),
        { transaction, returning: true }
      );
      const adminRole = roles.find(r => r.permissions?.all)
        || await Role.create({ name: 'admin', label: 'Administrador', permissions: { all: true }, company_id: company.id }, { transaction });
      const roleId = adminRole.id;

      // Seed default currencies for this specific company
      await Currency.bulkCreate([
        { code: 'USD', name: 'Dólar Americano', symbol: 'Ref.', exchange_rate: 1.0, is_base: true, active: true, company_id: company.id },
        { code: 'VES', name: 'Bolívar Venezolano', symbol: 'Bs.', exchange_rate: 36.0, is_base: false, is_local: true, active: true, company_id: company.id }
      ], { transaction });

      // La revisión del pedido antes de facturar nace encendida en las empresas nuevas: no
      // tienen una costumbre que romper. Las que ya existían no tienen la clave y siguen con
      // el flujo de siempre hasta que la enciendan en Configuración → Punto de venta.
      await models.Setting.create(
        { key: 'pos_review_checkout', value: 'true', company_id: company.id },
        { transaction }
      );

      // Sin categorías, la empresa nace sin poder mover dinero: `expenses.category_id` e
      // `incomes.category_id` son NOT NULL, así que el desplegable salía vacío y no se podía
      // guardar ni un gasto hasta que alguien las escribiera a mano en la base.
      //
      // El `company_id` va explícito, igual que en las monedas: el hook de tenant solo
      // completa el que falta, y aquí quien crea es el superusuario —le pondría su propia
      // empresa, no la que se está dando de alta—.
      await ExpenseCategory.bulkCreate(
        DEFAULT_EXPENSE_CATEGORIES.map((name) => ({ name, active: true, company_id: company.id })),
        { transaction }
      );
      await IncomeCategory.bulkCreate(
        DEFAULT_INCOME_CATEGORIES.map((name) => ({ name, active: true, company_id: company.id })),
        { transaction }
      );

      // Métodos de pago y caja. Sin un diario de tipo 'efectivo' la empresa nace sin poder
      // abrir turno —openSession lo exige y el modal de apertura solo lista esos—, así que
      // no podría cobrar ni una venta. El `code` del método viaja al `type` del diario y se
      // compara como cadena literal, de ahí que se siembren y no se escriban a mano.
      await PaymentMethod.bulkCreate(
        DEFAULT_PAYMENT_METHODS.map((m) => ({ ...m, active: true, company_id: company.id })),
        { transaction }
      );
      await PaymentJournal.create(
        { ...DEFAULT_CASH_JOURNAL, active: true, company_id: company.id },
        { transaction }
      );

      const username = wantedUser || `admin_${company.id}`;

      await Employee.create({
        username,
        password_hash,
        full_name: `Administrador - ${company.name}`,
        email: email || `admin@empresa${company.id}.local`,
        phone: phone || null,
        role_id: roleId,
        company_id: company.id,
        is_superuser: false,
        active: true
      }, { transaction });

      return { company, username };
    }));

    if (company.citas_enabled) await asegurarRolProfesional(company.id);
    if (company.farmacia_enabled) await asegurarRolFarmaceutico(company.id);

    const responseCompany = company.toJSON();
    responseCompany.default_credentials = { username, password: rawPassword };

    res.status(201).json({ ok: true, company: responseCompany });
  } catch (err) {
    console.error(err);
    // Carrera con otro alta simultánea: el índice único es la última palabra.
    if (err.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ ok: false, message: "Ese usuario ya está en uso" });
    }
    res.status(500).json({ ok: false, message: "Error al crear empresa" });
  }
};

// PUT /api/companies/:id
// Rol Mesonero (ver migración 20261031120000-comandas): toma pedidos en las mesas y nada más —
// los mesoneros no cobran ni abren caja—. Se copia de la plantilla al encender Restaurante.
const ROL_MESONERO = "waiter";
async function asegurarRolMesonero(companyId) {
  const existe = await runWithoutTenant(() => Role.findOne({ where: { company_id: companyId, name: ROL_MESONERO } }));
  if (existe) return;
  const plantilla = await runWithoutTenant(() => Role.findOne({ where: { company_id: null, name: ROL_MESONERO } }));
  await runWithoutTenant(() => Role.create({
    name: ROL_MESONERO,
    label: plantilla?.label || "Mesonero",
    permissions: plantilla?.permissions || { "tables.view": true, "tables.serve": true },
    company_id: companyId,
  }));
}

// Rol Profesional (agenda de citas): el barbero, el médico. Ve y atiende su propia agenda y nada
// más; si además cobra, se le da sales.create desde Usuarios. No tiene plantilla: se crea al
// encender la agenda.
const ROL_PROFESIONAL = "professional";
async function asegurarRolProfesional(companyId) {
  const existe = await runWithoutTenant(() => Role.findOne({ where: { company_id: companyId, name: ROL_PROFESIONAL } }));
  if (existe) return;
  await runWithoutTenant(() => Role.create({
    name: ROL_PROFESIONAL, label: "Profesional", permissions: { "agenda.own": true }, company_id: companyId,
  }));
}

// Rol Farmacéutico / Regente (módulo Farmacia): supervisa y autoriza con PIN los medicamentos
// controlados y revisa el libro de control de récipes.
const ROL_FARMACEUTICO = "farmaceutico";
async function asegurarRolFarmaceutico(companyId) {
  const existe = await runWithoutTenant(() => Role.findOne({ where: { company_id: companyId, name: ROL_FARMACEUTICO } }));
  if (existe) return;
  await runWithoutTenant(() => Role.create({
    name: ROL_FARMACEUTICO,
    label: "Farmacéutico / Regente",
    permissions: {
      "pharmacy.sell_recipe": true,
      "pharmacy.approve_controlled": true,
      "pharmacy.reports": true,
      "sales.view": true,
      "sales.create": true,
      "products.view": true,
    },
    company_id: companyId,
  }));
}

const update = async (req, res) => {
  try {
    if (!req.is_superuser) return res.status(403).json({ ok: false, message: "Acceso denegado" });
    const { id } = req.params;
    const { name, tax_id, address, phone, email, active, plan_name, subscription_status, expires_at, max_users, catalog_enabled, fabrica_enabled, cocina_enabled, pedidos_web_enabled, seo_enabled, comisiones_enabled, propinas_enabled, nomina_enabled, citas_enabled, cobranza_enabled, iva_enabled, catalogo_pdf_enabled, mayor_enabled, farmacia_enabled, print_format, fiscal_enabled } = req.body;

    const company = await Company.findByPk(id);
    if (!company) return res.status(404).json({ ok: false, message: "Empresa no encontrada" });

    await company.update({
      name, tax_id, address, phone, email, active,
      plan_name, subscription_status, expires_at: normalizeExpiry(expires_at), max_users,
      catalog_enabled: !!catalog_enabled,
      fabrica_enabled: !!fabrica_enabled,
      cocina_enabled: !!cocina_enabled,
      // Sin catálogo no hay dónde pedir: el extra se apaga con él.
      pedidos_web_enabled: !!pedidos_web_enabled && !!catalog_enabled,
      comisiones_enabled: comisiones_enabled === undefined ? company.comisiones_enabled : !!comisiones_enabled,
      propinas_enabled: propinas_enabled === undefined ? company.propinas_enabled : !!propinas_enabled,
      nomina_enabled: nomina_enabled === undefined ? company.nomina_enabled : !!nomina_enabled,
      cobranza_enabled: cobranza_enabled === undefined ? company.cobranza_enabled : !!cobranza_enabled,
      citas_enabled: citas_enabled === undefined ? company.citas_enabled : !!citas_enabled,
      iva_enabled: iva_enabled === undefined ? company.iva_enabled : !!iva_enabled,
      catalogo_pdf_enabled: catalogo_pdf_enabled === undefined ? company.catalogo_pdf_enabled : !!catalogo_pdf_enabled,
      mayor_enabled: mayor_enabled === undefined ? company.mayor_enabled : !!mayor_enabled,
      farmacia_enabled: farmacia_enabled === undefined ? company.farmacia_enabled : !!farmacia_enabled,
      print_format: print_format !== undefined ? print_format : (company.print_format || 'ticket'),
      fiscal_enabled: fiscal_enabled === undefined ? company.fiscal_enabled : !!fiscal_enabled,
      // Sin el campo (un cliente viejo del panel) se conserva lo que había.
      seo_enabled: seo_enabled === undefined ? company.seo_enabled : !!seo_enabled,
      ...camposAsistente(req.body, company),
    });
    if (company.cocina_enabled) await asegurarRolMesonero(company.id);
    if (company.citas_enabled) await asegurarRolProfesional(company.id);
    if (company.farmacia_enabled) await asegurarRolFarmaceutico(company.id);
    // Suspender o reactivar tiene que notarse ya: sin esto, la caché del middleware seguiría
    // dejando pasar (o bloqueando) a esa empresa hasta que venciera el TTL.
    invalidateCompanyStatus(company.id);
    // Las líneas de venta leen el IVA de una caché: encenderlo vale desde la próxima venta.
    invalidarIva(company.id);
    res.json({ ok: true, company });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: "Error al actualizar empresa" });
  }
};

// Orden de borrado: de hijas a padres.
//
// No basta con borrar la empresa y confiar en el ON DELETE CASCADE de company_id: hay 19
// claves foráneas con NO ACTION/RESTRICT entre tablas de la misma empresa (quotations →
// sales, expenses → employees, product_combo_items → products…) y la cascada aborta al
// chocar con cualquiera de ellas. Este orden las respeta; lo que cuelga de una fila
// borrada (sale_items, quotation_items, promotion_products…) cae solo por su propia
// cascada.
const DELETE_ORDER = [
  'Quotation',                                   // bloquea sales, customers, warehouses, employees
  // Fábrica: sus órdenes apuntan a ventas, productos, clientes y almacenes, y las piezas y
  // recetas a productos. Sin borrarlas primero, la empresa no se podía eliminar.
  'FabricationOrderCut', 'FabricationOrderStage', 'FabricationOrderPlan', 'FabricationOrderItem', 'FabricationOrderPiece',
  'FabricationOrder', 'FabricationRecipeItem', 'FabricationRecipe', 'MaterialPiece', 'FabricationStage',
  // Producción de cocina: sus tandas apuntan a almacenes y productos con RESTRICT.
  'ProductionBatchItem', 'ProductionBatch', 'PreparationItem',
  'Expense', 'Income', 'PurchasePayment',        // bloquean employees, currencies, journals y categorías
  'ProductComboItem',                            // RESTRICT sobre products
  'Payment', 'ReturnItem', 'Return',
  'SalePrescription',
  'Sale', 'Purchase',
  'KitchenTicket',                               // sus líneas caen en cascada; antes de sales
  'TableOrder',                                  // pedidos del QR; antes de las mesas
  'DiningTable', 'DiningArea',                   // después de sales (table_id) y antes de warehouses
  'StockTransfer', 'ProductStock', 'ProductLot',
  'CashSessionJournal', 'CashSession', 'StockSession',
  'UserSerie', 'Serie',
  'EmployeeWarehouse', 'Warehouse',
  'Promotion',
  'ProductModifierGroup', 'ModifierOption', 'ModifierGroup', // adicionales: antes de products
  'RecipeSheet',                                 // fichas de Recetas; caería en cascada igual
  'Product', 'Category',
  'Customer',
  'PaymentJournal', 'PaymentMethod', 'Bank',
  'ExpenseCategory', 'IncomeCategory',
  'Currency', 'Setting',
  'Employee',
  'Role',                                        // después de employees, que la referencian
];

// DELETE /api/companies/:id
const remove = async (req, res) => {
  try {
    if (!req.is_superuser) return res.status(403).json({ ok: false, message: "Acceso denegado" });
    const companyId = parseInt(req.params.id, 10);
    if (!Number.isInteger(companyId)) {
      return res.status(400).json({ ok: false, message: "Identificador de empresa inválido" });
    }

    if (companyId === 1) {
      return res.status(400).json({ ok: false, message: "No se puede eliminar la Empresa Principal (#001)" });
    }
    // Nadie borra la empresa desde la que está trabajando: se quedaría sin sesión a mitad.
    if (req.company_id === companyId) {
      return res.status(400).json({ ok: false, message: "No puedes eliminar la empresa desde la que estás conectado" });
    }

    const company = await Company.findByPk(companyId);
    if (!company) return res.status(404).json({ ok: false, message: "Empresa no encontrada" });

    const nombre = company.name;

    // El bypass va aquí y solo aquí: sin él, el filtro de empresa reescribiría cada
    // `where: { company_id }` con la empresa del superusuario y el borrado apuntaría a los
    // datos equivocados.
    await runWithoutTenant(() => sequelize.transaction(async (transaction) => {
      for (const modelName of DELETE_ORDER) {
        if (models[modelName]) {
          await models[modelName].destroy({ where: { company_id: companyId }, transaction });
        }
      }
      await company.destroy({ transaction });
    }));

    invalidateCompanyStatus(companyId);
    res.json({ ok: true, message: `Empresa "${nombre}" y todos sus datos han sido eliminados por completo` });
  } catch (err) {
    // El detalle va al log del servidor, no al cliente: el mensaje de Postgres nombra
    // tablas y restricciones internas.
    console.error("DELETE COMPANY ERROR:", err);
    res.status(500).json({ ok: false, message: "No se pudo eliminar la empresa. Revisa el log del servidor." });
  }
};

module.exports = { getAll, create, update, remove };
