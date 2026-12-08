const router    = require("express").Router();
const crypto    = require("crypto");
const rateLimit = require("express-rate-limit");
const { Setting, Warehouse } = require("../models");
const { runWithoutTenant } = require("../utils/tenantStorage");
const { auth, permit } = require("../middleware/auth");
const svc = require("../services/publicCatalogService");

// Estas rutas son las únicas del sistema que responden sin token de sesión, así que
// llevan su propio límite: bastante más estricto que el global (20.000/15min), que está
// pensado para cajeros autenticados en LAN, no para internet abierto.
const publicLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Demasiadas solicitudes." },
});

// ── Público (sin autenticación) ───────────────────────────────

// Sitemap para Google. Lo pide la función de Vercel (frontend/api/sitemap.js), que lo guarda
// un día en la CDN: aquí llega pocas veces. Antes de "/:slug" para que no se lea como tienda;
// el guion bajo no es válido en un slug, así que ninguna tienda puede llamarse así.
const sitemapLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Demasiadas solicitudes." },
});

router.get("/_sitemap", sitemapLimiter, async (req, res) => {
  try {
    res.json({ ok: true, data: await svc.sitemapStores() });
  } catch (err) {
    console.error("[public-catalog:sitemap]", err.message);
    res.status(500).json({ ok: false, message: "Error al armar el sitemap" });
  }
});

router.get("/_sitemap/:slug", sitemapLimiter, async (req, res) => {
  try {
    const data = await svc.sitemapStore(req.params.slug);
    if (!data) return res.status(404).json({ ok: false, message: "Catálogo no disponible" });
    res.json({ ok: true, data });
  } catch (err) {
    console.error("[public-catalog:sitemap]", err.message);
    res.status(500).json({ ok: false, message: "Error al armar el sitemap" });
  }
});

router.get("/:slug", publicLimiter, async (req, res) => {
  try {
    const data = await svc.getStore(req.params.slug, { warehouse_id: req.query.warehouse_id });
    // Mismo 404 para tienda inexistente y para catálogo desactivado: no se distingue
    // "no existe" de "existe pero no publica", que es información del comercio.
    if (!data) return res.status(404).json({ ok: false, message: "Catálogo no disponible" });
    res.json({ ok: true, data });
  } catch (err) {
    console.error("[public-catalog]", err.message);
    res.status(500).json({ ok: false, message: "Error al cargar el catálogo" });
  }
});

router.get("/:slug/products", publicLimiter, async (req, res) => {
  try {
    // warehouse_id: la sucursal que eligió el cliente. Define qué existencias ve.
    const { search, category_id, limit, offset, warehouse_id, featured } = req.query;
    const data = await svc.getProducts(req.params.slug, { search, category_id, limit, offset, warehouse_id, featured: featured === "true" });
    if (!data) return res.status(404).json({ ok: false, message: "Catálogo no disponible" });
    res.json({ ok: true, data });
  } catch (err) {
    // Los errores con status son validaciones y su texto está redactado para el cliente
    // final ("La tienda seleccionada no está disponible"). El resto no se detalla.
    if (err.status) return res.status(err.status).json({ ok: false, message: err.message });
    console.error("[public-catalog]", err.message);
    res.status(500).json({ ok: false, message: "Error al cargar los productos" });
  }
});

// Cabecera HTML de un enlace compartido (título, foto, precio para Google). La pide la función
// de Vercel del frontend, no el navegador: todas las vitrinas llegan desde las mismas IPs de
// Vercel, así que lleva su propio tope, más holgado que el de la navegación. Y como la CDN
// guarda la respuesta unos minutos, cada enlace la pide pocas veces.
const metaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Demasiadas solicitudes." },
});

