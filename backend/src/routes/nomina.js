const router = require("express").Router();
const { auth, permit } = require("../middleware/auth");
const svc = require("../services/nomina");

// Nómina básica: un extra que el superusuario enciende por empresa (companies.nomina_enabled).
// Sin él, ninguna ruta responde aunque el rol tenga los permisos.
const moduloActivo = async (req, res, next) => {
  try {
    if (!(await svc.nominaActiva(req.company_id))) {
      return res.status(403).json({ ok: false, message: "La nómina no está activa para esta empresa" });
    }
    next();
  } catch (err) { next(err); }
};

router.use(auth, moduloActivo);

const enviar = (fn) => async (req, res, next) => {
  try { res.json({ ok: true, ...(await fn(req)) }); }
  catch (err) {
    if (err.isOperational) return res.status(err.status || 400).json({ ok: false, message: err.message });
    next(err);
  }
};

// Personal: la ficha con sueldo y horario. Ver el sueldo es de nomina.view.
router.get("/personal", permit("nomina.view", "nomina.manage"), enviar(async (req) =>
  ({ data: await svc.listarPersonal({ all: req.query.all === "1" }) })));
router.post("/personal", permit("nomina.manage"), enviar(async (req) => ({ data: await svc.guardarPersona(null, req.body) })));
router.put("/personal/:id", permit("nomina.manage"), enviar(async (req) => ({ data: await svc.guardarPersona(parseInt(req.params.id), req.body) })));
router.post("/personal/:id/ficha-cliente", permit("nomina.manage"), enviar(async (req) => ({ data: await svc.fichaCliente(parseInt(req.params.id)) })));
// Usuarios de la empresa, para enlazar la persona con el suyo (opcional) y tomar su nombre y
// teléfono. El superusuario no es personal de la tienda.
router.get("/usuarios", permit("nomina.manage"), enviar(async () => {
  const { Employee } = require("../models");
  const filas = await Employee.findAll({
    where: { active: true, is_superuser: false },
    attributes: ["id", "full_name", "username", "phone"], order: [["full_name", "ASC"]],
  });
  return { data: filas.map(e => e.toJSON()) };
}));

// A quién hay que pagarle y lo que se sugiere en cada pago.
router.get("/resumen", permit("nomina.view"), enviar(async (req) => svc.resumen(req)));
router.get("/personal/:id/prepago", permit("nomina.pay"), enviar(async (req) => ({ data: await svc.prepago(parseInt(req.params.id), req) })));

// Recibos.
router.get("/recibos", permit("nomina.view"), enviar(async (req) => ({ data: await svc.listarRecibos(req.query) })));
router.get("/recibos/:id", permit("nomina.view"), enviar(async (req) => ({ data: await svc.detalleRecibo(req.params.id) })));
router.post("/recibos", permit("nomina.pay"), enviar(async (req) => ({ data: await svc.crearRecibo(req.body, req) })));
router.post("/recibos/:id/anular", permit("nomina.pay"), enviar(async (req) => ({ data: await svc.anularRecibo(req.params.id, req) })));

// Adelantos y préstamos.
router.get("/anticipos", permit("nomina.view"), enviar(async (req) => ({
  data: await svc.anticipos({ sellerId: parseInt(req.query.seller_id) || null, soloPendientes: req.query.pendientes === "1" }),
})));
router.post("/anticipos", permit("nomina.pay"), enviar(async (req) => ({ data: await svc.crearAnticipo(req.body, req) })));
router.post("/anticipos/:id/anular", permit("nomina.pay"), enviar(async (req) => ({ data: await svc.anularAnticipo(req.params.id, req) })));

module.exports = router;
