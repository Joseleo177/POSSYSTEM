/**
 * Corre las pruebas de dinero (tests/dinero/*.test.js) contra una base recién creada.
 *
 *   FILTRO=cobros node tests/correr.js     solo los archivos cuyo nombre contiene "cobros"
 *   SIN_PREPARAR=1 node tests/correr.js    reutiliza la base (más rápido al iterar)
 *   SEMILLA=1234 node tests/correr.js      repite los mismos casos al azar
 *
 * Se lanza desde Windows con pruebas.ps1, en la raíz del repositorio.
 */
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const dir = path.join(__dirname, "dinero");
const filtro = (process.env.FILTRO || "").toLowerCase();
const archivos = fs.readdirSync(dir)
  .filter((f) => f.endsWith(".test.js") && f.toLowerCase().includes(filtro))
  .sort()
  .map((f) => path.join(dir, f));

if (!archivos.length) {
  console.error(`Ninguna prueba coincide con "${filtro}".`);
  process.exit(1);
}

if (process.env.SIN_PREPARAR !== "1") {
  const prep = spawnSync(process.execPath, [path.join(__dirname, "preparar-base.js")], { stdio: "inherit" });
  if (prep.status !== 0) process.exit(prep.status || 1);
}

// Una a la vez: cada archivo crea sus propias empresas, pero el orden fijo hace que un fallo se
// pueda repetir tal cual.
const r = spawnSync(process.execPath, [
  "--test", "--test-concurrency=1", "--test-force-exit", "--test-reporter=spec", ...archivos,
], { stdio: "inherit", env: process.env });
process.exit(r.status ?? 1);