router.get("/:slug/meta", metaLimiter, async (req, res) => {
  try {
    const data = await svc.getMeta(req.params.slug, req.query.p ?? null);
    if (!data) return res.status(404).json({ ok: false, message: "Catálogo no disponible" });
    if (data.product === undefined) return res.status(404).json({ ok: false, message: "Producto no disponible", data: { store: data.store } });
    res.json({ ok: true, data });
  } catch (err) {
    console.error("[public-catalog:meta]", err.message);
    res.status(500).json({ ok: false, message: "Error al cargar el catálogo" });
  }
});

// La ficha de un producto: el destino de un enlace compartido por WhatsApp. Mismo 404 para
// "no existe", "es de otra empresa" y "la tienda lo despublicó" — un enlace viejo no debe
// contar qué pasó con el producto.
router.get("/:slug/products/:id", publicLimiter, async (req, res) => {
  try {
    const { warehouse_id } = req.query;
    const data = await svc.getProduct(req.params.slug, req.params.id, { warehouse_id });
    if (!data) return res.status(404).json({ ok: false, message: "Producto no disponible" });
    res.json({ ok: true, data });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ ok: false, message: err.message });
    console.error("[public-catalog]", err.message);
    res.status(500).json({ ok: false, message: "Error al cargar el producto" });
  }
});

// Cuánto cuesta el delivery al punto que marcó el cliente (se cobra por distancia). Solo hace
// una cuenta con datos de la tienda; va con el límite de la navegación.
router.get("/:slug/delivery-quote", publicLimiter, async (req, res) => {
  try {
    const { warehouse_id, lat, lng } = req.query;
    const data = await svc.deliveryQuote(req.params.slug, { warehouse_id, lat, lng });
    if (!data) return res.status(404).json({ ok: false, message: "Catálogo no disponible" });
    res.json({ ok: true, data });
  } catch (err) {
    console.error("[public-catalog:delivery]", err.message);
    res.status(500).json({ ok: false, message: "No se pudo calcular el delivery" });
  }
});

// Esta ruta confirma si una cédula tiene ficha y devuelve el nombre. El límite es lo que
// separa "un cliente escribiendo su documento" de "alguien recorriendo cédulas ajenas":
// 20 intentos por cuarto de hora sobran para lo primero y no alcanzan para lo segundo.
const identifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Demasiados intentos. Espera unos minutos." },
});

router.post("/:slug/identify", identifyLimiter, async (req, res) => {
  try {
    const data = await svc.identifyCustomer(req.params.slug, req.body?.document);
    if (!data) return res.status(404).json({ ok: false, message: "Catálogo no disponible" });
    res.json({ ok: true, data });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ ok: false, message: err.message });
    console.error("[public-catalog:identify]", err.message);
    res.status(500).json({ ok: false, message: "No se pudo verificar el documento" });
  }
});

// Consultar el estado de los pedidos propios. Más holgado que /identify porque es normal
// recargar para ver si ya lo confirmaron, pero sigue acotado: revela historial de compras
// a quien tenga la cédula, igual que la confirmación por nombre.
const myOrdersLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Demasiadas consultas. Espera unos minutos." },
});

router.get("/:slug/my-orders", myOrdersLimiter, async (req, res) => {
  try {
    const data = await svc.getMyOrders(req.params.slug, req.query.document);
    if (!data) return res.status(404).json({ ok: false, message: "Catálogo no disponible" });
    res.json({ ok: true, data });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ ok: false, message: err.message });
    console.error("[public-catalog:my-orders]", err.message);
    res.status(500).json({ ok: false, message: "No se pudieron cargar tus pedidos" });
  }
});

// Enviar un pedido crea trabajo real para el comercio, así que va mucho más apretado que
// la simple navegación del catálogo: aquí no hay nada que "recargar" varias veces.
const orderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Has enviado demasiados pedidos. Intenta más tarde." },
});

