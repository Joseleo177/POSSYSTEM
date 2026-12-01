'use strict';

// Fusionar contactos duplicados (01-12-2026, migración 20261201100000-fusion-contactos).
//
// La misma persona cargada dos veces, casi siempre por un documento mal escrito. Un CONTACTO
// puede ser una ficha (cliente o proveedor) o dos con el mismo RIF (cliente y proveedor a la vez,
// ver services/cruces), así que dos contactos duplicados pueden ser hasta cuatro fichas.
//
// La regla es ficha con ficha del MISMO tipo, porque los saldos dependen del tipo:
//  - Los dos tienen ficha de ese tipo: todo lo del duplicado se muda a la que se conserva y la
//    ficha duplicada se borra ('unida').
//  - Solo la tiene el duplicado: esa ficha pasa a ser del contacto que se conserva, con su
//    nombre y su documento ('pasada'). No se muda nada: conserva su id.
//
// No cambia montos, pagos, fechas ni números de factura: solo de quién son. Todo va en una
// transacción y al final se comprueba que los totales den lo mismo que antes; si no, no se
// guarda nada. No tiene botón de deshacer: el rastro queda en contactos_fusionados.
//
// Lo fiscal: la venta no guarda el documento con que se emitió (el libro de ventas lo lee de la
// ficha), así que las facturas del duplicado pasan a salir con el documento que se conserva. Se
// avisa y hay que confirmarlo. Las compras fiscales sí guardan su propio RIF y no cambian.

const crypto = require("crypto");
const { sequelize, Sequelize } = require("../../models");
const { visibleWarehouseIds } = require("../../middleware/auth");

const TIPOS = ["cliente", "proveedor"];
const TZ = process.env.DB_TIMEZONE || "America/Caracas";
const fail = (message, status = 400) => Object.assign(new Error(message), { status, isOperational: true });
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const select = (sql, replacements, transaction) =>
  sequelize.query(sql, { replacements, type: Sequelize.QueryTypes.SELECT, transaction });
const run = (sql, replacements, transaction) => sequelize.query(sql, { replacements, transaction });

// Dónde se guarda un contacto. A esta lista se suman las llaves foráneas que haya en la base
// (ver referencias): si una tabla nueva apunta a customers y nadie la agrega aquí, igual se muda.
// La lista hace falta porque algunas columnas no tienen llave foránea.
const CONOCIDAS = [
  ["sales", "customer_id"], ["payments", "customer_id"], ["purchases", "supplier_id"],
  ["quotations", "customer_id"], ["customer_credit_movements", "customer_id"],
  ["cruces_cuentas", "proveedor_id"], ["cruces_cuentas", "cliente_id"],
  ["appointments", "customer_id"], ["cobranza_regalos", "customer_id"],
  ["customer_devices", "customer_id"], ["push_subscriptions", "customer_id"],
  ["fabrication_orders", "customer_id"], ["cash_advances", "customer_id"],
  ["payment_reports", "customer_id"], ["web_order_rejections", "customer_id"],
];

async function referencias(t) {
  const existentes = await select(
    `SELECT table_name AS tabla, column_name AS columna FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN (:tablas)`,
    { tablas: [...new Set(CONOCIDAS.map(([tabla]) => tabla))] }, t);
  const hay = new Set(existentes.map(e => `${e.tabla}.${e.columna}`));
  const llaves = await select(
    `SELECT k.relname AS tabla, a.attname AS columna
       FROM pg_constraint c
       JOIN pg_class k ON k.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = k.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND c.confrelid = 'public.customers'::regclass
        AND n.nspname = 'public' AND array_length(c.conkey, 1) = 1`, {}, t);
  const todas = new Map();
  for (const [tabla, columna] of CONOCIDAS) {
    if (hay.has(`${tabla}.${columna}`)) todas.set(`${tabla}.${columna}`, { tabla, columna });
  }
  for (const l of llaves) todas.set(`${l.tabla}.${l.columna}`, l);
  return [...todas.values()];
}

// Los nombres salen del catálogo de la base o de la lista de arriba, nunca de la petición.
const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;

