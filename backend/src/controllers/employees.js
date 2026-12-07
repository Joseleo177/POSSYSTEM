const bcrypt = require("bcryptjs");
const { Employee, Role, EmployeeWarehouse, Warehouse, Sequelize } = require("../models");
const { isAdmin, employeeWarehouseIds } = require("../middleware/auth");
const { MODULES, ALL_KEYS } = require("../config/permissions");
const { invalidateEmployee, invalidateAllEmployees } = require("../utils/loginEvents");
const { problemasClave } = require("../utils/passwordPolicy");

const { Op } = Sequelize;

const safeEmp = (e) => {
  const data = e.toJSON ? e.toJSON() : { ...e };
  data.has_approval_pin = !!data.approval_pin_hash;
  delete data.password_hash;
  delete data.approval_pin_hash;
  return data;
};

// Un rol con `all` es administrador: manda sobre toda la empresa, no sobre una sucursal.
// Quien gestiona usuarios sin ser admin no puede crear ni ascender a uno —sería darse a sí
// mismo, por interpuesta persona, el acceso que no tiene.
const roleIsAdmin = (role) => !!role?.permissions?.all;

// Empleados que comparten al menos un almacén con quien consulta.
async function colleaguesOf(req) {
  const mine = await employeeWarehouseIds(req.employee?.id);
  if (!mine.length) return [];
  const rows = await EmployeeWarehouse.findAll({
    where: { warehouse_id: { [Op.in]: mine } },
    attributes: ['employee_id'],
    raw: true,
  });
  return [...new Set(rows.map(r => r.employee_id))];
}

// Guarda para editar/eliminar: el objetivo tiene que estar en la sucursal de quien opera y
// no puede ser administrador. Devuelve el empleado o null si no se puede tocar.
async function targetEditable(req, id) {
  const employee = await Employee.findByPk(id, { include: [{ model: Role, attributes: ['permissions'] }] });
  if (!employee) return { error: { status: 404, message: "Empleado no encontrado" } };
  if (isAdmin(req)) return { employee };

  if (roleIsAdmin(employee.Role)) {
    return { error: { status: 403, message: "No puedes gestionar usuarios administradores" } };
  }
  const allowed = await colleaguesOf(req);
  if (!allowed.includes(employee.id)) {
    return { error: { status: 403, message: "Ese usuario no pertenece a tu sucursal" } };
  }
  return { employee };
}

// GET /api/employees
const getAll = async (req, res) => {
  try {
    const where = {};
    // Fuera del admin, la lista se limita a la propia sucursal y deja fuera a los
    // administradores: no son "personal de la sucursal" y no se pueden gestionar desde aquí.
    if (!isAdmin(req)) {
      where.id = { [Op.in]: await colleaguesOf(req) };
    }

    const employees = await Employee.findAll({
      where,
      attributes: { exclude: ['password_hash'] },
      include: [
        { model: Role, attributes: ['id', 'name', 'label', 'permissions'] },
        { model: Warehouse, attributes: ['id', 'name'], through: { attributes: [] } },
      ],
      order: [['full_name', 'ASC']]
    });

    const data = employees
      .map(e => {
        const emp = e.toJSON();
        emp.has_approval_pin = !!emp.approval_pin_hash;
        delete emp.approval_pin_hash;
        emp.role_id    = emp.Role?.id    ?? emp.role_id;
        emp.role_name  = emp.Role?.name  ?? null;
        emp.role_label = emp.Role?.label ?? null;
        emp.is_admin   = roleIsAdmin(emp.Role);
        emp.warehouses = emp.Warehouses ?? [];
        delete emp.Role;
        delete emp.Warehouses;
        return emp;
      })
      .filter(emp => isAdmin(req) || !emp.is_admin);

    // Intentos rechazados de los últimos 30 días: es la señal que se pinta en la lista. Una
    // sola consulta agrupada sobre el índice (company_id, created_at).
    if (req.company_id && data.length) {
      const { sequelize } = require("../models");
      const rows = await sequelize.query(
        `SELECT employee_id, COUNT(*)::int AS failed, MAX(created_at) AS last_failed_at
           FROM login_events
          WHERE company_id = :cid AND result <> 'ok' AND employee_id IS NOT NULL
            AND created_at > NOW() - INTERVAL '30 days'
          GROUP BY employee_id`,
        { replacements: { cid: req.company_id }, type: sequelize.QueryTypes.SELECT }
      );
      const byEmp = new Map(rows.map(r => [r.employee_id, r]));
      for (const emp of data) {
        emp.failed_logins_30d   = byEmp.get(emp.id)?.failed ?? 0;
        emp.last_failed_login_at = byEmp.get(emp.id)?.last_failed_at ?? null;
      }
    }

    res.json({ ok: true, data });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: "Error al obtener empleados" });
  }
};

