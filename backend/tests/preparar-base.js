/**
 * Deja lista la base de las pruebas: la borra, la crea vacía y corre todas las migraciones.
 *
 * Solo trabaja sobre una base cuyo nombre termina en "_test". Es la única defensa contra
 * borrar la de desarrollo por un DB_NAME mal puesto, así que no se relaja.
 */
const { execSync } = require("child_process");
const { Client } = require("pg");

const nombre = process.env.DB_NAME || "";
if (!/_test$/.test(nombre)) {
  console.error(`Las pruebas solo corren contra una base terminada en _test (DB_NAME=${nombre || "vacío"}).`);
  process.exit(1);
}

(async () => {
  const admin = new Client({
    host: process.env.DB_HOST || "db",
    port: parseInt(process.env.DB_PORT || "5432", 10),
    user: process.env.DB_USER || "posuser",
    password: process.env.DB_PASSWORD || "pospassword",
    database: "postgres",
  });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${nombre}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${nombre}"`);
  await admin.end();

  execSync("npx sequelize-cli db:migrate", { stdio: ["ignore", "ignore", "inherit"], env: process.env });
  console.log(`Base ${nombre} lista.`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
