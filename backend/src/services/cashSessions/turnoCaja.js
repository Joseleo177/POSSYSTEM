const { CashSession, Setting, Warehouse, Sale, Payment, Sequelize } = require("../../models");
const { Op } = Sequelize;

// Turno de caja exigido para facturar y cobrar.
//
// El arqueo de un turno cuenta lo que su cajero facturó y cobró ENTRE la apertura y el cierre
// (ver getSessionSummary / closeSession). Un cobro registrado sin turno abierto no cae en
// ningún cierre: el dinero entró, pero ninguna gaveta lo reclama. Pasó en producción el
// 04-12-2026: la cajera cerró su turno en una ventana y siguió vendiendo en otra pestaña que
// aún lo creía abierto; tres cobros por Bs. 38.610,87 quedaron fuera de todo cierre. Y en los
// 30 días anteriores hubo 171 cobros así en cuatro empresas, casi todos de administradores
// cobrando desde Contabilidad. La caja ya pedía turno antes de facturar, pero solo miraba lo
// que sabía al cargar la página: la regla tiene que vivir aquí, que es el único que sabe si el
// turno sigue abierto.
//
// Vale para TODOS, administrador incluido (decisión del usuario, 04-12-2026): quien cobra abre
// su turno —desde la barra superior, en cualquier pantalla— y ese dinero entra en su cierre.
//
// Ajuste por empresa (`caja_exige_turno`): sin la clave, encendido. La empresa que no trabaja
// con turnos lo apaga en Configuración → Punto de venta.
//
// No pasan por aquí, a propósito: la venta sin conexión (el cobro ya ocurrió en el mostrador y
// se fecha a su hora real), las cuentas en espera (mesas, QR, agenda), la cobranza de ruta, el
// cruce de cuentas, Cashea y los pagos reportados desde el catálogo. Llaman al servicio, no a
// estas rutas.

const SETTING_KEY = "caja_exige_turno";

const rechazo = (message, sinTurno) =>
  Object.assign(new Error(message), { status: 409, isOperational: true, code: "TURNO_CERRADO", sin_turno: sinTurno });

async function exigeTurno(companyId) {
  if (!companyId) return false;
  const row = await Setting.findOne({ where: { key: SETTING_KEY, company_id: companyId }, attributes: ["value"] });
  return row?.value !== "false";
}

// Sucursales de la lista donde esta persona NO tiene turno abierto, con su nombre.
async function sucursalesSinTurno(employeeId, warehouseIds) {
  const ids = [...new Set((warehouseIds || []).map(n => parseInt(n, 10)).filter(Number.isInteger))];
  if (!employeeId || !ids.length) return [];
  const abiertos = await CashSession.findAll({
    where: { employee_id: employeeId, warehouse_id: ids, status: "open" },
    attributes: ["warehouse_id"],
  });
  const conTurno = new Set(abiertos.map(s => s.warehouse_id));
  const faltan = ids.filter(id => !conTurno.has(id));
  if (!faltan.length) return [];
  const rows = await Warehouse.findAll({ where: { id: faltan }, attributes: ["id", "name"] });
  return faltan.map(id => ({ id, name: rows.find(w => w.id === id)?.name || `Sucursal ${id}` }));
}

const nombres = (lista) => lista.map(w => w.name).join(", ");

// Lo que la pantalla necesita saber ANTES de cobrar, para bloquear sin esperar al rechazo:
// GET /cash-sessions/turno-cobro.
async function estadoTurno(req, warehouseIds) {
  const companyId = req?.company_id ?? req?.employee?.company_id ?? null;
  if (req?.is_superuser || !(await exigeTurno(companyId))) return { exige: false, sin_turno: [] };
  return { exige: true, sin_turno: await sucursalesSinTurno(req?.employee?.id, warehouseIds) };
}

async function exigir(req, warehouseIds, accion) {
  if (req?.is_superuser || !req?.employee?.id) return;
  const estado = await estadoTurno(req, warehouseIds);
  if (!estado.exige || !estado.sin_turno.length) return;
  throw rechazo(
    `No tienes turno de caja abierto en ${nombres(estado.sin_turno)}. Abre la caja para ${accion}: lo que entra sin turno no aparece en ningún cierre.`,
    estado.sin_turno
  );
}

// ── Lo que llaman las rutas ──────────────────────────────────────────────────────────────
// El reintento de algo que YA entró (misma clave de idempotencia) no se revisa: la caja perdió
// la respuesta y reenvía, y el servicio le devuelve lo ya registrado. Rechazarlo porque el
// turno se cerró en el medio dejaría a la caja sin el ticket de una venta que sí existe.

// POST /sales: la venta nueva que se factura. La cuenta en espera (hold) no: no es dinero.
async function revisarVentaNueva(req, body) {
  if (!body || body.hold) return;
  if (body.idempotency_key && await Sale.findOne({ where: { idempotency_key: body.idempotency_key }, attributes: ["id"] })) return;
  await exigir(req, [body.warehouse_id], "facturar");
}

// PATCH /sales/:id con status 'borrador': la cuenta en espera que se pasa a cobrar.
async function revisarCobroDeEspera(req, saleId, body) {
  if (body?.status !== "borrador") return;
  const sale = await Sale.findByPk(saleId, { attributes: ["id", "status", "warehouse_id"] });
  if (sale?.status !== "espera") return;
  await exigir(req, [sale.warehouse_id], "facturar");
}

// POST /sales/:id/credit: entregar a crédito numera la factura.
async function revisarCredito(req, saleId) {
  const sale = await Sale.findByPk(saleId, { attributes: ["id", "status", "warehouse_id"] });
  if (!sale || !["borrador", "espera"].includes(sale.status)) return;
  await exigir(req, [sale.warehouse_id], "facturar");
}

// POST /payments: el cobro de una factura (simple o combinado, con su sufijo -0, -1…).
async function revisarCobro(req, body) {
  const key = body?.idempotency_key;
  if (key) {
    const combinado = Array.isArray(body.pay_parts) && body.pay_parts.length > 1;
    const where = combinado ? { idempotency_key: { [Op.like]: `${key}-%` } } : { idempotency_key: key };
    if (await Payment.findOne({ where, attributes: ["id"] })) return;
  }
  const sale = body?.sale_id ? await Sale.findByPk(body.sale_id, { attributes: ["id", "warehouse_id"] }) : null;
  if (!sale) return; // el servicio responde "Factura no encontrada"
  await exigir(req, [sale.warehouse_id], "cobrar");
}

// POST /payments/bulk: un monto contra varias facturas, quizá de varias sucursales.
async function revisarCobroConjunto(req, body) {
  const key = body?.idempotency_key;
  if (key && await Payment.findOne({ where: { idempotency_key: { [Op.like]: `${key}-%` } }, attributes: ["id"] })) return;
  const ids = [...new Set((body?.sale_ids || []).map(n => parseInt(n, 10)).filter(Number.isInteger))];
  if (!ids.length) return;
  const ventas = await Sale.findAll({ where: { id: ids }, attributes: ["warehouse_id"] });
  await exigir(req, ventas.map(v => v.warehouse_id), "cobrar");
}

// El cuerpo del rechazo: la pantalla necesita el código y en qué sucursales falta el turno.
function cuerpoRechazo(err) {
  if (err?.code !== "TURNO_CERRADO") return {};
  return { code: err.code, sin_turno: err.sin_turno || [] };
}

module.exports = {
  SETTING_KEY,
  estadoTurno,
  revisarVentaNueva,
  revisarCobroDeEspera,
  revisarCredito,
  revisarCobro,
  revisarCobroConjunto,
  cuerpoRechazo,
};
