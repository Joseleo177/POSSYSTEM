require("dotenv").config();
require("pg"); // Required for Vercel to bundle pg with Sequelize
require("./config/envValidator"); // Joi env validation
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const path = require("path");
const rateLimit = require("express-rate-limit");
const logger = require("./middleware/logger");
const errorHandler = require("./middleware/errorHandler");
const auditLog = require("./middleware/auditLog");
const { PostgresStore } = require("./middleware/postgresStore");

const app = express();
const PORT = process.env.PORT || 4000;

app.set('trust proxy', 1);

// ── Cabeceras de seguridad ────────────────────────────────────
// El frontend vive en otro origen y carga las fotos de /uploads (o de Supabase): con el
// crossOriginResourcePolicy 'same-origin' por defecto el navegador las bloquearía.
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));

// ── CORS ─────────────────────────────────────────────────────
const allowedOrigins = process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(",").map(s => s.trim()).filter(Boolean)
    : ["*"];
const corsOptions = {
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) return cb(null, true);
    cb(new Error("CORS: origen no permitido"));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Sucursales"],
  // Sin esto el navegador guarda la respuesta del preflight solo 5 s, así que casi cada
  // fetch iba precedido de un OPTIONS: el doble de invocaciones en Vercel y ~150 ms más por
  // consulta. Chrome no respeta más de 2 h; Firefox acepta hasta 24 h.
  maxAge: 7200,
};
app.use(cors(corsOptions));
app.options("*", cors(corsOptions));

// ── Rate limiting ─────────────────────────────────────────────
// Las cajas de un local pegan contra el backend de su propia red y ahí el tope de intentos
// estorba: un turno entero son miles de requests desde una sola IP.
//
// Los rangos van anclados al inicio a propósito. Con `includes` la comprobación miraba la
// dirección entera, así que cualquier IP pública que contuviera la secuencia se daba por
// LAN y quedaba exenta del límite de login: "85.110.4.7" contiene "10.", y "2001:db8::1234"
// contiene "::1". Eso dejaba la fuerza bruta contra /auth/login sin tope desde fuera.
const LAN_IPV4 = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/;

const isLanIp = (req) => {
  const raw = req.ip || req.connection?.remoteAddress || "";
  if (raw === "::1") return true;                              // loopback IPv6
  const ip = raw.startsWith("::ffff:") ? raw.slice(7) : raw;   // IPv4 mapeada a IPv6
  return LAN_IPV4.test(ip);
};

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,   // 15 min
  max: parseInt(process.env.RATE_LIMIT_MAX || "20000", 10), // 20,000 req / 15min
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Demasiadas solicitudes. Intenta en 15 minutos." },
  skip: isLanIp,
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,   // 15 min
  limit: 50,                    // 50 intentos / 15min
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Demasiados intentos de inicio de sesión. Intenta en 15 minutos." },
  skip: isLanIp,
  // Store compartido: en Vercel la memoria de cada instancia no sirve para frenar la fuerza
  // bruta repartida entre lambdas (ver middleware/postgresStore.js).
  store: new PostgresStore("login:"),
  // Un tropiezo de la base no debe dejar la caja sin poder entrar: si el store falla, se deja
  // pasar la petición (el login de todos modos consulta la base y fallaría por su cuenta).
  passOnStoreError: true,
});

const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,   // 15 min
  limit: 100,                   // 100 renovaciones / 15min
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Demasiadas solicitudes. Intenta en 15 minutos." },
  skip: isLanIp,
  store: new PostgresStore("refresh:"),
  passOnStoreError: true,
});

// Sirve archivos estáticos (imágenes) antes del rate limiter para no agotar las peticiones
app.use("/uploads", express.static(path.join(__dirname, "../uploads")));

app.use(globalLimiter);

// ── Body parsing + logging ────────────────────────────────────
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.use((req, _res, next) => {
  logger.info(`${req.method} ${req.path}`);
  next();
});
// app.use("/uploads", express.static(path.join(__dirname, "../uploads"))); // Movido arriba

// ── Audit log (mutations) ─────────────────────────────────────
app.use(auditLog);

// ── Public routes ─────────────────────────────────────────────
app.use("/api/auth/login", loginLimiter);   // strict limiter on login
app.use("/api/auth/refresh", refreshLimiter); // las renovaciones también van por el store compartido
app.use("/api/auth", require("./routes/auth"));

// Catálogo público: se accede por token, sin sesión. Lleva su propio rate limit y
// resuelve el company_id desde el token (ver services/publicCatalogService.js).
app.use("/api/public/catalog", require("./routes/publicCatalog").publicRouter);
// QR de la mesa: el cliente ve cómo va su pedido y pide la cuenta (por el código de la mesa).
app.use("/api/public/mesa", require("./routes/publicMesa"));

// ── Protected routes ──────────────────────────────────────────
const { auth, permit } = require("./middleware/auth");