// GET /api/employees/permissions — catálogo de módulos y acciones.
// La pantalla de Roles se dibuja con esto: agregar un permiso al catálogo lo hace aparecer
// en la interfaz sin tocar el frontend.
//
// Fábrica y Cocina solo se ofrecen a la empresa que tiene el módulo: en las demás serían
// casillas que no abren nada.
const getPermissionCatalog = async (req, res) => {
  let fabrica = false, cocina = false, pedidosWeb = false, comisiones = false, citas = false, cobranza = false, propinas = false, farmacia = false, asistente = false, nomina = false;
  try {
    if (req.company_id) {
      const { Company } = require("../models");
      const c = await Company.findByPk(req.company_id, { attributes: ['fabrica_enabled', 'cocina_enabled', 'pedidos_web_enabled', 'comisiones_enabled', 'citas_enabled', 'cobranza_enabled', 'propinas_enabled', 'farmacia_enabled', 'asistente_enabled', 'nomina_enabled'] });
      asistente = !!c?.asistente_enabled;
      nomina = !!c?.nomina_enabled;
      propinas = !!c?.propinas_enabled;
      fabrica = !!c?.fabrica_enabled;
      cocina = !!c?.cocina_enabled;
      pedidosWeb = !!c?.pedidos_web_enabled;
      comisiones = !!c?.comisiones_enabled;
      citas = !!c?.citas_enabled;
      cobranza = !!c?.cobranza_enabled;
      farmacia = !!c?.farmacia_enabled;
    }
  } catch { /* sin la empresa, el catálogo sale sin los módulos extra */ }
  const data = MODULES
    .filter(m => (m.key !== 'factory' || fabrica) && (!['kitchen', 'tables', 'production'].includes(m.key) || cocina) && (m.key !== 'commissions' || comisiones) && (m.key !== 'tips' || propinas) && (m.key !== 'nomina' || nomina) && (m.key !== 'agenda' || citas) && (m.key !== 'cobranza' || cobranza) && (m.key !== 'pharmacy' || farmacia) && (m.key !== 'assistant' || asistente))
    // Confirmar pagos reportados es del extra de pedidos web: sin él la casilla no abriría nada.
    .map(m => (m.key === 'accounting' && !pedidosWeb ? { ...m, actions: m.actions.filter(a => a.key !== 'confirm') } : m));
  res.json({ ok: true, data });
};

// GET /api/employees/roles
const getRoles = async (req, res) => {
  try {
    const roles = await Role.findAll({
      attributes: ['id', 'name', 'label', 'permissions'],
      order: [['id', 'ASC']]
    });
    // El rol de administrador no se ofrece a quien no lo es: si no aparece en la lista,
    // tampoco aparece en el selector del alta.
    const data = isAdmin(req) ? roles : roles.filter(r => !roleIsAdmin(r));
    res.json({ ok: true, data });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Error al obtener roles" });
  }
};

// Asigna los almacenes de un empleado. Para quien no es admin, los suyos mandan: un usuario
// creado desde una sucursal nace en esa sucursal, sin pasar por un formulario que podría
// apuntar a otra.
async function syncWarehouses(req, employeeId, warehouseIds) {
  let ids;
  if (isAdmin(req)) {
    ids = (warehouseIds || []).map(Number).filter(Number.isInteger);
  } else {
    const mine = await employeeWarehouseIds(req.employee?.id);
    ids = Array.isArray(warehouseIds) && warehouseIds.length
      // Aun eligiendo, solo puede repartir entre los almacenes que él mismo tiene.
      ? warehouseIds.map(Number).filter(w => mine.includes(w))
      : mine;
  }
  if (!ids.length) return;

  await EmployeeWarehouse.destroy({ where: { employee_id: employeeId } });
  for (const warehouse_id of ids) {
    await EmployeeWarehouse.create({ employee_id: employeeId, warehouse_id });
  }
}

