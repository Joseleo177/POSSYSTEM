/**
 * Carga los helpers de dinero del FRONTEND (los mismos archivos que corre la caja) para
 * compararlos con el servidor. Son módulos ES sin React: se copian a una carpeta temporal
 * marcada como módulo y se importan desde Node.
 *
 * El contenedor de pruebas monta frontend/src en /frontend/src (ver pruebas.ps1). Fuera de
 * Docker se busca al lado del backend.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const ARCHIVOS = ["currency.js", "cartTotals.js", "precioMayor.js"];
let cache = null;

async function cargarFrontend() {
  if (cache) return cache;
  const raiz = [process.env.FRONTEND_SRC, "/frontend/src", path.resolve(__dirname, "../../../../frontend/src")]
    .find((p) => p && fs.existsSync(path.join(p, "helpers", "currency.js")));
  if (!raiz) throw new Error("No encuentro frontend/src: monta la carpeta en /frontend/src o define FRONTEND_SRC");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nxus-front-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
  for (const f of ARCHIVOS) fs.copyFileSync(path.join(raiz, "helpers", f), path.join(dir, f));
  const importar = (f) => import(pathToFileURL(path.join(dir, f)).href);

  cache = {
    currency: await importar("currency.js"),
    carrito: await importar("cartTotals.js"),
    mayor: await importar("precioMayor.js"),
  };
  return cache;
}

module.exports = { cargarFrontend };
