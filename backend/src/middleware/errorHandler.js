const logger = require("./logger");

/**
 * Centralized error handling middleware.
 * Catches all errors forwarded via next(err) and returns consistent JSON responses.
 */
const errorHandler = (err, req, res, next) => {
  // Log the error with context
  logger.error(`${req.method} ${req.path} — ${err.message}`, { stack: err.stack });

  // Sequelize unique constraint
  if (err.name === "SequelizeUniqueConstraintError") {
    const field = err.errors?.[0]?.path || "campo";
    return res.status(400).json({ ok: false, message: `Ya existe un registro con ese ${field}` });
  }

  // Sequelize validation
  if (err.name === "SequelizeValidationError") {
    const msg = err.errors.map((e) => e.message).join(", ");
    return res.status(400).json({ ok: false, message: msg });
  }

  // JWT errors
  if (err.name === "JsonWebTokenError" || err.name === "TokenExpiredError") {
    return res.status(401).json({ ok: false, message: "Token inválido o expirado" });
  }

  // Business logic errors (thrown manually)
  // Un error con status 4xx propio (el `bad()` de updateSale, por ejemplo) también es un rechazo
  // de negocio: sin esto salía 500 "Error interno del servidor" y escondía el motivo.
  const status = Number(err.status);
  if (err.isOperational || (status >= 400 && status < 500)) {
    return res.status(status || 400).json({ ok: false, message: err.message });
  }

  // Known 4xx patterns from existing controllers. createSale lanza Error sin status; la misma
  // lista que usa controllers/sales.js, porque las rondas de mesa (services/tables.js) llaman
  // a createSale y caen aquí. El 17-12-2026 un combo sin ingredientes salía como 500.
  if (/insuficiente|no encontrad|requerid|inválid|inactiv|no pertenece|depósito|insumo|variantes|ingredientes/i.test(err.message)) {
    return res.status(400).json({ ok: false, message: err.message });
  }

  // Unknown / server error
  const isDev = process.env.NODE_ENV !== "production";
  res.status(500).json({
    ok: false,
    message: isDev ? err.message : "Error interno del servidor",
    ...(isDev && { stack: err.stack }),
  });
};

module.exports = errorHandler;