// Muda todo lo que apunta a una ficha hacia otra. Devuelve los ids movidos por tabla.columna.
async function mudar(origen, destino, refs, t) {
  const movidos = {};
  for (const { tabla, columna } of refs) {
    const filas = await select(
      `UPDATE public.${ident(tabla)} AS x SET ${ident(columna)} = :destino
        WHERE x.${ident(columna)} = :origen RETURNING to_jsonb(x)->>'id' AS id`,
      { origen, destino }, t);
    if (filas.length) movidos[`${tabla}.${columna}`] = filas.map(f => Number(f.id) || f.id);
  }
  return movidos;
}

// Las fichas de un contacto: la pedida y, si la tiene, la otra (mismo RIF exacto, el otro tipo;
// el criterio de Contactos y del cruce, ver customerService).
async function fichasDe(companyId, id, t) {
  const n = parseInt(id, 10);
  if (!n) throw fail("Contacto inválido");
  const filas = await select(
    `SELECT c.* FROM customers c
      WHERE c.company_id = :cid
        AND (c.id = :id OR EXISTS (
          SELECT 1 FROM customers b
           WHERE b.id = :id AND b.company_id = :cid AND b.rif <> '' AND b.rif = c.rif AND b.type <> c.type))
      ORDER BY c.id`,
    { cid: companyId, id: n }, t);
  const elegida = filas.find(f => f.id === n);
  if (!elegida) throw fail("Ese contacto ya no existe. Puede que ya lo hayan fusionado: vuelve a buscarlo.", 404);
  const fichas = {};
  for (const tipo of TIPOS) {
    fichas[tipo] = elegida.type === tipo ? elegida : filas.find(f => f.type === tipo) || null;
  }
  return { elegida, fichas, lista: TIPOS.map(tipo => fichas[tipo]).filter(Boolean) };
}

// Documentos y saldos de una ficha en TODAS las sucursales, con la misma cuenta de la lista de
// Contactos (customerService.getAll): si no, la vista previa diría una cifra y la lista otra.
async function cuentas(ficha, t) {
  if (!ficha) return null;
  if (ficha.type === "proveedor") {
    const [r] = await select(
      `SELECT (SELECT COUNT(*) FROM purchases p WHERE p.supplier_id = :id)::int AS documentos,
              (SELECT COALESCE(SUM(p.total - COALESCE((SELECT SUM(pp.amount) FROM purchase_payments pp WHERE pp.purchase_id = p.id), 0)), 0)
                 FROM purchases p WHERE p.supplier_id = :id AND p.payment_status IN ('pendiente','parcial'))::float AS saldo,
              (SELECT credit_balance FROM customers WHERE id = :id)::float AS a_favor`, { id: ficha.id }, t);
    return r;
  }
  const [r] = await select(
    `SELECT (SELECT COUNT(*) FROM sales s WHERE s.customer_id = :id AND s.is_prior_debt IS NOT TRUE)::int AS documentos,
            (SELECT COALESCE(SUM(s.total - s.forgiven_amount - COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.sale_id = s.id), 0)), 0)
               FROM sales s WHERE s.customer_id = :id AND s.status IN ('borrador','pendiente','parcial'))::float AS saldo,
            (SELECT credit_balance FROM customers WHERE id = :id)::float AS a_favor`, { id: ficha.id }, t);
  return r;
}

const sumar = (a, b) => (!a && !b ? null : {
  documentos: (a?.documentos || 0) + (b?.documentos || 0),
  saldo: (a?.saldo || 0) + (b?.saldo || 0),
  a_favor: (a?.a_favor || 0) + (b?.a_favor || 0),
});
const redondear = (c) => (c ? { documentos: c.documentos, saldo: r2(c.saldo), a_favor: r2(c.a_favor) } : null);

// La fusión junta lo de todas las sucursales y la vista previa lo muestra: quien no las maneja
// todas solo puede fusionar contactos cuyos documentos sean de las suyas.
async function assertSucursales(req, ids, t) {
  const propias = await visibleWarehouseIds(req);
  if (propias === null) return;
  const lista = propias.length ? propias : [0];
  const [r] = await select(
    `SELECT EXISTS (SELECT 1 FROM sales     WHERE customer_id IN (:ids) AND warehouse_id NOT IN (:propias))
         OR EXISTS (SELECT 1 FROM purchases WHERE supplier_id IN (:ids) AND warehouse_id NOT IN (:propias))
         OR EXISTS (SELECT 1 FROM customer_credit_movements WHERE customer_id IN (:ids) AND warehouse_id NOT IN (:propias)) AS ajeno`,
    { ids, propias: lista }, t);
  if (r.ajeno) throw fail("Estos contactos tienen documentos en sucursales que no manejas. Pídele a un administrador que los fusione.", 403);
}

