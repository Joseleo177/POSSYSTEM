import { compressFormData } from "../helpers/compressImage";
import { kvGet, kvSet } from "./offline/store";
import { setOffline } from "./offline/network";

const BASE = (import.meta.env.VITE_API_URL || "") + "/api";

function getToken() {
  return localStorage.getItem("pos_token");
}

// Id del empleado dueño del token, sin ir al servidor. Separa en el equipo lo guardado por
// cada cajero: la sesión de caja o las series de uno no le sirven a otro.
function usuarioDelToken() {
  try {
    const p = getToken()?.split(".")[1];
    return p ? JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/"))).id ?? null : null;
  } catch { return null; }
}

// Lo que la caja necesita para arrancar. Cada respuesta buena se guarda en el equipo y, si
// después no hay conexión —se fue la luz y la PC volvió sin internet—, se sirve la guardada en
// lugar de fallar: así la caja abre con su sesión, su sucursal, su caja abierta y sus cuentas.
// Solo lecturas, y solo estas: el resto de la app sigue necesitando el servidor.
const GUARDABLES = [
  /^\/auth\/me$/,
  /^\/settings$/,
  /^\/currencies$/,
  /^\/payment-journals$/,
  /^\/banks(\/methods)?$/,
  /^\/categories$/,
  /^\/series\/my\?/,
  /^\/promotions\/active\?/,
  /^\/warehouses\/employee\/\d+$/,
  /^\/cash-sessions\/current\?/,
];

// El login ya trae al empleado y la app no vuelve a pedir /auth/me hasta recargar. Sin esto,
// una caja que entró y se quedó sin internet antes de recargar no tenía sesión guardada.
export function recordarSesion(employee) {
  const uid = usuarioDelToken();
  if (uid && employee) kvSet(`get:${uid}:/auth/me`, { ok: true, employee });
}

// Sucursales marcadas en la barra (ver AppContext). Viajan en cada petición como
// `X-Sucursales: 3,7` y el servidor recorta listados y reportes a ellas (scopeWarehouseIds).
// `null` = todas las del usuario: no se manda nada y responde como siempre.
let sucursalesFiltro = null;
export function setSucursalesFiltro(ids) {
  sucursalesFiltro = Array.isArray(ids) && ids.length ? ids.join(",") : null;
}

// ¿El servidor está sin base de datos? Se pregunta a /ping (que prueba la base) cuando una
// petición falla con un 5xx o tarda demasiado. Hay internet y Vercel responde, pero no puede
// atender: es la caída del 24-09-2026, y para la caja es lo mismo que no tener conexión.
//
// Un 500 corriente —un error de la propia venta— no la dispara: el ping responde bien y el
// error se muestra como siempre. El resultado se recuerda unos segundos para que una ráfaga
// de fallos no lance una ráfaga de pings.
let comprobacion = { t: 0, caido: false, enCurso: null };
function servidorCaido() {
  if (Date.now() - comprobacion.t < 5000) return Promise.resolve(comprobacion.caido);
  if (comprobacion.enCurso) return comprobacion.enCurso;
  comprobacion.enCurso = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try { return !(await fetch(`${BASE}/ping`, { signal: ctrl.signal })).ok; }
    catch { return true; }
    finally { clearTimeout(timer); }
  })().then((caido) => { comprobacion = { t: Date.now(), caido, enCurso: null }; return caido; });
  return comprobacion.enCurso;
}

// Lo que tarde más que esto se da por perdido. Sin tope, con la base congelada la caja
// esperaba lo que Vercel deje vivir a la función: minutos con el cliente delante.
const ESPERA_ARRANQUE_MS = 12_000;

async function request(path, options = {}) {
  const guardable = (options.method || "GET") === "GET" && GUARDABLES.some((re) => re.test(path));
  const uid = guardable ? usuarioDelToken() : null;
  const clave = uid ? `get:${uid}:${path}${sucursalesFiltro ? `#${sucursalesFiltro}` : ""}` : null;
  if (guardable && !options.timeout) options = { ...options, timeout: ESPERA_ARRANQUE_MS };
  try {
    const data = await requestServidor(path, options);
    setOffline(false);
    if (clave && data) kvSet(clave, data);
    return data;
  } catch (err) {
    let sinServidor = err.code === "NETWORK_ERROR";
    if (!sinServidor && path !== "/ping" && (err.status >= 500 || err.code === "TIMEOUT") && await servidorCaido()) {
      sinServidor = true;
      err.code = "SERVER_DOWN";
      err.message = "El servidor no puede atender en este momento: su base de datos no responde.";
    }
    if (sinServidor) {
      setOffline(true);
      const guardada = clave ? await kvGet(clave) : null;
      if (guardada) return guardada;
    } else if (err.code === "TIMEOUT" && clave) {
      // El servidor está bien pero lento (arranque en frío de Vercel, base cargada). Antes de
      // existir el tope la app simplemente esperaba; ahora, si hay copia, se usa la copia en
      // vez de arrancar sin ajustes o sin la caja abierta. La próxima consulta la renueva.
      const guardada = await kvGet(clave);
      if (guardada) return guardada;
    } else if (err.status && path !== "/ping") {
      // Respondió el servidor, aunque sea con un error: hay conexión.
      setOffline(false);
    }
    throw err;
  }
}

let isRefreshing = false;
let refreshPromise = null;
const SIN_RED = Symbol("sin-red");

function buildApiError(status, message, code, data) {
  const err = new Error(message || "Error en la solicitud");
  err.status = status;
  err.code = code;
  err.data = data;
  return err;
}

// Peso total de los archivos de un FormData, para explicar un rechazo por tamaño.
const pesoArchivos = (fd) => [...fd.values()].reduce((s, v) => s + (v instanceof File ? v.size : 0), 0);
const MSG_PESADO = "La imagen pesa demasiado para subirla. Prueba con una más liviana (menos de 4 MB).";

// La sesión se cerró (venció, se desactivó al usuario o se cerraron todas las sesiones) y la
// página va hacia el login. Quien lo reciba no debe dar nada por hecho.
const sesionTerminada = () => buildApiError(401, "Tu sesión se cerró. Vuelve a entrar.", "SESSION_ENDED");

const errorDeRed = () => buildApiError(
  503,
  "No se pudo conectar con el servidor. Revisa tu conexión o intenta de nuevo en unos segundos.",
  "NETWORK_ERROR"
);

