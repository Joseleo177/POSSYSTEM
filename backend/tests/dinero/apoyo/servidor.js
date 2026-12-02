/**
 * La API real, con todos sus middlewares (auth, tenant, permisos), escuchando en un puerto libre
 * dentro del mismo proceso de la prueba. Nada de mocks: lo que pasa aquí pasa en la caja.
 */
process.env.SIN_PUERTO = "1";
const app = require("../../../src/index");
const { sequelize } = require("../../../src/models");

let server = null;
let base = null;

async function iniciar() {
  if (server) return;
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
}

async function cerrar() {
  if (server) await new Promise((resolve) => server.close(resolve));
  server = null;
  await sequelize.close().catch(() => {});
}

// Cliente HTTP con el token de un empleado. Devuelve { status, ...cuerpo } y nunca lanza: las
// pruebas deciden si un error es lo esperado.
function cliente(token, { sucursales } = {}) {
  const pedir = async (method, path, body) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (sucursales) headers["X-Sucursales"] = String(sucursales);
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = {};
    try { json = await r.json(); } catch { /* sin cuerpo */ }
    return { status: r.status, ...json };
  };
  return {
    get: (p) => pedir("GET", p),
    post: (p, b = {}) => pedir("POST", p, b),
    put: (p, b = {}) => pedir("PUT", p, b),
    patch: (p, b = {}) => pedir("PATCH", p, b),
    del: (p, b) => pedir("DELETE", p, b),
  };
}

// La respuesta tiene que haber salido bien; si no, la prueba se cae con el mensaje del servidor.
function exigir(r, que = "petición") {
  if (!r || r.ok === false || r.status >= 400) {
    throw new Error(`${que} falló: ${r?.status} ${r?.message || JSON.stringify(r).slice(0, 300)}`);
  }
  return r;
}

module.exports = { iniciar, cerrar, cliente, exigir, sequelize };