app.use("/api/products", auth, require("./routes/products"));
app.use("/api/sales", auth, require("./routes/sales"));
app.use("/api/sales", auth, require("./routes/returns"));   // devoluciones
app.use("/api/categories", auth, require("./routes/categories"));
app.use("/api/customers", auth, require("./routes/customers"));
app.use("/api/dashboard", auth, require("./routes/dashboard"));
app.use("/api/employees", require("./routes/employees"));        // auth+permit dentro
app.use("/api/currencies", require("./routes/currencies"));       // auth+permit dentro
app.use("/api/settings", require("./routes/settings"));         // auth+permit dentro
app.use("/api/payment-journals", require("./routes/paymentJournals"));  // auth dentro
app.use("/api/purchases", require("./routes/purchases"));        // auth dentro
app.use("/api/purchase-payments", require("./routes/purchasePayments")); // auth dentro
app.use("/api/warehouses", require("./routes/warehouses"));       // auth dentro
app.use("/api/banks", require("./routes/banks"));            // auth+permit dentro
app.use("/api/payments", require("./routes/payments"));         // auth dentro
app.use("/api/series", require("./routes/series"));           // auth+permit dentro
app.use("/api/reports", require("./routes/reports"));          // auth dentro
app.use("/api/iva-declarations", require("./routes/ivaDeclarations"));  // auth dentro
app.use("/api/cash-sessions", require("./routes/cashSessions"));     // auth dentro
app.use("/api/expenses", require("./routes/expenses"));          // auth dentro
app.use("/api/companies", require("./routes/companies"));         // auth+superuser dentro
app.use("/api/quotations", require("./routes/quotations"));        // auth dentro
app.use("/api/promotions", require("./routes/promotions"));        // auth dentro
app.use("/api/credit-notes", require("./routes/creditNotes"));       // auth dentro
app.use("/api/incomes", require("./routes/incomes"));            // auth dentro
app.use("/api/cash-advances", require("./routes/cashAdvances"));       // auth+permit dentro
app.use("/api/cashea", require("./routes/cashea"));             // auth+permit dentro
app.use("/api/bank-reconciliations", require("./routes/bankReconciliation")); // auth+permit dentro
app.use("/api/factory", require("./routes/factory"));             // auth+permit+módulo dentro
app.use("/api/kitchen", require("./routes/kitchen"));             // auth+permit+módulo dentro
app.use("/api/commissions", require("./routes/commissions"));         // auth+permit+módulo dentro
app.use("/api/tips", require("./routes/tips"));                // auth+permit+módulo dentro
app.use("/api/nomina", require("./routes/nomina"));              // auth+permit+módulo dentro
app.use("/api/cobranza", require("./routes/cobranza"));            // auth+permit+módulo dentro
app.use("/api/agenda", require("./routes/agenda"));              // auth+módulo dentro; permisos en el servicio
app.use("/api/tables", require("./routes/tables"));              // auth+permit+módulo dentro
app.use("/api/addons", require("./routes/addons"));              // auth+permit+módulo dentro
app.use("/api/recipes", require("./routes/recipes"));             // auth+permit+módulo dentro
app.use("/api/production", require("./routes/production"));          // auth+permit+módulo dentro
app.use("/api/backup", require("./routes/backup"));             // auth+config dentro
app.use("/api/catalog-link", require("./routes/publicCatalog").adminRouter); // auth+config dentro
app.use("/api/catalog-banners", require("./routes/catalogBanners"));       // auth+config dentro
app.use("/api/catalog-checkout", require("./routes/catalogCheckout"));      // auth+config dentro
app.use("/api/payment-reports", require("./routes/paymentReports"));       // auth+permit dentro
app.use("/api/web-orders", require("./routes/webOrders"));            // auth+permit+módulo dentro
app.use("/api/benefit-tags", require("./routes/benefitTags"));          // auth dentro
app.use("/api/product-attributes", require("./routes/productAttributes"));   // auth dentro
app.use("/api/huellas", require("./routes/huellas"));             // auth dentro; "¿cambió algo?" de la caja
app.use("/api/asistente", require("./routes/asistente"));         // auth+permit dentro; módulo en el servicio
app.use("/api/cruces", require("./routes/cruces"));               // cruce de cuentas con proveedores; auth+permit dentro

app.use("/api/events", require("./routes/events"));             // SSE stream

// ── Health check ──────────────────────────────────────────────
app.get("/health", async (req, res) => {
  try {
    const { sequelize } = require("./models");
    await sequelize.authenticate();
    res.json({ ok: true, service: "pos-backend", db: "connected", uptime: process.uptime() });
  } catch {
    res.status(503).json({ ok: false, service: "pos-backend", db: "disconnected" });
  }
});

// ¿Puede el servidor atender una venta? La caja lo pregunta cada pocos segundos mientras
// trabaja sin conexión, y también cuando una petición le falla con un 5xx o tarda demasiado.
//
// Prueba la base y no solo el servidor: el 24-09-2026 internet funcionaba y Vercel respondía,
// pero Supabase estaba congelado, y cada venta quedaba colgada esperando. Con la base caída
// esto responde 503 en 3 segundos como mucho y la caja pasa a vender sin conexión.
// Es un SELECT 1: no lee ninguna tabla.
app.get("/api/ping", async (req, res) => {
  let timer;
  try {
    const { sequelize } = require("./models");
    await Promise.race([
      sequelize.query("SELECT 1"),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 3000); }),
    ]);
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false, message: "La base de datos no responde" });
  } finally {
    clearTimeout(timer);
  }
});

// ── 404 ───────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ ok: false, message: "Ruta no encontrada" }));

// ── Centralized error handler ─────────────────────────────────
app.use(errorHandler);

// ── Start ─────────────────────────────────────────────────────
// Las pruebas (tests/dinero) cargan la app y la escuchan en un puerto propio: SIN_PUERTO evita
// que además ocupe el 4000.
if (process.env.NODE_ENV !== "production" && process.env.SIN_PUERTO !== "1") {
  app.listen(PORT, "0.0.0.0", () => {
    logger.info(`✅  Backend POS corriendo en http://0.0.0.0:${PORT}`);
  });
}

module.exports = app;