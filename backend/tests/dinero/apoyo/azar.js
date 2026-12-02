/**
 * Azar reproducible. Cada corrida imprime su semilla; con SEMILLA=<n> se repite exactamente la
 * misma secuencia de carritos, tasas y cobros para depurar un fallo.
 */
const SEMILLA = parseInt(process.env.SEMILLA || String(Date.now() % 2147483647), 10);

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function crearAzar(semilla = SEMILLA) {
  const r = mulberry32(semilla);
  const az = {
    semilla,
    num: (min, max) => min + r() * (max - min),
    ent: (min, max) => Math.floor(min + r() * (max - min + 1)),
    elegir: (lista) => lista[Math.floor(r() * lista.length)],
    prob: (p) => r() < p,
    // Precio realista: a veces redondo (12.50), a veces con los 5 decimales que deja un margen
    // calculado (4.06569), que es donde aparecen los céntimos de diferencia.
    precio: () => {
      const base = az.elegir([0.35, 1, 2.5, 4.06569, 7.333, 12.5, 19.99, 0.9999, 33.12345, 150]);
      return az.prob(0.5) ? base : parseFloat(az.num(0.1, 80).toFixed(az.elegir([2, 3, 5])));
    },
    // Tasas del bolívar con las que ha trabajado el sistema: enteras, con 2 y con 4 decimales.
    tasa: () => az.elegir([36.5, 40.1234, 845, 859.06, 884.75, 737.88, 52.3, parseFloat(az.num(30, 1200).toFixed(4))]),
  };
  return az;
}

module.exports = { crearAzar, SEMILLA };