// POST /api/employees
const create = async (req, res) => {
  try {
    const { username, password, full_name, email, phone, role_id, warehouse_ids, approval_pin } = req.body;
    if (!username || !password || !full_name || !role_id)
      return res.status(400).json({ ok: false, message: "username, password, full_name y role_id son requeridos" });
    const problemas = problemasClave(password, { username });
    if (problemas.length)
      return res.status(400).json({ ok: false, message: `La contraseña no es segura: ${problemas[0].toLowerCase()}`, problemas });
    const pinClean = String(approval_pin || "").trim();
    if (pinClean && !/^\d{4,6}$/.test(pinClean))
      return res.status(400).json({ ok: false, message: "El PIN de autorización debe tener entre 4 y 6 dígitos" });
    if (pinClean) {
      const others = await Employee.findAll({ where: { approval_pin_hash: { [Op.ne]: null } }, attributes: ["id", "approval_pin_hash"] });
      for (const o of others) {
        if (await bcrypt.compare(pinClean, o.approval_pin_hash)) {
          return res.status(409).json({ ok: false, message: "Ese PIN ya está asignado a otro usuario; elige otro" });
        }
      }
    }

    const role = await Role.findByPk(role_id);
    if (!role) return res.status(400).json({ ok: false, message: "Rol no encontrado" });
    if (!isAdmin(req) && roleIsAdmin(role)) {
      return res.status(403).json({ ok: false, message: "No puedes crear usuarios administradores" });
    }
    // Sin almacén propio no hay sucursal a la que casar al nuevo usuario.
    if (!isAdmin(req) && !(await employeeWarehouseIds(req.employee?.id)).length) {
      return res.status(403).json({ ok: false, message: "No tienes ningún almacén asignado para crear usuarios" });
    }

    const hash = await bcrypt.hash(password, 10);
    const pinHash = pinClean ? await bcrypt.hash(pinClean, 10) : null;
    const employee = await Employee.create({
      username,
      password_hash: hash,
      approval_pin_hash: pinHash,
      full_name,
      email: email || null,
      phone: phone || null,
      role_id
    });

    await syncWarehouses(req, employee.id, warehouse_ids);

    res.status(201).json({ ok: true, data: safeEmp(employee) });
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError')
      return res.status(409).json({ ok: false, message: "El username o email ya existe" });
    if (err.isOperational && err.status) return res.status(err.status).json({ ok: false, message: err.message });
    console.error(err);
    res.status(500).json({ ok: false, message: "Error al crear empleado" });
  }
};

// PUT /api/employees/:id
const update = async (req, res) => {
  try {
    const { full_name, email, phone, role_id, active, password, warehouse_ids, approval_pin, clear_approval_pin } = req.body;

    if (req.employee.id === parseInt(req.params.id) && !req.employee.permissions?.all)
      return res.status(403).json({ ok: false, message: "No puedes editar tu propio perfil de esta forma" });

    const { employee, error } = await targetEditable(req, req.params.id);
    if (error) return res.status(error.status).json({ ok: false, message: error.message });

    if (role_id) {
      const role = await Role.findByPk(role_id);
      if (!role) return res.status(400).json({ ok: false, message: "Rol no encontrado" });
      if (!isAdmin(req) && roleIsAdmin(role)) {
        return res.status(403).json({ ok: false, message: "No puedes asignar el rol de administrador" });
      }
    }

    const updates = { full_name, email: email || null, phone: phone || null, role_id, active: active ?? true };

    if (password) {
      const problemas = problemasClave(password, { username: employee.username });
      if (problemas.length)
        return res.status(400).json({ ok: false, message: `La contraseña no es segura: ${problemas[0].toLowerCase()}`, problemas });
      updates.password_hash = await bcrypt.hash(password, 10);
      // Una contraseña que cumple la regla apaga el aviso de cambiarla (ver utils/passwordPolicy.js).
      updates.must_change_password = false;
      // Y cierra las sesiones abiertas de esa persona: quien tuviera la clave vieja sale.
      updates.token_version = Number(employee.token_version ?? 0) + 1;
    }
    if (clear_approval_pin) {
      updates.approval_pin_hash = null;
    } else if (approval_pin !== undefined && String(approval_pin).trim() !== "") {
      const pinClean = String(approval_pin).trim();
      if (!/^\d{4,6}$/.test(pinClean))
        return res.status(400).json({ ok: false, message: "El PIN de autorización debe tener entre 4 y 6 dígitos" });
      const others = await Employee.findAll({
        where: { id: { [Op.ne]: employee.id }, approval_pin_hash: { [Op.ne]: null } },
        attributes: ["id", "approval_pin_hash"],
      });
      for (const o of others) {
        if (await bcrypt.compare(pinClean, o.approval_pin_hash)) {
          return res.status(409).json({ ok: false, message: "Ese PIN ya está asignado a otro usuario; elige otro" });
        }
      }
      updates.approval_pin_hash = await bcrypt.hash(pinClean, 10);
    }

    await employee.update(updates);
    // Si se acaba de inactivar, su próxima request ya no espera los 30 s de la caché.
    invalidateEmployee(employee.id);
    if (warehouse_ids !== undefined) await syncWarehouses(req, employee.id, warehouse_ids);

    res.json({ ok: true, data: safeEmp(employee) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: "Error al actualizar empleado" });
  }
};