async function requestServidor(path, options = {}) {
  const isFormData = options.body instanceof FormData;
  // Toda subida pasa por aquí: se achican las imágenes pesadas antes de mandarlas (ver
  // helpers/compressImage.js — en Vercel una petición de más de 4,5 MB no llega).
  if (isFormData) options = { ...options, body: await compressFormData(options.body) };
  let token = getToken();
  const method = options.method || "GET";
  const headers = {
    ...(isFormData || ["GET", "DELETE"].includes(method) ? {} : { "Content-Type": "application/json" }),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(sucursalesFiltro ? { "X-Sucursales": sucursalesFiltro } : {}),
    ...options.headers,
  };
  
  // `timeout` (ms) es opcional: corta la espera y la convierte en un error TIMEOUT, que el
  // envoltorio de arriba revisa por si el servidor se quedó sin base.
  const { timeout, ...fetchOptions } = options;
  const ctrl = timeout ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeout) : null;

  let res;
  try {
    res = await fetch(`${BASE}${path}`, { ...fetchOptions, headers, ...(ctrl ? { signal: ctrl.signal } : {}) });
  } catch (err) {
    if (err.name === "AbortError") {
      throw buildApiError(504, "El servidor tardó demasiado en responder. Intenta de nuevo en unos segundos.", "TIMEOUT");
    }
    if (err.message?.toLowerCase().includes("failed to fetch") || err.name === "TypeError") {
      // Vercel responde 413 sin cabeceras CORS y el navegador lo presenta como un fallo de
      // red. Con una subida pesada, lo probable es eso y no que se cayó la conexión.
      if (isFormData && pesoArchivos(options.body) > 4 * 1024 * 1024) {
        throw buildApiError(413, MSG_PESADO, "PAYLOAD_TOO_LARGE");
      }
      throw errorDeRed();
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 413) throw buildApiError(413, MSG_PESADO, "PAYLOAD_TOO_LARGE");

  if (res.status === 401 && path !== '/auth/refresh' && path !== '/auth/login') {
    const refreshToken = localStorage.getItem("pos_refresh_token");
    if (refreshToken) {
      if (!isRefreshing) {
        isRefreshing = true;
        refreshPromise = fetch(`${BASE}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: refreshToken })
        }).then(async (r) => {
          if (r.ok) {
            const data = await r.json();
            localStorage.setItem("pos_token", data.token);
            localStorage.setItem("pos_refresh_token", data.refresh_token);
            return data.token;
          }
          throw new Error("Refresh failed");
        }).catch((err) => {
          // Si lo que falló fue la red, la sesión sigue siendo buena: se conserva y se intenta
          // de nuevo cuando vuelva la conexión. Antes un corte justo en este momento borraba
          // los tokens y mandaba al login a una caja que podía seguir trabajando.
          if (err instanceof TypeError) return SIN_RED;
          localStorage.removeItem("pos_token");
          localStorage.removeItem("pos_refresh_token");
          window.location.reload();
        }).finally(() => {
          isRefreshing = false;
        });
      }

      const newToken = await refreshPromise;
      if (newToken === SIN_RED) throw errorDeRed();
      if (newToken) {
        headers.Authorization = `Bearer ${newToken}`;
        try {
          res = await fetch(`${BASE}${path}`, { ...options, headers });
        } catch {
          throw errorDeRed();
        }
      } else {
        // La página se recarga hacia el login. Esto NO es un éxito: antes se devolvía
        // `undefined` y la sincronización sin conexión lo tomaba por una venta enviada, la
        // marcaba y la borraba de la cola. Se perdía al vencer o cerrarse la sesión.
        throw sesionTerminada();
      }
    } else {
      localStorage.removeItem("pos_token");
      window.location.reload();
      throw sesionTerminada();
    }
  }

  // Un 200 cuyo cuerpo no se puede leer NO es un éxito vacío. Pasa cuando la conexión se corta
  // a mitad de la respuesta o cuando algo intermedio (proxy, portal del router) contesta HTML.
  // Antes se devolvía `{}` como si nada: el refresco del POS guardaba `products = undefined` y
  // el siguiente render caía en la pantalla de "Ocurrió un error inesperado" con
  // "Cannot read properties of undefined (reading 'length')". Todo lo que pasa por aquí es
  // JSON, así que un cuerpo ilegible se trata como un fallo de red.
  let data = {};
  try {
    const text = await res.text();
    data = text ? JSON.parse(text) : {};
  } catch {
    if (res.ok) {
      throw buildApiError(
        503,
        "La respuesta del servidor llegó incompleta. Revisa tu conexión o intenta de nuevo.",
        "BAD_RESPONSE"
      );
    }
    data = {};
  }

  if (!res.ok) {
    // El servidor exige cambiar una contraseña débil: AppContext muestra el paso obligatorio.
    if (res.status === 403 && data.code === "PASSWORD_CHANGE_REQUIRED") {
      window.dispatchEvent(new Event("nxus:cambiar-clave"));
      throw buildApiError(403, data.message, data.code, data);
    }
    if (res.status === 403) {
      throw buildApiError(403, data.message || "No tienes permisos para esta acción", "FORBIDDEN", data);
    }
    // El turno de caja que esta pantalla creía abierto ya no lo está (se cerró en otra ventana o
    // en otro equipo): la caja vuelve a la apertura (useCobroSession escucha este aviso).
    if (data.code === "TURNO_YA_CERRADO" || data.code === "TURNO_CERRADO") {
      window.dispatchEvent(new CustomEvent("nxus:turno-cerrado", { detail: data }));
    }
    // Siempre usar el mensaje real del servidor (ej: "Contraseña incorrecta")
    // El flujo de refresh token ya maneja la sesión expirada por separado
    throw buildApiError(res.status, data.message || "Error en la solicitud", data.code, data);
  }
  return data;
}

// Campos de texto que SÍ viajan vacíos. Para el resto, una cadena vacía significa "no lo
// mandes" y el servidor conserva lo que tenía —así una edición parcial no borra medio
// producto—, pero en estos vaciar la caja es justamente cómo se quita el dato, y sin esto no
// habría manera de borrarlo desde el modal. El código de barras va aquí porque uno mal
// cargado (o repetido) tiene que poder quitarse: el servidor guarda el vacío como NULL.
const CAMPOS_VACIABLES = ["brand", "short_description", "description", "benefits", "barcode", "piece_mode", "piece_width_mm", "wholesale_price", "wholesale_min_qty", "net_content", "subcategory", "active_ingredient", "concentration", "therapeutic_action", "shelf_location"];

function buildProductForm(body, imageFile, removeImage) {
  const fd = new FormData();
  Object.entries(body).forEach(([k, v]) => {
    if (v === "" && CAMPOS_VACIABLES.includes(k)) { fd.append(k, ""); return; }
    if (v == null || v === "") return;
    // Los arrays deben ir como JSON para que el backend pueda parsearlos
    fd.append(k, Array.isArray(v) ? JSON.stringify(v) : v);
  });
  if (imageFile) fd.append("image", imageFile);
  if (removeImage) fd.append("remove_image", "true");
  return fd;
}

// Una categoría se guarda como JSON salvo que traiga foto: solo entonces hace falta
// multipart. Así el resto del sistema —donde nadie sube fotos de categoría— sigue mandando
// exactamente lo que mandaba antes.
function categoryPayload(body, imageFile, clearImage) {
  if (!imageFile && !clearImage) return { body: JSON.stringify(body) };
  const fd = new FormData();
  Object.entries(body).forEach(([k, v]) => {
    if (v === undefined || v === null) return;
    fd.append(k, Array.isArray(v) ? JSON.stringify(v) : v);
  });
  if (imageFile) fd.append("image", imageFile);
  if (clearImage) fd.append("clear_image", "true");
  return { body: fd };
}

// Un banco o método de pago se guarda como JSON salvo que traiga logo: solo entonces hace
// falta multipart, igual que categoryPayload.
function bankMethodPayload(body, imageFile, clearImage) {
  if (!imageFile && !clearImage) return { body: JSON.stringify(body) };
  const fd = new FormData();
  Object.entries(body).forEach(([k, v]) => {
    if (v === undefined || v === null) return;
    fd.append(k, typeof v === "boolean" ? String(v) : v);
  });
  if (imageFile) fd.append("image", imageFile);
  if (clearImage) fd.append("clear_image", "true");
  return { body: fd };
}

// Datos + archivos de un banner. A diferencia de buildProductForm, aquí SÍ se mandan las
// cadenas vacías: vaciar el enlace o el título de un banner es una edición válida, y
// saltárselas dejaría el valor viejo guardado sin forma de borrarlo desde el panel.
function bannerForm(fields = {}, files = {}) {
  const fd = new FormData();
  Object.entries(fields).forEach(([k, v]) => {
    if (v === undefined || v === null) return;
    fd.append(k, typeof v === "boolean" ? String(v) : v);
  });
  if (files.image) fd.append("image", files.image);
  if (files.image_mobile) fd.append("image_mobile", files.image_mobile);
  return fd;
}

export const api = {
  // ¿Volvió internet? Lo pregunta la caja sin conexión cada pocos segundos (ver offline/sync.js).
  ping: () => request("/ping"),
  auth: {
    login: async (body) => {
      const data = await request("/auth/login", { method: "POST", body: JSON.stringify(body), timeout: 15_000 });
      if (data.token) localStorage.setItem("pos_token", data.token);
      if (data.refresh_token) localStorage.setItem("pos_refresh_token", data.refresh_token);
      return data;
    },
    me:             ()          => request("/auth/me"),
    // El servidor cierra las demás sesiones (token_version) y devuelve tokens nuevos para esta.
    changePassword: async (body) => {
      const data = await request("/auth/change-password", { method: "POST", body: JSON.stringify(body) });
      if (data?.token) localStorage.setItem("pos_token", data.token);
      if (data?.refresh_token) localStorage.setItem("pos_refresh_token", data.refresh_token);
      return data;
    },
  },
  products: {
    getAll:  (params = {})         => request("/products?" + new URLSearchParams(params)),
    create:  (body, imageFile)     => request("/products",      { method: "POST", body: buildProductForm(body, imageFile) }),
    update:  (id, body, imageFile, removeImage) => request(`/products/${id}`,{ method: "PUT",  body: buildProductForm(body, imageFile, removeImage) }),
    remove:  (id)                  => request(`/products/${id}`,{ method: "DELETE" }),
    // Variantes de un modelo; con warehouse_id, existencias y precio de esa sucursal.
    variants: (id, params = {}) => request(`/products/${id}/variants?` + new URLSearchParams(params)),
    // Equivalentes farmacéuticos (mismo principio activo).
    equivalents: (id, params = {}) => request(`/products/${id}/equivalents?` + new URLSearchParams(params)),
    // Opciones farmacéuticas ya usadas en la empresa (comboboxes de la ficha).
    pharmacyOptions: () => request("/products/pharmacy-options"),
    // Foto de todas las variantes que llevan ese valor (la de "Negro" para Negro/S, M, L).
    setVariantImage: (id, attributeValueId, imageFile) => {
      const fd = new FormData();
      fd.append("attribute_value_id", attributeValueId);
      if (imageFile) fd.append("image", imageFile); else fd.append("remove", "true");
      return request(`/products/${id}/variant-image`, { method: "PUT", body: fd });
    },
    // Fotos adicionales de la ficha de la vitrina. Una por petición: varias juntas pasarían el
    // tope de 4,5 MB de Vercel.
    images: {
      list:      (id)                 => request(`/products/${id}/images`),
      add:       (id, file, label)    => {
        const fd = new FormData();
        fd.append("image", file);
        if (label) fd.append("label", label);
        return request(`/products/${id}/images`, { method: "POST", body: fd });
      },
      rename:    (id, imageId, label) => request(`/products/${id}/images/${imageId}`, { method: "PATCH", body: JSON.stringify({ label }) }),
      order:     (id, ids)            => request(`/products/${id}/images/order`, { method: "PUT", body: JSON.stringify({ ids }) }),
      principal: (id, imageId)        => request(`/products/${id}/images/${imageId}/principal`, { method: "POST" }),
      remove:    (id, imageId)        => request(`/products/${id}/images/${imageId}`, { method: "DELETE" }),
    },
    // Publica u oculta varios productos del catálogo público en una sola llamada
    setCatalogVisibility: (ids, visible) =>
      request("/products/catalog-visibility", { method: "PATCH", body: JSON.stringify({ ids, visible }) }),
    // Alícuota de IVA en lote: { ids } | { category_id } | { todos: true }, y tipo al aplicar.
    ivaResumen: (body) => request("/products/iva-tipo/resumen", { method: "POST", body: JSON.stringify(body) }),
    setIvaTipo: (body) => request("/products/iva-tipo", { method: "PATCH", body: JSON.stringify(body) }),
    // Sumar o quitar el IVA a los precios de venta: vista previa, aplicar y deshacer el último.
    ivaPreciosVista: (body) => request("/products/iva-precios/vista", { method: "POST", body: JSON.stringify(body) }),
    ivaPreciosAplicar: (body) => request("/products/iva-precios", { method: "POST", body: JSON.stringify(body) }),
    ivaPreciosDeshacer: () => request("/products/iva-precios/deshacer", { method: "POST", body: "{}" }),
    // Carga masiva desde Excel. El archivo se lee en el navegador; aquí solo viajan las
    // filas ya normalizadas, que el servidor revalida antes de escribir.
    importar: (body) => request("/products/import", { method: "POST", body: JSON.stringify(body) }),
    // Todo lo que lleva el catálogo PDF para mayoristas en una sola petición.
    catalogPdf: (params = {}) => request("/products/catalog-pdf?" + new URLSearchParams(params)),
    // Hereda la foto de otra tienda para los productos sin imagen (match por código de
    // barras). Trabaja por lotes con cursor (`after_id`) porque en Vercel una pasada por todo
    // el catálogo se pasaría del timeout; el llamador repite mientras `hay_mas`.
    backfillImages: (after_id = 0) =>
      request("/products/backfill-images", { method: "POST", body: JSON.stringify({ after_id }) }),
  },
  // Etiquetas de beneficio reusables para la ficha pública del producto ("Repara y
  // fortalece"). JSON simple, sin archivos.
  // Atributos de variante (Talla, Color) y sus valores, por empresa.
  productAttributes: {
    getAll:      () => request("/product-attributes"),
    create:      (name, values = []) => request("/product-attributes", { method: "POST", body: JSON.stringify({ name, values }) }),
    rename:      (id, name) => request(`/product-attributes/${id}`, { method: "PUT", body: JSON.stringify({ name }) }),
    remove:      (id) => request(`/product-attributes/${id}`, { method: "DELETE" }),
    addValues:   (id, values) => request(`/product-attributes/${id}/values`, { method: "POST", body: JSON.stringify({ values }) }),
    renameValue: (id, valueId, value) => request(`/product-attributes/${id}/values/${valueId}`, { method: "PUT", body: JSON.stringify({ value }) }),
    removeValue: (id, valueId) => request(`/product-attributes/${id}/values/${valueId}`, { method: "DELETE" }),
    reorder:     (id, ids) => request(`/product-attributes/${id}/values/order`, { method: "PUT", body: JSON.stringify({ ids }) }),
  },
  benefitTags: {
    getAll: () => request("/benefit-tags"),
    create: (name) => request("/benefit-tags", { method: "POST", body: JSON.stringify({ name }) }),
    update: (id, name) => request(`/benefit-tags/${id}`, { method: "PUT", body: JSON.stringify({ name }) }),
    remove: (id) => request(`/benefit-tags/${id}`, { method: "DELETE" }),
  },
  categories: {
    getAll:  ()          => request("/categories"),
    // imageFile / clearImage son opcionales y solo los usa la vitrina pública: sin ellos la
    // llamada sigue siendo el JSON de siempre, que es como la usan el catálogo y el modal
    // de productos.
    create:  (body, imageFile)             => request("/categories",       { method: "POST",   ...categoryPayload(body, imageFile) }),
    update:  (id, body, imageFile, clearImage) => request(`/categories/${id}`, { method: "PUT",    ...categoryPayload(body, imageFile, clearImage) }),
    remove:  (id)        => request(`/categories/${id}`, { method: "DELETE" }),
  },
  customers: {
    getAll:       (params={}, opts={}) => request("/customers?" + new URLSearchParams(params), opts),
    getOne:       (id, params={}) => request(`/customers/${id}?` + new URLSearchParams(params)),
    getPurchases: (id, params = {}) => request(`/customers/${id}/purchases?` + new URLSearchParams(params)),
    // Estado de cuenta completo: cada documento con sus abonos (Excel de la ficha).
    statement:    (id) => request(`/customers/${id}/statement`, { timeout: 30_000 }),
    create:       (body)      => request("/customers",       { method: "POST", body: JSON.stringify(body) }),
    update:       (id, body)   => request(`/customers/${id}`, { method: "PUT",  body: JSON.stringify(body) }),
    adjustCredit: (id, amount) => request(`/customers/${id}/credit`, { method: "PATCH", body: JSON.stringify({ amount }) }),
    creditRefund: (id, body)   => request(`/customers/${id}/credit-refund`, { method: "POST", body: JSON.stringify(body) }),
    priorDebt:    (id, body)   => request(`/customers/${id}/prior-debts`, { method: "POST", body: JSON.stringify(body) }),
    // Fusionar contactos duplicados: `id` es el que se conserva.
    mergePreview: (id, duplicadoId) => request(`/customers/${id}/merge/${duplicadoId}`),
    merge:        (id, body)   => request(`/customers/${id}/merge`, { method: "POST", body: JSON.stringify(body), timeout: 60_000 }),
    remove:       (id)         => request(`/customers/${id}`, { method: "DELETE" }),
  },
  sales: {
    getAll:      (params={}) => request("/sales?"       + new URLSearchParams(params)),
    receivables: (params={}) => request("/sales/receivables?" + new URLSearchParams(params)),
    setDueDate:  (id, due_date) => request(`/sales/${id}/due-date`, { method: "PATCH", body: JSON.stringify({ due_date }) }),
    getPending:  (params={}) => {
      const sp = new URLSearchParams(params);
      ["borrador", "pendiente", "parcial"].forEach(s => sp.append("status", s));
      return request("/sales?" + sp);
    },
    getStats:    (params={}) => request("/sales/stats?" + new URLSearchParams(params)),
    getOne:      (id)        => request(`/sales/${id}`),
    // Con tope de espera: si la base se congela, la caja pasa a vender sin conexión con la
    // misma clave de idempotencia en vez de quedarse colgada (ver servidorCaido).
    create:      (body)      => request("/sales",        { method: "POST",   body: JSON.stringify(body), timeout: 20_000 }),
    uploadPrescriptionPhoto: (file) => {
      const fd = new FormData();
      fd.append("photo", file);
      return request("/sales/prescription-photo", { method: "POST", body: fd });
    },
    pharmacyApprovers: () => request("/sales/pharmacy-approvers"),
    // Venta hecha sin conexión, enviada desde la cola del equipo (ver offline/sync.js).
    syncOffline: (body)      => request("/sales/offline", { method: "POST",  body: JSON.stringify(body), timeout: 30_000 }),
    update:      (id, body)  => request(`/sales/${id}`,  { method: "PATCH",  body: JSON.stringify(body) }),
    publish:     (id)        => request(`/sales/${id}/publish`, { method: "POST" }),
    setFiscal:   (id, body)  => request(`/sales/${id}/fiscal`, { method: "POST",   body: JSON.stringify(body) }),
    cancel:      (id)        => request(`/sales/${id}`,  { method: "DELETE" }),
    // Entrega a crédito: asigna correlativo y deja la venta en 'pendiente' (por cobrar)
    confirmCredit: (id)      => request(`/sales/${id}/credit`, { method: "POST" }),
    removeFxRate: (id)       => request(`/sales/${id}/fx-rate`, { method: "DELETE" }),
    // Exonerar: perdona el saldo pendiente y cierra la factura sin cobrarla. `reason` es
    // obligatorio. Deshacerla la devuelve a por cobrar con el saldo que tenía.
    forgive:     (id, reason, rate) => request(`/sales/${id}/forgive`, { method: "POST", body: JSON.stringify({ reason, rate }) }),
    unforgive:   (id)         => request(`/sales/${id}/forgive`, { method: "DELETE" }),
    // Cuentas en espera y pedidos del catálogo público: visibles desde cualquier caja.
    // Los 'pedido' todavía no descontaron inventario; se listan juntos porque se
    // atienden en el mismo sitio y se distinguen por su status.
    getHeld:     (params={}) => {
      const sp = new URLSearchParams(params);
      ["espera", "pedido"].forEach(s => sp.append("status", s));
      sp.set("limit", "100");
      // Solo se usan las filas: sin conteo ni totales del pie (ver getAllSales.js).
      sp.set("summary", "0");
      return request("/sales?" + sp);
    },
    // Acepta un pedido web: descuenta stock del almacén indicado y lo pasa a 'espera'
    acceptOrder: (id, body)  => request(`/sales/${id}/accept-order`, { method: "POST", body: JSON.stringify(body) }),
    // Toma / suelta una cuenta en espera para que las demás cajas la vean bloqueada.
    claim:       (id, data = {}) => request(`/sales/${id}/claim`, { method: "POST", body: JSON.stringify(data) }),
    release:     (id)        => request(`/sales/${id}/claim`, { method: "DELETE" }),
    // Devoluciones
    createReturn:   (id, body) => request(`/sales/${id}/return`,   { method: "POST", body: JSON.stringify(body) }),
    createExchange: (id, body) => request(`/sales/${id}/exchange`, { method: "POST", body: JSON.stringify(body) }),
    getReturns:     (id)       => request(`/sales/${id}/returns`),
  },
  employees: {
    getAll:      ()          => request("/employees"),
    getPermissionCatalog: () => request("/employees/permissions"),
    getRoles:    ()          => request("/employees/roles"),
    create:      (body)      => request("/employees",            { method: "POST",   body: JSON.stringify(body) }),
    update:      (id, body)  => request(`/employees/${id}`,      { method: "PUT",    body: JSON.stringify(body) }),
    remove:      (id)        => request(`/employees/${id}`,      { method: "DELETE" }),
    getAccess:   (id)        => request(`/employees/${id}/access`),
    updateRole:  (id, body)  => request(`/employees/roles/${id}`,{ method: "PUT",    body: JSON.stringify(body) }),
    // Excepciones de una persona sobre su rol: { overrides: { "sales.discount": true, ... } }.
    updatePermissions: (id, body) => request(`/employees/${id}/permissions`, { method: "PUT", body: JSON.stringify(body) }),
  },
  currencies: {
    getAll:       ()         => request("/currencies"),
    create:       (body)     => request("/currencies",               { method: "POST", body: JSON.stringify(body) }),
    updateRate:   (id, body) => request(`/currencies/${id}/rate`,   { method: "PUT",  body: JSON.stringify(body) }),
    toggle:       (id)       => request(`/currencies/${id}/toggle`, { method: "PUT" }),
    remove:       (id)       => request(`/currencies/${id}`,        { method: "DELETE" }),
    // La moneda que la pantalla muestra junto a la base (los Bs).
    setLocal:     (id)       => request(`/currencies/${id}/local`,  { method: "PUT" }),
    // Si "Sincronizar tasas" la actualiza o la pone la tienda (pesos de frontera, USDT).
    toggleAutoSync: (id)     => request(`/currencies/${id}/auto-sync`, { method: "PUT" }),
    refreshRates: ()         => request("/currencies/refresh",       { method: "POST" }),
    // Tasa que ofrece la fuente del bolívar de la empresa (BCV dólar/euro o paralelo), con su
    // fecha valor, sin aplicarla.
    bcv:          (fresh)    => request(`/currencies/bcv${fresh ? "?fresh=1" : ""}`),
    // De dónde sale la tasa del bolívar: bcv_usd | bcv_eur | paralelo | manual.
    setSource:    (source)   => request("/currencies/source",        { method: "PUT", body: JSON.stringify({ source }) }),
    // Historial: tasa de cada moneda un día (para cobros con fecha anterior), días guardados de
    // una moneda, y corregir un día pasado.
    ratesOn:      (date)     => request(`/currencies/rates/on?date=${encodeURIComponent(date)}`),
    history:      (id, params = {}) => request(`/currencies/${id}/rates?` + new URLSearchParams(params)),
    setDayRate:   (id, date, rate) => request(`/currencies/${id}/rates/${date}`, { method: "PUT", body: JSON.stringify({ rate }) }),
  },
  journals: {
    getAll:       ()              => request("/payment-journals"),
    getSummary:   (params={})     => request("/payment-journals/summary?" + new URLSearchParams(params)),
    getMovements:     (id, params={})     => request(`/payment-journals/${id}/movements?` + new URLSearchParams(params)),
    getBankMovements: (bankId, params={}) => request(`/payment-journals/bank/${bankId}/movements?` + new URLSearchParams(params)),
    create:       (body)          => request("/payment-journals",       { method: "POST",   body: JSON.stringify(body) }),
    update:       (id, body)      => request(`/payment-journals/${id}`, { method: "PUT",    body: JSON.stringify(body) }),
    remove:       (id)            => request(`/payment-journals/${id}`, { method: "DELETE" }),
  },
  purchases: {
    getAll:         (params = {}) => request("/purchases?" + new URLSearchParams(params)),
    getOne:         (id)          => request(`/purchases/${id}`),
    create:         (body)        => request("/purchases",                      { method: "POST",   body: JSON.stringify(body) }),
    update:         (id, body)    => request(`/purchases/${id}`,                { method: "PATCH",  body: JSON.stringify(body) }),
    confirm:        (id)          => request(`/purchases/${id}/confirm`,        { method: "PATCH" }),
    receive:        (id)          => request(`/purchases/${id}/receive`,        { method: "PATCH" }),
    updateLots:     (id, items)   => request(`/purchases/${id}/lots`,           { method: "PATCH",  body: JSON.stringify({ items }) }),
    cancel:         (id)          => request(`/purchases/${id}`,                { method: "DELETE" }),
    getPayments:    (id)          => request(`/purchases/${id}/payments`),
    createPayment:  (id, body)    => request(`/purchases/${id}/payments`,       { method: "POST",   body: JSON.stringify(body) }),
    payables:       (params = {}) => request("/purchases/payables?"              + new URLSearchParams(params)),
    createBulkPayment: (body)     => request("/purchases/payments/bulk",         { method: "POST",   body: JSON.stringify(body) }),
    setDueDate:     (id, due_date) => request(`/purchases/${id}/due-date`,      { method: "PATCH",  body: JSON.stringify({ due_date }) }),
    // Factura del proveedor: datos fiscales, alícuota por línea y otros cargos.
    setFiscal:      (id, body)    => request(`/purchases/${id}/fiscal`,         { method: "PATCH",  body: JSON.stringify(body) }),
    removePayment:  (paymentId)   => request(`/purchase-payments/${paymentId}`, { method: "DELETE" }),
  },
  settings: {
    getAll:     ()      => request("/settings"),
    update:     (body)  => request("/settings", { method: "PUT", body: JSON.stringify(body) }),
    uploadLogo: (file)  => {
      const fd = new FormData(); fd.append("logo", file);
      return request("/settings/logo", { method: "POST", body: fd });
    },
  },
  // Enlace del catálogo público (requiere permiso "config")
  catalogLink: {
    get:    () => request("/catalog-link"),
    create: () => request("/catalog-link", { method: "POST" }),
    revoke: () => request("/catalog-link", { method: "DELETE" }),
    // WhatsApp propio de cada sucursal (vacío = el de la empresa).
    branches:          ()             => request("/catalog-link/branches"),
    saveBranchWhatsapp: (id, whatsapp) => request(`/catalog-link/branches/${id}`, { method: "PUT", body: JSON.stringify({ whatsapp }) }),
  },
  // Carrusel de la vitrina pública. Los banners llevan archivos, así que van por multipart:
  // `fields` son los datos y `files` las imágenes que se hayan cambiado en esta edición.
  // Configuración → Pedidos web: entrega (retiro, delivery por distancia) y métodos publicados.
  catalogCheckout: {
    get:          ()                      => request("/catalog-checkout"),
    saveSettings: (body)                  => request("/catalog-checkout/settings", { method: "PUT", body: JSON.stringify(body) }),
    saveMethod:   (journalId, code, body) => request(`/catalog-checkout/methods/${journalId}/${encodeURIComponent(code)}`, { method: "PUT", body: JSON.stringify(body) }),
    saveWarehouseLocation: (id, body)     => request(`/catalog-checkout/warehouses/${id}/location`, { method: "PUT", body: JSON.stringify(body) }),
  },
  // Módulo Pedidos: la bandeja de los pedidos del catálogo.
  webOrders: {
    list:        (params = {}) => request("/web-orders?" + new URLSearchParams(params)),
    get:         (id)          => request(`/web-orders/${id}`),
    saveCharges: (id, body)    => request(`/web-orders/${id}/charges`, { method: "PUT", body: JSON.stringify(body) }),
    accept:      (id, body={}) => request(`/web-orders/${id}/accept`, { method: "POST", body: JSON.stringify(body) }),
    reject:      (id, reason)  => request(`/web-orders/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
    // Despacho del pedido aceptado: { stage } para avanzar, { deshacer: true } para volver un paso.
    stage:       (id, body)    => request(`/web-orders/${id}/stage`, { method: "POST", body: JSON.stringify(body) }),
  },
  // Pagos que los clientes reportan desde el catálogo.
  paymentReports: {
    list:    (params = {})  => request("/payment-reports?" + new URLSearchParams(params)),
    confirm: (id)           => request(`/payment-reports/${id}/confirm`, { method: "POST" }),
    reject:  (id, reason)   => request(`/payment-reports/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
    apply:   (id)           => request(`/payment-reports/${id}/apply`, { method: "POST" }),
  },
  catalogBanners: {
    getAll: () => request("/catalog-banners"),
    create: (fields, files) => request("/catalog-banners", { method: "POST", body: bannerForm(fields, files) }),
    update: (id, fields, files) => request(`/catalog-banners/${id}`, { method: "PUT", body: bannerForm(fields, files) }),
    remove: (id) => request(`/catalog-banners/${id}`, { method: "DELETE" }),
    reorder: (ids) => request("/catalog-banners/reorder", { method: "PUT", body: JSON.stringify({ ids }) }),
  },
  backup: {
    list:     ()           => request("/backup"),
    trigger:  ()           => request("/backup/trigger", { method: "POST" }),
    download: (filename)   => `${(import.meta.env.VITE_API_URL || "") + "/api"}/backup/download/${encodeURIComponent(filename)}`,
    remove:   (filename)   => request(`/backup/${encodeURIComponent(filename)}`, { method: "DELETE" }),
  },
  warehouses: {
    addStock: (id, body) => request(`/warehouses/${id}/stock`, { method: "POST", body: JSON.stringify(body) }),
    setStock: (id, productId, body) => request(`/warehouses/${id}/stock/${productId}`, { method: "PUT", body: JSON.stringify(body) }),
    removeStock: (id, productId) => request(`/warehouses/${id}/stock/${productId}`, { method: "DELETE" }),
    getAll:          (params={}) => request("/warehouses?" + new URLSearchParams(params)),
    create:          (body)      => request("/warehouses",             { method: "POST",   body: JSON.stringify(body) }),
    update:          (id, body)  => request(`/warehouses/${id}`,       { method: "PUT",    body: JSON.stringify(body) }),
    remove:          (id)        => request(`/warehouses/${id}`,       { method: "DELETE" }),
    getStock:        (id, params={}) => request(`/warehouses/${id}/stock?` + new URLSearchParams(params)),
    getByEmployee:   (empId)     => request(`/warehouses/employee/${empId}`),
    assignEmployees: (id, body)  => request(`/warehouses/${id}/employees`, { method: "PUT", body: JSON.stringify(body) }),
    transfer:        (body)      => request("/warehouses/transfer",    { method: "POST",   body: JSON.stringify(body) }),
    getTransfers:    (params={}) => request("/warehouses/transfers?"   + new URLSearchParams(params)),
    getTransfer:     (id)        => request(`/warehouses/transfers/${id}`),
    transferSummary: (params={}) => request("/warehouses/transfers/summary?" + new URLSearchParams(params)),
    receiveTransfer: (id, body)  => request(`/warehouses/transfers/${id}/receive`, { method: "POST", body: JSON.stringify(body) }),
    resolveTransfer: (id, body)  => request(`/warehouses/transfers/${id}/resolve`, { method: "POST", body: JSON.stringify(body) }),
    cancelTransfer:  (id, body)  => request(`/warehouses/transfers/${id}/cancel`,  { method: "POST", body: JSON.stringify(body) }),
    getProducts: (id, params = {}, opts = {}) => request(`/warehouses/${id}/products?` + new URLSearchParams(params), opts),
    // Kardex: historial de un producto y el buscador de productos que lo alimenta.
    movements:        (params = {}) => request("/warehouses/movements?" + new URLSearchParams(params)),
    movementProducts: (params = {}) => request("/warehouses/movements/products?" + new URLSearchParams(params)),
    sessions: {
      getActive:  (id)                  => request(`/warehouses/${id}/sessions/active`),
      open:       (id)                  => request(`/warehouses/${id}/sessions`,                       { method: "POST" }),
      addLine:    (id, sessionId, body) => request(`/warehouses/${id}/sessions/${sessionId}/lines`,    { method: "POST", body: JSON.stringify(body) }),
      close:      (id, sessionId, body) => request(`/warehouses/${id}/sessions/${sessionId}/close`,    { method: "PATCH", body: JSON.stringify(body) }),
      getAll:     (id, params = {})     => request(`/warehouses/${id}/sessions?` + new URLSearchParams(params)),
    },
  },

  // ── Bancos ──────────────────────────────────────────────────
  banks: {
    getAll:  ()          => request("/banks"),
    // imageFile / clearImage son opcionales: sin ellos se manda el JSON de siempre.
    create:  (body, imageFile)             => request("/banks",       { method: "POST", ...bankMethodPayload(body, imageFile) }),
    update:  (id, body, imageFile, clearImage) => request(`/banks/${id}`, { method: "PUT",  ...bankMethodPayload(body, imageFile, clearImage) }),
    toggle:  (id)        => request(`/banks/${id}/toggle`, { method: "PUT" }),
    remove:  (id)        => request(`/banks/${id}`, { method: "DELETE" }),
  },

  // ── Pagos clientes ──────────────────────────────────────────
  // Avance de efectivo suelto (con venta va dentro del cobro: payments.create, `cash_advance`).
  cashAdvances: {
    create: (body) => request("/cash-advances", { method: "POST", body: JSON.stringify(body) }),
  },
  // Ventas con Cashea: lo financiado de una venta y las liquidaciones (ver services/cashea).
  cashea: {
    registerSale: (saleId, body) => request(`/cashea/sales/${saleId}`, { method: "POST", body: JSON.stringify(body) }),
    pending:      () => request("/cashea/pending"),
    settlements:  (params = {}) => request("/cashea/settlements?" + new URLSearchParams(params)),
    settle:       (body) => request("/cashea/settlements", { method: "POST", body: JSON.stringify(body) }),
    voidSettlement: (id) => request(`/cashea/settlements/${id}`, { method: "DELETE" }),
  },
  payments: {
    getAll:     (params={}) => request("/payments?"        + new URLSearchParams(params)),
    getStats:   (params={}) => request("/payments/stats?"  + new URLSearchParams(params)),
    getPending: (params={}) => request("/payments/pending?" + new URLSearchParams(params)),
    create:     (body)      => request("/payments", { method: "POST", body: JSON.stringify(body) }),
    // Un solo monto contra varias facturas del mismo cliente: el servidor lo reparte de la
    // más vieja a la más nueva y registra un cobro por factura.
    createBulk: (body)      => request("/payments/bulk", { method: "POST", body: JSON.stringify(body) }),
    remove:     (id)        => request(`/payments/${id}`, { method: "DELETE" }),
    // Deshace un cobro conjunto entero: sus partes no se pueden borrar por separado.
    removeBatch:(batchId)   => request(`/payments/batch/${encodeURIComponent(batchId)}`, { method: "DELETE" }),
  },

  // ── Series de facturación ───────────────────────────────────
  series: {
    getAll:      ()          => request("/series"),
    getMy:       (params={}) => request("/series/my?" + new URLSearchParams(params)),
    create:      (body)      => request("/series",                 { method: "POST",   body: JSON.stringify(body) }),
    update:      (id, body)  => request(`/series/${id}`,           { method: "PUT",    body: JSON.stringify(body) }),
    remove:      (id)        => request(`/series/${id}`,           { method: "DELETE" }),
    addRange:    (id, body)  => request(`/series/${id}/ranges`,    { method: "POST",   body: JSON.stringify(body) }),
    removeRange: (rangeId)   => request(`/series/ranges/${rangeId}`,{ method: "DELETE" }),
    assignUsers: (id, body)  => request(`/series/${id}/users`,     { method: "PUT",    body: JSON.stringify(body) }),
  },

  // ── Métodos de pago ─────────────────────────────────────────
  paymentMethods: {
    getAll:  ()          => request("/banks/methods"),
    create:  (body, imageFile)             => request("/banks/methods",       { method: "POST", ...bankMethodPayload(body, imageFile) }),
    update:  (id, body, imageFile, clearImage) => request(`/banks/methods/${id}`, { method: "PUT",  ...bankMethodPayload(body, imageFile, clearImage) }),
    toggle:  (id)        => request(`/banks/methods/${id}/toggle`, { method: "PUT" }),
    remove:  (id)        => request(`/banks/methods/${id}`, { method: "DELETE" }),
  },

  // ── Dashboard ────────────────────────────────────────────────
  dashboard: {
    get: (params={}) => request("/dashboard?" + new URLSearchParams(params)),
  },

  // ── Reportes ─────────────────────────────────────────────────
  reports: {
    sales:              (params = {}) => request("/reports/sales?"              + new URLSearchParams(params)),
    products:           (params = {}) => request("/reports/products?"           + new URLSearchParams(params)),
    receivables:        ()            => request("/reports/receivables"),
    purchases:          (params = {}) => request("/reports/purchases?"          + new URLSearchParams(params)),
    inventory:          (params = {}) => request("/reports/inventory?"          + new URLSearchParams(params)),
    margins:            (params = {}) => request("/reports/margins?"            + new URLSearchParams(params)),
    customersAnalysis:  (params = {}) => request("/reports/customers-analysis?" + new URLSearchParams(params)),
    audit:              (params = {}) => request("/reports/audit?"              + new URLSearchParams(params)),
    expiry:             (params = {}) => request("/reports/expiry?"             + new URLSearchParams(params)),
    // Pérdidas de inventario (merma, vencidos, robo, faltantes, transferencias) con su costo.
    mermas:             (params = {}) => request("/reports/mermas?"             + new URLSearchParams(params)),
    paymentJournals:    (params = {}) => request("/reports/payment-journals?"   + new URLSearchParams(params)),
    finance:            (params = {}) => request("/reports/finance?"            + new URLSearchParams(params)),
    libroVentas:        (params = {}) => request("/reports/libro-ventas?"       + new URLSearchParams(params)),
    libroCompras:       (params = {}) => request("/reports/libro-compras?"      + new URLSearchParams(params)),
    prescriptions:      (params = {}) => request("/reports/prescriptions?"      + new URLSearchParams(params)),
  },

  // Declaración de IVA del período (forma 30). Ver backend services/fiscal/declaracionIva.js.
  ivaDeclarations: {
    list:     ()         => request("/iva-declarations"),
    create:   (body)     => request("/iva-declarations",                 { method: "POST",   body: JSON.stringify(body) }),
    calcular: (id)       => request(`/iva-declarations/${id}/calcular`,  { method: "POST" }),
    update:   (id, body) => request(`/iva-declarations/${id}`,           { method: "PATCH",  body: JSON.stringify(body) }),
    declarar: (id)       => request(`/iva-declarations/${id}/declarar`,  { method: "POST" }),
    borrador: (id)       => request(`/iva-declarations/${id}/borrador`,  { method: "POST" }),
    pago:     (id, body) => request(`/iva-declarations/${id}/pago`,      { method: "POST",   body: JSON.stringify(body) }),
    remove:   (id)       => request(`/iva-declarations/${id}`,           { method: "DELETE" }),
  },

  cashSessions: {
    open:       (body)   => request("/cash-sessions/open",           { method: "POST", body: JSON.stringify(body) }),
    current:    (params) => request("/cash-sessions/current?"        + new URLSearchParams(params)),
    summary:    (id)     => request(`/cash-sessions/${id}/summary`),
    close:      (id, body) => request(`/cash-sessions/${id}/close`,  { method: "POST", body: JSON.stringify(body) }),
    history:    (params) => request("/cash-sessions/history?"        + new URLSearchParams(params)),
    // ¿Hay turno abierto en las sucursales de lo que se va a cobrar? { exige, sin_turno }
    turnoCobro: (warehouseIds) => request("/cash-sessions/turno-cobro?" + new URLSearchParams({ warehouse_ids: (warehouseIds || []).join(",") })),
  },

  // ── Ingresos ─────────────────────────────────────────────────
  incomes: {
    getAll:         (params={}) => request("/incomes?"              + new URLSearchParams(params)),
    getCategories:  ()          => request("/incomes/categories"),
    upsertCategory: (body)      => request("/incomes/categories",    { method: "POST", body: JSON.stringify(body) }),
    create:         (body)      => request("/incomes",               { method: "POST", body: JSON.stringify(body) }),
    void:           (id)        => request(`/incomes/${id}`,         { method: "DELETE" }),
    delete:         (id)        => request(`/incomes/${id}/permanent`, { method: "DELETE" }),
  },

  // ── Egresos ──────────────────────────────────────────────────
  expenses: {
    getAll:         (params={}) => request("/expenses?"             + new URLSearchParams(params)),
    getCategories:  ()          => request("/expenses/categories"),
    upsertCategory: (body)      => request("/expenses/categories",   { method: "POST", body: JSON.stringify(body) }),
    create:         (body)      => request("/expenses",              { method: "POST", body: JSON.stringify(body) }),
    setFiscal:      (id, body)  => request(`/expenses/${id}/fiscal`, { method: "PATCH", body: JSON.stringify(body) }),
    void:           (id)        => request(`/expenses/${id}`,           { method: "DELETE" }),
    delete:         (id)        => request(`/expenses/${id}/permanent`, { method: "DELETE" }),
  },

  // ── Conciliación bancaria ────────────────────────────────────
  reconciliation: {
    accounts:   ()                 => request("/bank-reconciliations/accounts"),
    getAll:     (params={})        => request("/bank-reconciliations?" + new URLSearchParams(params)),
    getOne:     (id)               => request(`/bank-reconciliations/${id}`),
    create:     (body)             => request("/bank-reconciliations", { method: "POST", body: JSON.stringify(body) }),
    remove:     (id)               => request(`/bank-reconciliations/${id}`, { method: "DELETE" }),
    auto:       (id)               => request(`/bank-reconciliations/${id}/auto`, { method: "POST" }),
    charges:    (id, body={})      => request(`/bank-reconciliations/${id}/charges`, { method: "POST", body: JSON.stringify(body) }),
    candidates: (id, lineId, params={}) => request(`/bank-reconciliations/${id}/lines/${lineId}/candidates?` + new URLSearchParams(params)),
    match:      (id, lineId, body) => request(`/bank-reconciliations/${id}/lines/${lineId}/match`,    { method: "POST", body: JSON.stringify(body) }),
    register:   (id, lineId, body) => request(`/bank-reconciliations/${id}/lines/${lineId}/register`, { method: "POST", body: JSON.stringify(body) }),
    ignore:     (id, lineId, body={}) => request(`/bank-reconciliations/${id}/lines/${lineId}/ignore`, { method: "POST", body: JSON.stringify(body) }),
    unmatch:    (id, lineId)       => request(`/bank-reconciliations/${id}/lines/${lineId}/unmatch`,  { method: "POST" }),
  },

  // ── Fábrica: láminas, retazos y órdenes de fabricación ───────
  factory: {
    materials:      (params={})        => request("/factory/materials?" + new URLSearchParams(params)),
    saveMaterial:   (body)             => request("/factory/materials", { method: "POST", body: JSON.stringify(body) }),
    pieces:         (params={})        => request("/factory/pieces?" + new URLSearchParams(params)),
    registerPieces: (body)             => request("/factory/pieces", { method: "POST", body: JSON.stringify(body) }),
    piece:          (id)               => request(`/factory/pieces/${id}`),
    dischargePiece: (id, body)         => request(`/factory/pieces/${id}/discharge`, { method: "POST", body: JSON.stringify(body) }),
    stages:         (params={})        => request("/factory/stages?" + new URLSearchParams(params)),
    saveStage:      (body)             => body.id
      ? request(`/factory/stages/${body.id}`, { method: "PUT", body: JSON.stringify(body) })
      : request("/factory/stages", { method: "POST", body: JSON.stringify(body) }),
    reorderStages:  (ids)              => request("/factory/stages/order", { method: "PUT", body: JSON.stringify({ ids }) }),
    deleteStage:    (id)               => request(`/factory/stages/${id}`, { method: "DELETE" }),
    presetStages:   ()                 => request("/factory/stages/presets", { method: "POST" }),
    moveStage:      (id, body)         => request(`/factory/orders/${id}/stage`, { method: "POST", body: JSON.stringify(body) }),
    evaluateRecipe: (body)             => request("/factory/recipes/evaluate", { method: "POST", body: JSON.stringify(body) }),
    recipes:        ()                 => request("/factory/recipes"),
    recipe:         (productId)        => request(`/factory/recipes/${productId}`),
    recipePreview:  (productId, params={}) => request(`/factory/recipes/${productId}/preview?` + new URLSearchParams(params)),
    saveRecipe:     (productId, body)  => request(`/factory/recipes/${productId}`, { method: "PUT", body: JSON.stringify(body) }),
    deleteRecipe:   (productId)        => request(`/factory/recipes/${productId}`, { method: "DELETE" }),
    orders:         (params={})        => request("/factory/orders?" + new URLSearchParams(params)),
    order:          (id)               => request(`/factory/orders/${id}`),
    createOrder:    (body)             => request("/factory/orders", { method: "POST", body: JSON.stringify(body) }),
    updateOrder:    (id, body)         => request(`/factory/orders/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    deliverPiece:   (id, body)         => request(`/factory/orders/${id}/pieces`, { method: "POST", body: JSON.stringify(body) }),
    cancelDelivery: (id, useId)        => request(`/factory/orders/${id}/pieces/${useId}`, { method: "DELETE" }),
    returnPiece:    (id, useId, body)  => request(`/factory/orders/${id}/pieces/${useId}/return`, { method: "POST", body: JSON.stringify(body) }),
    undoReturn:     (id, useId)        => request(`/factory/orders/${id}/pieces/${useId}/undo`, { method: "POST" }),
    addItem:        (id, body)         => request(`/factory/orders/${id}/items`, { method: "POST", body: JSON.stringify(body) }),
    removeItem:     (id, itemId)       => request(`/factory/orders/${id}/items/${itemId}`, { method: "DELETE" }),
    finish:         (id, body={})      => request(`/factory/orders/${id}/finish`, { method: "POST", body: JSON.stringify(body) }),
    reopen:         (id)               => request(`/factory/orders/${id}/reopen`, { method: "POST" }),
    cancel:         (id, body)         => request(`/factory/orders/${id}/cancel`, { method: "POST", body: JSON.stringify(body) }),
    deleteOrder:    (id)               => request(`/factory/orders/${id}`, { method: "DELETE" }),
    setPlan:        (id, body)         => request(`/factory/orders/${id}/plan`, { method: "PUT", body: JSON.stringify(body) }),
    invoice:        (id, body)         => request(`/factory/orders/${id}/invoice`, { method: "POST", body: JSON.stringify(body) }),
  },
  // Pantalla de cocina: las comandas vivas y el paso de cada una (nueva → preparando → lista
  // → entregada). Solo con companies.cocina_enabled.
  kitchen: {
    board:     (params={})     => request("/kitchen/orders?" + new URLSearchParams(params)),
    setStatus: (id, status)    => request(`/kitchen/orders/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) }),
    // Lo que la caja acaba de cobrar, a cocina (restaurante donde se paga antes de pedir).
    fromSale:  (saleId, body)  => request(`/kitchen/sales/${saleId}/ticket`, { method: "POST", body: JSON.stringify(body) }),
  },
  // Cobranza por sectores (extra por empresa): ruta del cobrador, abonos y mercancía a crédito.
  cobranza: {
    sectores:   (all = false)    => request(`/cobranza/sectores${all ? "?all=1" : ""}`),
    crearSector:   (body)        => request("/cobranza/sectores", { method: "POST", body: JSON.stringify(body) }),
    editarSector:  (id, body)    => request(`/cobranza/sectores/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    asignar:    (body)           => request("/cobranza/asignar", { method: "PUT", body: JSON.stringify(body) }),
    config:     ()               => request("/cobranza/config"),
    guardarConfig: (body)        => request("/cobranza/config", { method: "PUT", body: JSON.stringify(body) }),
    productos:  (search)         => request(`/cobranza/productos?search=${encodeURIComponent(search || "")}`),
    clientes:   (params = {})    => request("/cobranza/clientes?" + new URLSearchParams(params)),
    ficha:      (id)             => request(`/cobranza/clientes/${id}`),
    dejarBolsa: (id, body)       => request(`/cobranza/clientes/${id}/bolsas`, { method: "POST", body: JSON.stringify(body) }),
    abonar:     (id, body)       => request(`/cobranza/clientes/${id}/abonos`, { method: "POST", body: JSON.stringify(body) }),
    // Regalos: lo que hay para dar en la sucursal del cliente, darlo (o apartarlo), y los de la ruta.
    regalosOpciones: (id)        => request(`/cobranza/clientes/${id}/regalos/opciones`),
    darRegalo:  (id, body)       => request(`/cobranza/clientes/${id}/regalos`, { method: "POST", body: JSON.stringify(body) }),
    regalos:    (params = {})    => request("/cobranza/regalos?" + new URLSearchParams(params)),
    regalosExistencia: (params = {}) => request("/cobranza/regalos/existencia?" + new URLSearchParams(params)),
    entregarRegalo: (id)         => request(`/cobranza/regalos/${id}/entregar`, { method: "POST" }),
    anularRegalo:   (id, body)   => request(`/cobranza/regalos/${id}/anular`, { method: "POST", body: JSON.stringify(body) }),
  },
  // Comisiones por vendedor (extra por empresa). La caja solo usa `sellers`.
  commissions: {
    sellers:      (all = false)   => request(`/commissions/sellers${all ? "?all=1" : ""}`),
    createSeller: (body)          => request("/commissions/sellers", { method: "POST", body: JSON.stringify(body) }),
    updateSeller: (id, body)      => request(`/commissions/sellers/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    report:       (params = {})   => request("/commissions/report?" + new URLSearchParams(params)),
    statement:    (id, params={}) => request(`/commissions/sellers/${id}/statement?` + new URLSearchParams(params)),
    pay:          (id, body)      => request(`/commissions/sellers/${id}/payouts`, { method: "POST", body: JSON.stringify(body) }),
    voidPayout:   (id)            => request(`/commissions/payouts/${id}`, { method: "DELETE" }),
  },
  // Asistente con IA (extra por empresa, ver services/asistente en el backend). La respuesta
  // tarda unos segundos: el modelo puede consultar varios reportes antes de contestar.
  asistente: {
    estado:    ()     => request("/asistente/estado"),
    preguntar: (body) => request("/asistente/preguntar", { method: "POST", body: JSON.stringify(body), timeout: 90_000 }),
    consumo:   ()     => request("/asistente/consumo"),
    // Llave y modelo del proveedor (superusuario). La llave nunca vuelve: solo sus 4 últimos.
    config:        ()     => request("/asistente/config"),
    guardarConfig: (body) => request("/asistente/config", { method: "PUT", body: JSON.stringify(body) }),
    probarConfig:  ()     => request("/asistente/config/probar", { method: "POST", timeout: 15_000 }),
    // Compra desde foto: lee el documento del proveedor (hasta ~1 min) y propone las líneas.
    leerCompra:    (imagenes) => request("/asistente/leer-compra", { method: "POST", body: JSON.stringify({ imagenes }), timeout: 130_000 }),
    // Lo que la tienda confirmó (descripción del proveedor → producto) para la próxima factura.
    compraAlias:   (lineas)   => request("/asistente/compra-alias", { method: "POST", body: JSON.stringify({ lineas }) }),
  },
  // Cruce de cuentas con proveedores (services/cruces en el backend): el mismo RIF con ficha de
  // proveedor y de cliente; el cruce salda las dos deudas sin mover caja.
  cruces: {
    listar:     (params = {}) => request("/cruces?" + new URLSearchParams(params)),
    estado:     (contactoId) => request(`/cruces/contacto/${contactoId}`),
    comoCliente: (contactoId) => request(`/cruces/contacto/${contactoId}/como-cliente`, { method: "POST" }),
    cruzar:     (body)       => request("/cruces", { method: "POST", body: JSON.stringify(body) }),
    anular:     (id)         => request(`/cruces/${id}/anular`, { method: "POST" }),
  },
  // Propinas (extra por empresa, ver services/tips en el backend). El personal es el mismo de
  // Comisiones (tabla sellers), con su propia ruta y permisos.
  tips: {
    staff:        (all = false)   => request(`/tips/staff${all ? "?all=1" : ""}`),
    users:        ()              => request("/tips/users"),
    createStaff:  (body)          => request("/tips/staff", { method: "POST", body: JSON.stringify(body) }),
    updateStaff:  (id, body)      => request(`/tips/staff/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    report:       (params = {})   => request("/tips/report?" + new URLSearchParams(params)),
    statement:    (id, params={}) => request(`/tips/staff/${id}/statement?` + new URLSearchParams(params)),
    sales:        (params = {})   => request("/tips/sales?" + new URLSearchParams(params)),
    history:      (saleId)        => request(`/tips/sales/${saleId}/history`),
    reassign:     (saleId, body)  => request(`/tips/sales/${saleId}/assignee`, { method: "PUT", body: JSON.stringify(body) }),
    pay:          (id, body)      => request(`/tips/staff/${id}/payouts`, { method: "POST", body: JSON.stringify(body) }),
    payPool:      (body)          => request("/tips/pool/payouts", { method: "POST", body: JSON.stringify(body) }),
    voidPayout:   (id)            => request(`/tips/payouts/${id}`, { method: "DELETE" }),
  },
  // Nómina básica (extra por empresa, ver services/nomina en el backend). La persona es la misma
  // de Comisiones y Propinas (tabla sellers) con su sueldo y horario.
  nomina: {
    personal:      (all = false)   => request(`/nomina/personal${all ? "?all=1" : ""}`),
    crearPersona:  (body)          => request("/nomina/personal", { method: "POST", body: JSON.stringify(body) }),
    editarPersona: (id, body)      => request(`/nomina/personal/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    fichaCliente:  (id)            => request(`/nomina/personal/${id}/ficha-cliente`, { method: "POST" }),
    usuarios:      ()              => request("/nomina/usuarios"),
    resumen:       ()              => request("/nomina/resumen"),
    prepago:       (id)            => request(`/nomina/personal/${id}/prepago`),
    recibos:       (params = {})   => request("/nomina/recibos?" + new URLSearchParams(params)),
    recibo:        (id)            => request(`/nomina/recibos/${id}`),
    pagar:         (body)          => request("/nomina/recibos", { method: "POST", body: JSON.stringify(body) }),
    anularRecibo:  (id)            => request(`/nomina/recibos/${id}/anular`, { method: "POST" }),
    anticipos:     (params = {})   => request("/nomina/anticipos?" + new URLSearchParams(params)),
    crearAnticipo: (body)          => request("/nomina/anticipos", { method: "POST", body: JSON.stringify(body) }),
    anularAnticipo:(id)            => request(`/nomina/anticipos/${id}/anular`, { method: "POST" }),
  },
  // Agenda de citas (extra por empresa, ver services/agenda en el backend).
  agenda: {
    day:        (params = {})   => request("/agenda/day?" + new URLSearchParams(params)),
    slots:      (params = {})   => request("/agenda/slots?" + new URLSearchParams(params)),
    products:   (params = {})   => request("/agenda/products?" + new URLSearchParams(params)),
    create:     (body)          => request("/agenda/appointments", { method: "POST", body: JSON.stringify(body) }),
    update:     (id, body)      => request(`/agenda/appointments/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    setStatus:  (id, status)    => request(`/agenda/appointments/${id}/status`, { method: "POST", body: JSON.stringify({ status }) }),
    finish:     (id, body = {}) => request(`/agenda/appointments/${id}/finish`, { method: "POST", body: JSON.stringify(body) }),
    charge:     (id, body = {}) => request(`/agenda/appointments/${id}/charge`, { method: "POST", body: JSON.stringify(body) }),
    resources:  (params = {})   => request("/agenda/resources?" + new URLSearchParams(params)),
    createResource: (body)      => request("/agenda/resources", { method: "POST", body: JSON.stringify(body) }),
    updateResource: (id, body)  => request(`/agenda/resources/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    saveHours:  (id, hours)     => request(`/agenda/resources/${id}/hours`, { method: "PUT", body: JSON.stringify({ hours }) }),
    blocks:     (id)            => request(`/agenda/resources/${id}/blocks`),
    addBlock:   (id, body)      => request(`/agenda/resources/${id}/blocks`, { method: "POST", body: JSON.stringify(body) }),
    removeBlock: (id)           => request(`/agenda/blocks/${id}`, { method: "DELETE" }),
    services:   (params = {})   => request("/agenda/services?" + new URLSearchParams(params)),
    saveService: (id, body)     => request(`/agenda/services/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    settings:   ()              => request("/agenda/settings"),
    saveSettings: (body)        => request("/agenda/settings", { method: "PUT", body: JSON.stringify(body) }),
    setupOptions: ()            => request("/agenda/setup/options"),
    location:   (params = {})   => request("/agenda/location?" + new URLSearchParams(params)),
    saveLocation: (body)        => request("/agenda/location", { method: "PUT", body: JSON.stringify(body) }),
  },
  // Adicionales de los platos (Catálogo → Adicionales).
  addons: {
    list:   ()         => request("/addons"),
    create: (body)     => request("/addons", { method: "POST", body: JSON.stringify(body) }),
    update: (id, body) => request(`/addons/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    remove: (id)       => request(`/addons/${id}`, { method: "DELETE" }),
    // Adicionales de un plato con precio y existencia de la sucursal (caja y mesonero).
    forProduct: (id, params = {}) => request(`/addons/product/${id}?` + new URLSearchParams(params)),
    // Agotado a mano (cocina o catálogo).
    setSoldOut: (optionId, soldOut) => request(`/addons/options/${optionId}`, { method: "PATCH", body: JSON.stringify({ sold_out: soldOut }) }),
  },
  // App Recetas: fichas técnicas de los platos (costo, merma, food cost por sucursal).
  recipes: {
    list:   (params = {})     => request("/recipes?" + new URLSearchParams(params)),
    get:    (id, params = {}) => request(`/recipes/${id}?` + new URLSearchParams(params)),
    save:   (id, body)        => request(`/recipes/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    remove: (id)              => request(`/recipes/${id}`, { method: "DELETE" }),
    ingredients:      (params = {}) => request("/recipes/ingredients?" + new URLSearchParams(params)),
    createIngredient: (body)        => request("/recipes/ingredients", { method: "POST", body: JSON.stringify(body) }),
  },
  // Producción de cocina: preparaciones por tanda (la olla de sopa) y las tandas (OP-0001).
  production: {
    preparations:      (params = {})     => request("/production/preparations?" + new URLSearchParams(params)),
    preparation:       (id, params = {}) => request(`/production/preparations/${id}?` + new URLSearchParams(params)),
    createPreparation: (body)            => request("/production/preparations", { method: "POST", body: JSON.stringify(body) }),
    savePreparation:   (id, body)        => request(`/production/preparations/${id}`, { method: "PUT", body: JSON.stringify(body) }),
    removePreparation: (id)              => request(`/production/preparations/${id}`, { method: "DELETE" }),
    batches:           (params = {})     => request("/production/batches?" + new URLSearchParams(params)),
    batch:             (id)              => request(`/production/batches/${id}`),
    createBatch:       (body)            => request("/production/batches", { method: "POST", body: JSON.stringify(body) }),
    annulBatch:        (id)              => request(`/production/batches/${id}/annul`, { method: "POST" }),
  },
  // Mapa de mesas: el plano (áreas y mesas) de cada sucursal. La ocupación sale de las
  // cuentas en espera (sales.getHeld), que traen table_id.
  tables: {
    areas:      (params={})    => request("/tables/areas?" + new URLSearchParams(params)),
    createArea: (body)         => request("/tables/areas", { method: "POST", body: JSON.stringify(body) }),
    renameArea: (id, name)     => request(`/tables/areas/${id}`, { method: "PUT", body: JSON.stringify({ name }) }),
    deleteArea: (id)           => request(`/tables/areas/${id}`, { method: "DELETE" }),
    saveLayout: (id, tables)   => request(`/tables/areas/${id}/layout`, { method: "PUT", body: JSON.stringify({ tables }) }),
    // Lo del mesonero: qué mesas están ocupadas, las cuentas de una mesa y mandar una ronda.
    occupancy:  (params={})    => request("/tables/occupancy?" + new URLSearchParams(params)),
    accounts:   (id)           => request(`/tables/${id}/accounts`),
    sendRound:  (id, body)     => request(`/tables/${id}/rounds`, { method: "POST", body: JSON.stringify(body) }),
    dish:       (productId, params={}) => request(`/tables/menu/${productId}?` + new URLSearchParams(params)),
    // Antes de cobrar: cambiar de mesa (o juntar con otra cuenta), dividir y "pidió la cuenta".
    moveAccount:  (saleId, body)      => request(`/tables/accounts/${saleId}/move`,  { method: "POST", body: JSON.stringify(body) }),
    splitAccount: (saleId, items)     => request(`/tables/accounts/${saleId}/split`, { method: "POST", body: JSON.stringify({ items }) }),
    requestBill:  (saleId, requested) => request(`/tables/accounts/${saleId}/bill`,  { method: "POST", body: JSON.stringify({ requested }) }),
    // El cliente de la cuenta, desde la mesa: buscarlo, registrarlo y ponerlo (o quitarlo con null).
    findCustomers:  (q)                 => request("/tables/customers?" + new URLSearchParams({ q })),
    createCustomer: (body)              => request("/tables/customers", { method: "POST", body: JSON.stringify(body) }),
    setCustomer:    (saleId, customerId) => request(`/tables/accounts/${saleId}/customer`, { method: "PUT", body: JSON.stringify({ customer_id: customerId }) }),
    // QR de la mesa: código nuevo (el viejo deja de servir).
    newQrCode:    (tableId)           => request(`/tables/${tableId}/qr`, { method: "POST" }),
    // Pedidos que el cliente hizo desde el QR: aceptar (sale como ronda) o rechazar.
    acceptQrOrder: (id, body = {})    => request(`/tables/qr-orders/${id}/accept`, { method: "POST", body: JSON.stringify(body) }),
    rejectQrOrder: (id, reason)       => request(`/tables/qr-orders/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
  },
  companies: {
    getAll: ()          => request("/companies"),
    create: (body)      => request("/companies",       { method: "POST",   body: JSON.stringify(body) }),
    update: (id, body)  => request(`/companies/${id}`, { method: "PUT",    body: JSON.stringify(body) }),
    remove: (id)        => request(`/companies/${id}`, { method: "DELETE" }),
  },

  // ── Cotizaciones ─────────────────────────────────────────────
  quotations: {
    getAll:   (params={}) => request("/quotations?" + new URLSearchParams(params)),
    getOne:   (id)        => request(`/quotations/${id}`),
    create:   (body)      => request("/quotations",             { method: "POST",  body: JSON.stringify(body) }),
    cancel:   (id)        => request(`/quotations/${id}/cancel`,{ method: "PATCH" }),
    convert:  (id, body)  => request(`/quotations/${id}/convert`,{ method: "POST", body: JSON.stringify(body) }),
    remove:   (id)        => request(`/quotations/${id}`,       { method: "DELETE" }),
  },

  // ── Huellas de la caja ("¿cambió algo?", ver services/huellaCaja.js) ──
  huellas: {
    get: (params = {}) => request("/huellas?" + new URLSearchParams(params), { timeout: 10_000 }),
  },

  // ── Promociones ───────────────────────────────────────────────
  promotions: {
    getAll:    ()         => request("/promotions"),
    // Sin warehouse_id solo vienen las que corren en todas las sucursales.
    getActive: (params={}) => request("/promotions/active?" + new URLSearchParams(params)),
    create:    (body)     => request("/promotions",       { method: "POST",   body: JSON.stringify(body) }),
    update:    (id, body) => request(`/promotions/${id}`, { method: "PUT",    body: JSON.stringify(body) }),
    remove:    (id)       => request(`/promotions/${id}`, { method: "DELETE" }),
  },

  // ── Notas de Crédito ──────────────────────────────────────────
  creditNotes: {
    getAll: (params = {}) => request("/credit-notes?" + new URLSearchParams(params)),
    annul:  (id)          => request(`/credit-notes/${id}/annul`, { method: "PUT" }),
  },
};

// ── Catálogo público ──────────────────────────────────────────
// Usa fetch plano a propósito: request() adjunta el token de sesión y, ante un 401,
// intenta refrescarlo y puede recargar la página. Nada de eso tiene sentido para un
// cliente que solo abrió un enlace, y no queremos tocarle el localStorage.
async function publicRequest(path, options) {
  let res;
  try {
    res = await fetch(`${BASE}${path}`, options);
  } catch (err) {
    if (err.message?.toLowerCase().includes("failed to fetch") || err.name === "TypeError") {
      throw buildApiError(
        503,
        "No se pudo conectar con el servidor. Revisa tu conexión o intenta de nuevo en unos segundos.",
        "NETWORK_ERROR"
      );
    }
    throw err;
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw buildApiError(res.status, json.message, json.code, json);
  return json;
}

export const publicApi = {
  getStore: (token, params = {}) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}?` + new URLSearchParams(params)),
  getProducts: (token, params = {}) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}/products?` + new URLSearchParams(params)),
  getProduct: (token, id, params = {}) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}/products/${encodeURIComponent(id)}?` + new URLSearchParams(params)),
  identify: (token, document) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}/identify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ document }),
    }),
  myOrders: (token, document) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}/my-orders?` + new URLSearchParams({ document })),
  createOrder: (token, body) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  // Lo que cuesta el delivery al punto marcado (se cobra por distancia desde la sucursal).
  deliveryQuote: (token, params) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}/delivery-quote?` + new URLSearchParams(params)),
  // Pago de un pedido ya enviado (desde "Mis pedidos"). La cédula prueba que es suyo.
  reportPayment: (token, orderId, body) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}/orders/${encodeURIComponent(orderId)}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  // Reservar una cita (Agenda de citas): equipo y servicios de la sucursal, horas libres y reservar.
  agenda: (token, params = {}) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}/agenda?` + new URLSearchParams(params)),
  agendaSlots: (token, params = {}) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}/agenda/slots?` + new URLSearchParams(params)),
  agendaBook: (token, body) =>
    publicRequest(`/public/catalog/${encodeURIComponent(token)}/agenda/book`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  // QR de la mesa: cómo va el pedido y pedir la cuenta (por el código de la mesa).
  // `v`: la huella de lo que ya se tiene; si no cambió nada, responde { unchanged: true }.
  mesa: (token, v) => publicRequest(`/public/mesa/${encodeURIComponent(token)}${v ? `?v=${encodeURIComponent(v)}` : ""}`),
  pedirCuenta: (token) => publicRequest(`/public/mesa/${encodeURIComponent(token)}/cuenta`, { method: "POST" }),
  // Pedir desde el QR: el menú de la sucursal, los adicionales de un plato y mandar el pedido.
  mesaMenu:   (token)     => publicRequest(`/public/mesa/${encodeURIComponent(token)}/menu`),
  mesaPlato:  (token, id) => publicRequest(`/public/mesa/${encodeURIComponent(token)}/menu/${encodeURIComponent(id)}`),
  mesaPedir:  (token, body) => publicRequest(`/public/mesa/${encodeURIComponent(token)}/pedido`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }),
  // Avisos al teléfono: guardar la suscripción del navegador (y seguir la mesa) o borrarla.
  mesaAvisos:      (token, body) => publicRequest(`/public/mesa/${encodeURIComponent(token)}/avisos`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }),
  mesaQuitarAvisos: (token, endpoint) => publicRequest(`/public/mesa/${encodeURIComponent(token)}/avisos`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint }),
  }),
  // Quién es el cliente en la mesa (por el código de su aparato), "sí/no soy yo" y su cédula.
  mesaYo:          (token, device) => publicRequest(`/public/mesa/${encodeURIComponent(token)}/yo?d=${encodeURIComponent(device)}`),
  mesaConfirmar:   (token, device, yes) => publicRequest(`/public/mesa/${encodeURIComponent(token)}/yo`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ device, yes }),
  }),
  mesaIdentificar: (token, device, document) => publicRequest(`/public/mesa/${encodeURIComponent(token)}/identificar`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ device, document }),
  }),
};