// Con qué nombre sale una ficha en el libro de ventas.
const nombreFiscal = (ficha, nombre) => ficha.tax_name || nombre;
const textoPlazo = (dias, tipo) =>
  (dias === null || dias === undefined
    ? (tipo === "cliente" ? "el general de la tienda" : "de contado")
    : dias > 0 ? `${dias} ${dias === 1 ? "día" : "días"}` : "de contado");

// Todo lo que haría la fusión, sin tocar nada. Lo usan la vista previa y la fusión misma.
async function armarPlan(req, conservarId, duplicadoId, t) {
  const cid = req.company_id;
  const conservar = await fichasDe(cid, conservarId, t);
  const duplicado = await fichasDe(cid, duplicadoId, t);
  const idsConservar = new Set(conservar.lista.map(f => f.id));
  if (duplicado.lista.some(f => idsConservar.has(f.id))) throw fail("Es el mismo contacto: elige otro para fusionar.");
  const ids = [...idsConservar, ...duplicado.lista.map(f => f.id)].sort((a, b) => a - b);
  await assertSucursales(req, ids, t);

  const [empresa] = await select(
    `SELECT iva_enabled, mayor_enabled, cobranza_enabled FROM companies WHERE id = :cid`, { cid }, t);

  // Los datos que quedan: los del contacto que se conserva y, donde no tenga, los del duplicado.
  const orden = [conservar.elegida, ...conservar.lista, duplicado.elegida, ...duplicado.lista];
  const primero = (campo) => orden.map(f => f[campo]).find(v => v !== null && v !== undefined && v !== "") ?? null;
  const datos = {
    name: conservar.elegida.name, rif: primero("rif"),
    phone: primero("phone"), email: primero("email"), address: primero("address"),
  };

  const pasos = [];
  for (const tipo of TIPOS) {
    const origen = duplicado.fichas[tipo];
    if (!origen) continue;
    const destino = conservar.fichas[tipo];
    pasos.push(destino ? { accion: "unida", tipo, origen, destino } : { accion: "pasada", tipo, origen, destino: origen });
  }
  // Sin documento, la ficha que pasa no quedaría unida a la otra: serían dos contactos todavía.
  if (!datos.rif && pasos.some(p => p.accion === "pasada")) {
    throw fail("Ponle la cédula o el RIF al contacto que se conserva antes de fusionarlos.");
  }

  const c = {}, d = {};
  for (const tipo of TIPOS) {
    c[tipo] = await cuentas(conservar.fichas[tipo], t);
    d[tipo] = await cuentas(duplicado.fichas[tipo], t);
  }

  // Ajustes de la ficha que no coinciden: se dice cuál queda.
  const avisos = [];
  for (const { accion, tipo, origen, destino } of pasos) {
    if (accion !== "unida") continue;
    if ((origen.credit_days ?? null) !== (destino.credit_days ?? null)) {
      avisos.push(`Plazo de pago como ${tipo}: queda en ${textoPlazo(destino.credit_days ?? origen.credit_days, tipo)}.`);
    }
    if (tipo === "cliente" && empresa?.mayor_enabled && origen.price_level !== destino.price_level) {
      avisos.push(`Precio: queda como cliente ${destino.price_level === "mayor" ? "mayorista" : "al detal"}.`);
    }
    if (tipo === "cliente" && empresa?.cobranza_enabled && origen.sector_id && destino.sector_id && origen.sector_id !== destino.sector_id) {
      avisos.push("Cobranza: queda en el sector del contacto que se conserva.");
    }
  }

  // Facturas que cambiarían de documento o de nombre: las que pasaron por la máquina fiscal y, si
  // la empresa lleva IVA, todas las que salen en el libro de ventas.
  const cambian = [];
  for (const { accion, tipo, origen, destino } of pasos) {
    if (tipo !== "cliente") continue;
    const nombre = accion === "unida" ? nombreFiscal(destino, destino.name) : nombreFiscal(origen, datos.name);
    if (origen.rif !== datos.rif || nombreFiscal(origen, origen.name) !== nombre) cambian.push(origen.id);
  }
  if (conservar.fichas.cliente && conservar.fichas.cliente.rif !== datos.rif) cambian.push(conservar.fichas.cliente.id);
  let facturas_fiscales = 0;
  if (cambian.length) {
    const [f] = await select(
      `SELECT COUNT(*)::int AS n FROM sales
        WHERE customer_id IN (:cambian) AND is_prior_debt IS NOT TRUE
          AND (fiscal_number IS NOT NULL OR (:iva AND invoice_number IS NOT NULL))`,
      { cambian, iva: !!empresa?.iva_enabled }, t);
    facturas_fiscales = f.n;
  }

  return { conservar, duplicado, ids, datos, pasos, cuentas: { conservar: c, duplicado: d }, avisos, facturas_fiscales };
}