router.post("/:slug/orders", orderLimiter, async (req, res) => {
  try {
    const data = await svc.createOrder(req.params.slug, req.body || {});
    if (!data) return res.status(404).json({ ok: false, message: "Catálogo no disponible" });
    res.status(201).json({ ok: true, data });
  } catch (err) {
    // Los errores con status son de validación y su texto está escrito para el cliente
    // final; el resto no se detalla hacia afuera.
    if (err.status) return res.status(err.status).json({ ok: false, message: err.message });
    console.error("[public-catalog:order]", err.message);
    res.status(500).json({ ok: false, message: "No se pudo registrar el pedido" });
  }
});

// Reportar el pago de un pedido ya enviado. Mismo tope que enviar pedidos: cada reporte es
// trabajo de revisión para la tienda, y un cliente real reporta uno o dos.
const paymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Demasiados intentos. Espera unos minutos." },
});

router.post("/:slug/orders/:id/payments", paymentLimiter, async (req, res) => {
  try {
    const data = await svc.reportPayment(req.params.slug, req.params.id, req.body || {});
    if (!data) return res.status(404).json({ ok: false, message: "Catálogo no disponible" });
    res.status(201).json({ ok: true, data });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ ok: false, message: err.message });
    console.error("[public-catalog:payment]", err.message);
    res.status(500).json({ ok: false, message: "No se pudo registrar el pago" });
  }
});

// ── Administración del enlace (autenticado) ───────────────────
// Va en un router aparte, montado en otra ruta base, para que estos endpoints nunca
// queden colgando del prefijo público por accidente.
// ── Agenda: reservar una cita desde la vitrina (ver services/agenda/publico.js) ──
// Consultar horas es navegar (límite general); reservar crea trabajo para la tienda y va con
// un tope propio, como los pedidos.
const agendaPublica = require("../services/agenda/publico");
const bookLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, message: "Has hecho demasiadas reservas. Intenta más tarde o escríbenos." },
});
const agendaHandler = (fn, { status = 200, label = "agenda" } = {}) => async (req, res) => {
  try {
    const cid = await svc.resolveCompanyId(req.params.slug);
    if (!cid) return res.status(404).json({ ok: false, message: "Catálogo no disponible" });
    const data = await fn(cid, req);
    if (data == null) return res.status(404).json({ ok: false, message: "Esta tienda no recibe reservas en línea" });
    res.status(status).json({ ok: true, data });
  } catch (err) {
    // Los errores con status son de validación, escritos para el cliente final.
    if (err.status) return res.status(err.status).json({ ok: false, message: err.message, ...(err.code ? { code: err.code } : {}) });
    console.error(`[public-catalog:${label}]`, err.message);
    res.status(500).json({ ok: false, message: "No se pudo completar. Intenta de nuevo." });
  }
};
router.get("/:slug/agenda", publicLimiter, agendaHandler((cid, req) => agendaPublica.info(cid, req.query.warehouse_id)));
router.get("/:slug/agenda/slots", publicLimiter, agendaHandler((cid, req) => agendaPublica.slots(cid, req.query)));
router.post("/:slug/agenda/book", bookLimiter, agendaHandler((cid, req) => agendaPublica.reservar(cid, req.body || {}), { status: 201, label: "agenda-book" }));

const adminRouter = require("express").Router();

// El slug se deriva del nombre de la tienda, pero se guarda: si el comercio se renombra, el
// enlace publicado NO cambia solo. Cambiarlo rompe todo lo que ya se repartió por WhatsApp,
// así que es una decisión del comercio (botón "Actualizar enlace"), no un efecto colateral
// de editar la ficha. `suggested` es lo que le correspondería hoy, para poder avisarlo.
async function currentAndSuggested() {
  const [slugRow, nameRow] = await Promise.all([
    Setting.findOne({ where: { key: svc.SLUG_KEY } }),
    Setting.findOne({ where: { key: "store_name" } }),
  ]);
  return {
    slug: slugRow?.value || null,
    suggested: svc.slugify(nameRow?.value) || null,
  };
}