// DELETE /api/employees/:id
const remove = async (req, res) => {
  try {
    if (req.employee.id === parseInt(req.params.id))
      return res.status(400).json({ ok: false, message: "No puedes eliminarte a ti mismo" });

    const { employee, error } = await targetEditable(req, req.params.id);
    if (error) return res.status(error.status).json({ ok: false, message: error.message });

    await employee.destroy();
    invalidateEmployee(employee.id);
    res.json({ ok: true, message: "Empleado eliminado" });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Error al eliminar empleado" });
  }
};

// GET /api/employees/:id/access — últimos accesos e intentos de un empleado.
// Mismo alcance que editarlo: un encargado ve el historial de su sucursal y nunca el de un
// administrador.
const getAccess = async (req, res) => {
  try {
    const { employee, error } = await targetEditable(req, req.params.id);
    if (error) return res.status(error.status).json({ ok: false, message: error.message });

    const { sequelize } = require("../models");
    const events = await sequelize.query(
      `SELECT id, kind, result, ip, user_agent, created_at
         FROM login_events
        WHERE employee_id = :id
        ORDER BY created_at DESC
        LIMIT 100`,
      { replacements: { id: employee.id }, type: sequelize.QueryTypes.SELECT }
    );
    res.json({ ok: true, data: {
      last_login_at: employee.last_login_at,
      last_seen_at:  employee.last_seen_at,
      active:        employee.active,
      events,
    } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: "Error al obtener los accesos" });
  }
};

// PUT /api/employees/roles/:id
const updateRole = async (req, res) => {
  try {
    const role = await Role.findByPk(req.params.id);
    if (!role) return res.status(404).json({ ok: false, message: "Rol no encontrado" });

    const { label, permissions } = req.body;
    if (role.name === "admin")
      return res.status(400).json({ ok: false, message: "No se puede modificar el rol admin" });

    const updates = {};
    if (label) updates.label = label;
    if (permissions) {
      // Se guardan solo las claves del catálogo: una clave inventada quedaría muerta en la
      // base y nadie sabría por qué ese permiso no hace nada.
      const limpio = {};
      for (const [k, v] of Object.entries(permissions)) {
        if (v && ALL_KEYS.includes(k)) limpio[k] = true;
      }
      updates.permissions = limpio;
    }

    await role.update(updates);
    // Los permisos se leen al día en cada petición (con caché de 30 s): que los de este rol
    // cambien ya, no cuando venza la caché de cada uno.
    invalidateAllEmployees();
    res.json({ ok: true, data: role });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: "Error al actualizar el rol" });
  }
};

// PUT /api/employees/:id/permissions — excepciones de una persona sobre su rol.
// Llega { overrides: { "sales.discount": true, "sales.void": false } }: solo lo que difiere del
// rol (true da, false quita). Mismo criterio que editar un rol: lo hace el admin, porque es
// repartir llaves; un encargado con employees.edit podría dárselas por interpuesta persona.
const updatePermissions = async (req, res) => {
  try {
    const employee = await Employee.findByPk(req.params.id, { include: [{ model: Role, attributes: ['permissions', 'label'] }] });
    if (!employee) return res.status(404).json({ ok: false, message: "Empleado no encontrado" });
    if (roleIsAdmin(employee.Role)) {
      return res.status(400).json({ ok: false, message: "Un administrador ya tiene todos los permisos" });
    }
    const overrides = {};
    for (const [k, v] of Object.entries(req.body?.overrides || {})) {
      if (ALL_KEYS.includes(k) && typeof v === 'boolean') overrides[k] = v;
    }
    await employee.update({ permission_overrides: overrides });
    invalidateEmployee(employee.id);
    res.json({ ok: true, data: { id: employee.id, permission_overrides: overrides } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, message: "Error al guardar los permisos" });
  }
};

module.exports = { getAll, getRoles, create, update, remove, updateRole, getPermissionCatalog, getAccess, updatePermissions };