const resumen = ({ elegida, lista }, cu) => ({
  id: elegida.id, name: elegida.name, rif: elegida.rif || null,
  tipos: lista.map(f => f.type),
  cliente: redondear(cu.cliente), proveedor: redondear(cu.proveedor),
});

async function vistaPrevia(req, conservarId, duplicadoId) {
  const plan = await armarPlan(req, conservarId, duplicadoId);
  const { conservar, duplicado } = plan.cuentas;
  return {
    conservar: resumen(plan.conservar, conservar),
    duplicado: resumen(plan.duplicado, duplicado),
    resultado: {
      ...plan.datos,
      cliente: redondear(sumar(conservar.cliente, duplicado.cliente)),
      proveedor: redondear(sumar(conservar.proveedor, duplicado.proveedor)),
    },
    avisos: plan.avisos,
    facturas_fiscales: plan.facturas_fiscales,
  };
}

async function fusionar(req, conservarId, { duplicado_id, confirmo_fiscal } = {}) {
  const cid = req.company_id;
  const hoy = new Intl.DateTimeFormat("es-VE", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date());

  return sequelize.transaction(async (t) => {
    // Se bloquean las fichas, en orden de id (dos fusiones cruzadas no se traban), y se vuelve a
    // armar el plan con ellas bloqueadas: una venta o un cobro nuevo a estos contactos espera.
    const previo = await armarPlan(req, conservarId, duplicado_id, t);
    await select(`SELECT id FROM customers WHERE id IN (:ids) AND company_id = :cid ORDER BY id FOR UPDATE`, { ids: previo.ids, cid }, t);
    const plan = await armarPlan(req, conservarId, duplicado_id, t);
    if (plan.ids.join() !== previo.ids.join()) throw fail("Estos contactos cambiaron mientras los fusionabas. Vuelve a intentarlo.", 409);
    if (plan.facturas_fiscales > 0 && confirmo_fiscal !== true) {
      throw fail("El duplicado tiene facturas fiscales: confirma que las revisaste antes de fusionar.", 409);
    }

    const refs = await referencias(t);
    const lote = crypto.randomUUID();
    const registrar = (p, movidos) => run(
      `INSERT INTO contactos_fusionados (company_id, lote, accion, origen_id, destino_id, antes, destino_antes, movidos, employee_id)
       VALUES (:cid, :lote, :accion, :origen, :destino, CAST(:antes AS jsonb), CAST(:destinoAntes AS jsonb), CAST(:movidos AS jsonb), :eid)`,
      {
        cid, lote, accion: p.accion, origen: p.origen.id, destino: p.destino.id,
        antes: JSON.stringify(p.origen),
        destinoAntes: p.accion === "unida" ? JSON.stringify(p.destino) : null,
        movidos: JSON.stringify(movidos), eid: req.employee?.id || null,
      }, t);
    const nota = (p) => [
      p.accion === "unida" ? p.destino.notes : null, p.origen.notes,
      `Se fusionó con ${p.origen.name} (${p.origen.rif || "sin documento"}) el ${hoy}.`,
    ].filter(Boolean).join("\n");

    // 1. Lo del mismo tipo se muda y la ficha duplicada se borra. Va primero: libera su documento
    //    y su correo, que son únicos por tipo.
    for (const p of plan.pasos.filter(x => x.accion === "unida")) {
      const movidos = await mudar(p.origen.id, p.destino.id, refs, t);
      await run(
        `UPDATE customers SET credit_balance = credit_balance + :favor,
                credit_days = COALESCE(credit_days, :dias), sector_id = COALESCE(sector_id, :sector),
                tax_name = COALESCE(NULLIF(tax_name, ''), :fiscal), notes = :notas
          WHERE id = :id AND company_id = :cid`,
        {
          favor: p.origen.credit_balance || 0, dias: p.origen.credit_days ?? null, sector: p.origen.sector_id ?? null,
          // Solo el proveedor usa razón social; en el cliente cambiaría el nombre de sus facturas.
          fiscal: p.tipo === "proveedor" ? p.origen.tax_name || null : null,
          notas: nota(p), id: p.destino.id, cid,
        }, t);
      // Una fusión anterior que terminaba en esta ficha ahora termina en la que se conserva.
      await run(
        `UPDATE contactos_fusionados SET destino_id = :destino
          WHERE company_id = :cid AND destino_id = :origen AND accion = 'unida'`,
        { destino: p.destino.id, origen: p.origen.id, cid }, t);
      await run(`DELETE FROM customers WHERE id = :id AND company_id = :cid`, { id: p.origen.id, cid }, t);
      await registrar(p, movidos);
    }

    // 2. Las fichas que quedan comparten los datos del contacto. Un dato que ya tenía una ficha
    //    del contacto que se conserva no se pisa; la que viene del duplicado toma los del conservado.
    const pasadas = plan.pasos.filter(x => x.accion === "pasada");
    const quedan = [
      ...plan.conservar.lista.map(f => ({ ficha: f, propia: true })),
      ...pasadas.map(p => ({ ficha: p.origen, propia: false, paso: p })),
    ];
    for (const { ficha, propia, paso } of quedan) {
      const valor = (campo) => (propia ? ficha[campo] || plan.datos[campo] : plan.datos[campo]) || null;
      let email = valor("email");
      // El correo también es único por tipo. Si ya lo usa otro contacto, la ficha se queda como
      // estaba: un correo repetido no es razón para no fusionar.
      if (email && email !== ficha.email) {
        const [otro] = await select(
          `SELECT id FROM customers WHERE company_id = :cid AND type = :tipo AND email = :email AND id <> :id LIMIT 1`,
          { cid, tipo: ficha.type, email, id: ficha.id }, t);
        if (otro) email = ficha.email || null;
      }
      await run(
        `UPDATE customers SET name = :name, rif = :rif, phone = :phone, email = :email, address = :address
                ${paso ? ", notes = :notas" : ""}
          WHERE id = :id AND company_id = :cid`,
        {
          name: propia ? ficha.name : plan.datos.name, rif: plan.datos.rif,
          phone: valor("phone"), email, address: valor("address"),
          ...(paso ? { notas: nota(paso) } : {}), id: ficha.id, cid,
        }, t);
      if (paso) await registrar(paso, {});
    }

    // 3. Comprobación: el contacto que queda tiene exactamente lo que tenían los dos.
    const final = await fichasDe(cid, plan.conservar.elegida.id, t);
    for (const tipo of TIPOS) {
      const antes = sumar(plan.cuentas.conservar[tipo], plan.cuentas.duplicado[tipo]);
      const ahora = await cuentas(final.fichas[tipo], t);
      const cuadra = (!antes && !ahora) || (antes && ahora
        && antes.documentos === ahora.documentos
        && Math.abs(antes.saldo - ahora.saldo) < 0.001
        && Math.abs(antes.a_favor - ahora.a_favor) < 0.001);
      if (!cuadra) {
        console.error("[fusion] no cuadra", { tipo, antes, ahora, ids: plan.ids });
        throw fail("Los totales no cuadraron al unir los contactos, así que no se cambió nada. Vuelve a intentarlo.", 409);
      }
    }

    return { contacto_id: plan.conservar.elegida.id, name: plan.datos.name, rif: plan.datos.rif };
  });
}

module.exports = { vistaPrevia, fusionar };