// Dos empresas pueden llamarse igual, y el slug es la dirección pública: tiene que ser único
// en toda la instalación, no por empresa. Se busca la variante libre añadiendo -2, -3...
//
// La consulta corre sin el filtro de empresa a propósito: justamente hay que ver si OTRA se
// quedó con ese nombre. No expone nada —solo responde si el slug está tomado.
async function uniqueSlug(base, company_id) {
  const taken = await runWithoutTenant(() =>
    Setting.findAll({ where: { key: svc.SLUG_KEY }, attributes: ["value", "company_id"] })
  );
  const usedByOthers = new Set(
    taken.filter((r) => r.company_id !== company_id).map((r) => String(r.value))
  );
  if (!usedByOthers.has(base)) return base;
  for (let n = 2; n < 100; n++) {
    const candidate = `${base}-${n}`.slice(0, 60).replace(/-+$/, "");
    if (!usedByOthers.has(candidate)) return candidate;
  }
  // Salida de emergencia: 99 tiendas homónimas. Antes que fallar, un sufijo aleatorio corto.
  return `${base}-${crypto.randomBytes(2).toString("hex")}`;
}

// Estas tres pedían el `config` viejo, que como permiso suelto lo cumple cualquiera con una
// acción del mapa de compatibilidad —hasta un cajero con `sales.view`—. Publicar la vitrina
// de la tienda en internet, o apagarla, es configuración de la empresa y nada más.
adminRouter.get("/", auth, permit("config.view"), async (_req, res) => {
  res.json({ ok: true, data: await currentAndSuggested() });
});

// Crea o actualiza el enlace a partir del nombre actual de la tienda. Llamarlo cuando el
// nombre cambió reemplaza el enlace: el anterior deja de resolver en el acto, porque la
// búsqueda es por valor exacto.
adminRouter.post("/", auth, permit("config.edit"), async (req, res) => {
  const nameRow = await Setting.findOne({ where: { key: "store_name" } });
  const base = svc.slugify(nameRow?.value);
  if (!svc.isValidSlug(base)) {
    return res.status(400).json({
      ok: false,
      message: "El nombre de la tienda no sirve para armar un enlace. Ponle un nombre con letras o números en Configuración.",
    });
  }

  const slug = await uniqueSlug(base, req.company_id);
  await Setting.upsert({ key: svc.SLUG_KEY, value: slug, company_id: req.company_id });
  res.json({ ok: true, data: { slug, suggested: base } });
});

adminRouter.delete("/", auth, permit("config.edit"), async (_req, res) => {
  await Setting.destroy({ where: { key: svc.SLUG_KEY } });
  res.json({ ok: true, message: "Catálogo público desactivado" });
});

// WhatsApp por sucursal: las sedes que atienden público con su número propio (null = usan el de
// la empresa). Solo tiene sentido con más de una sede; la pantalla decide si lo muestra.
const sedesConWhatsapp = (companyId) => Warehouse.findAll({
  where: { company_id: companyId, active: true, sells: true },
  attributes: ["id", "name", "whatsapp"],
  order: [["sort_order", "ASC"], ["name", "ASC"]],
  raw: true,
});

adminRouter.get("/branches", auth, permit("config.view"), async (req, res) => {
  res.json({ ok: true, data: await sedesConWhatsapp(req.company_id) });
});

adminRouter.put("/branches/:id", auth, permit("config.edit"), async (req, res) => {
  const w = await Warehouse.findOne({ where: { id: parseInt(req.params.id, 10) || 0, company_id: req.company_id } });
  if (!w) return res.status(404).json({ ok: false, message: "Sucursal no encontrada" });
  const raw = String(req.body?.whatsapp ?? "").trim();
  const digits = raw.replace(/\D/g, "");
  if (raw && (digits.length < 8 || digits.length > 20)) {
    return res.status(400).json({ ok: false, message: "Número incompleto: con código de país, al menos 8 dígitos." });
  }
  await w.update({ whatsapp: digits || null });
  res.json({ ok: true, data: { id: w.id, name: w.name, whatsapp: w.whatsapp } });
});

module.exports = { publicRouter: router, adminRouter };