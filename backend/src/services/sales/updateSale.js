const {
  Sale,
  SaleItem,
  Product,
  ProductComboItem,
  ProductStock,
  Serie,
  sequelize,
} = require("./shared");
const getOneSale = require("./getOneSale");
const { cargarPromosActivas, calcLineDiscount } = require("./promoDiscounts");
const { cargarMayor, decidirMayor } = require("./precioMayor");
const { leerDescuentoLinea, calcDescuentoLinea, assertDescuentosPermitidos } = require("./lineDiscount");
const { leerTasaDivisas } = require("./fxRate");
const { assertTable } = require("../tables");
const { sellerForSale } = require("../commissions");
const { propinaDeVenta } = require("../tips");
const { assertWarehouseAccess } = require("../../middleware/auth");
const { vendeSinInsumo, fichaEnCero, fotoConsumo, consumoDeLinea } = require("../products/recipeStock");

const bad = (msg, status = 400, code = null) => Object.assign(new Error(msg), { status, code });

// Códigos que la caja necesita distinguir sin leer el texto del mensaje: significan "esta
// cuenta ya no se puede seguir editando porque otra caja la tocó". Con ellos el POS puede
// rehacer el carrito como venta nueva en vez de dejar al cajero atascado.
const GONE = "SALE_GONE";               // la eliminaron (una cuenta en espera se borra de verdad)
const NOT_EDITABLE = "SALE_NOT_EDITABLE"; // ya la cobraron: dejó de estar en borrador/espera

// Deja el stock total del producto igual a la suma de sus existencias por almacén. Se llama
// después de cada movimiento porque products.stock es un acumulado, no la fuente de verdad.
async function syncTotalStock(productId, transaction) {
  const totalStock = await ProductStock.sum("qty", { where: { product_id: productId }, transaction });
  await Product.update({ stock: totalStock || 0 }, { where: { id: productId }, transaction });
}

module.exports = async function updateSale(saleId, body, req) {
  const { discount_amount, service_charge, service_charge_label } = body;
  // `append`: líneas que se SUMAN a las que ya tiene la cuenta, en vez de reemplazarlas. Es la
  // ronda del mesonero (services/tables.js). Las líneas actuales se leen más abajo, con la venta
  // ya bloqueada: si se leyeran antes, dos rondas a la misma mesa al mismo tiempo se pisarían y
  // una quedaría en la cocina sin cobrarse.
  const append = Array.isArray(body.append) ? body.append : null;
  let items = append ? null : body.items;

  if (!append && !items?.length) throw bad("Debes incluir al menos un producto");
  if (append && !append.length) throw bad("La ronda está vacía");

  const transaction = await sequelize.transaction();
  try {
    // El bloqueo va sin include: Postgres rechaza `SELECT ... FOR UPDATE` cuando la
    // consulta trae un LEFT JOIN ("FOR UPDATE cannot be applied to the nullable side of
    // an outer join"), y un include hasMany sin `required: true` genera exactamente eso.
    // Las líneas se leen aparte, dentro de la misma transacción.
    const sale = await Sale.findByPk(saleId, { transaction, lock: true });

    if (!sale) throw bad("Esta cuenta ya no existe: otra caja la eliminó.", 404, GONE);
    // Editar una cuenta mueve inventario del almacén de la venta.
    await assertWarehouseAccess(req, sale.warehouse_id, { optional: true });
    // 'espera' entra aquí junto a 'borrador': es el caso de agregar rondas a una cuenta
    // abierta. Ambos comparten lo esencial — todavía no tienen correlativo asignado.
    if (!["borrador", "espera"].includes(sale.status)) {
      throw bad("Esta cuenta ya fue cobrada desde otra caja y no se puede seguir editando.", 400, NOT_EDITABLE);
    }

    const warehouseId = sale.warehouse_id;

    // Ronda INCREMENTAL (append): lo que ya estaba no se toca. Antes la ronda rehacía la cuenta
    // entera —reponía todo, borraba las líneas y las volvía a crear y descontar—, y bloqueaba en
    // el camino la ficha de cada insumo: en hora pico las rondas de mesas distintas hacían fila
    // por el mismo candado (la papa, el aceite) y una mesa grande eran cientos de consultas. Ahora
    // solo se procesan las líneas nuevas, al precio de la sucursal y sin descuento manual (null
    // explícito), y el total se suma sobre el que ya tenía. La caja, al cobrar, sigue rehaciendo
    // la cuenta completa (sin append), así que el total final se recalcula como siempre.
    const previousItems = append ? [] : await SaleItem.findAll({ where: { sale_id: saleId }, transaction, order: [["id", "ASC"]] });
    if (append) {
      items = append.map(it => ({ product_id: it.product_id, qty: it.qty, note: it.note, seat: it.seat ?? null, line_discount: null }));
    }

    // ── Devolver al inventario lo que la venta tenía apartado ──
    // Un combo no descuenta de sí mismo: al venderlo se restaron sus ingredientes (ver
    // createSale y acceptWebOrder), así que aquí hay que devolver esos mismos ingredientes.
    // Restaurar sobre el combo dejaba los componentes descontados para siempre — y como la
    // validación de más abajo solo mira los productos nuevos, bastaba con quitar el combo
    // del carrito para perder inventario sin ningún aviso.
    //
    // Se devuelve lo que la línea descontó (su foto), no la receta de hoy: si el chef cambió
    // los gramos entre una ronda y otra, devolver con la receta nueva descuadraba el insumo.
    for (const item of previousItems) {
      if (!item.product_id) continue;
      const product = await Product.findByPk(item.product_id, { transaction });
      const consumo = await consumoDeLinea(item, product, sale.created_at, transaction);
      if (consumo) {
        for (const cItem of consumo) {
          const qtyToRestore = parseFloat(item.quantity) * parseFloat(cItem.quantity);
          const [stockEntry] = await ProductStock.findOrCreate({
            where: { warehouse_id: warehouseId, product_id: cItem.product_id },
            defaults: { qty: 0 },
            transaction,
            lock: true,
          });
          await stockEntry.increment("qty", { by: qtyToRestore, transaction });
          await syncTotalStock(cItem.product_id, transaction);
        }
        continue;
      }
      if (!product || product.is_service) continue;

      const stockEntry = await ProductStock.findOne({
        where: { warehouse_id: warehouseId, product_id: item.product_id },
        transaction,
        lock: true,
      });
      if (stockEntry) {
        await stockEntry.increment("qty", { by: parseFloat(item.quantity), transaction });
        await syncTotalStock(item.product_id, transaction);
      }
    }

    // Delete all existing items (una ronda incremental no borra nada)
    if (!append) await SaleItem.destroy({ where: { sale_id: saleId }, transaction });

    // ── Volver a apartar el inventario según el carrito nuevo ──
    // Igual criterio que createSale.js: $ acumula con el precio redondeado a 2 decimales
    // (cant×precio mostrado = total mostrado); SaleItem.price guarda precisión completa
    // (base para sale_items.subtotal, usado en la conversión a Bs).
    const round2 = n => Math.round((parseFloat(n) || 0) * 100) / 100;

    // Las promociones también valen en una cuenta en espera. Antes esta ruta las ignoraba: el
    // carrito mostraba el descuento —lo calcula igual para cualquier venta— y la factura de la
    // mesa salía por el total sin rebajar. Se resuelven contra las vigentes AHORA, que es lo
    // que la caja tiene en pantalla al cobrar, no las de cuando se abrió la cuenta.
    const activePromos = await cargarPromosActivas(warehouseId, transaction);

    // Descuento manual que ya tenía cada producto de la cuenta. Quien reescribe la cuenta sin
    // hablar de descuentos (la vista BARRA suma una ronda) no debe borrarlo: una línea que no
    // trae `line_discount` conserva el suyo, y solo un `null` explícito lo quita.
    const manualPrevio = new Map();
    for (const it of previousItems) {
      if (it.product_id && it.line_discount_mode) {
        manualPrevio.set(it.product_id, {
          mode: it.line_discount_mode, value: parseFloat(it.line_discount_value), by: it.discount_by,
        });
      }
    }
    // Notas de cocina de cada línea ("sin cebolla"). La caja reescribe la cuenta entera sin
    // mandarlas, y se perdían en cuanto alguien la pausaba o la cobraba. Una línea que no trae
    // `note` toma la de la línea anterior del mismo producto, en orden.
    const notasPrevias = new Map();
    for (const it of previousItems) {
      if (!it.product_id) continue;
      if (!notasPrevias.has(it.product_id)) notasPrevias.set(it.product_id, []);
      notasPrevias.get(it.product_id).push(it.note || null);
    }
    const notaDe = (item) => (item.note !== undefined
      ? (String(item.note || "").replace(/[\r\n]+/g, " ").trim().slice(0, 200) || null)
      : (notasPrevias.get(parseInt(item.product_id, 10))?.shift() ?? null));
    // Puesto de la mesa (pedido por puesto), con el mismo criterio que la nota: quien reescribe
    // la cuenta sin mandarlo (una caja vieja, la vista BARRA) no lo borra.
    const puestosPrevios = new Map();
    for (const it of previousItems) {
      if (!it.product_id) continue;
      if (!puestosPrevios.has(it.product_id)) puestosPrevios.set(it.product_id, []);
      puestosPrevios.get(it.product_id).push(it.seat ?? null);
    }
    const puestoDe = (item) => {
      if (item.seat === undefined) return puestosPrevios.get(parseInt(item.product_id, 10))?.shift() ?? null;
      const n = parseInt(item.seat, 10);
      return n >= 1 && n <= 99 ? n : null;
    };

    let subtotalBruto = 0;
    const descuentosNuevos = [];
    // Las líneas tal como se guardan, para el tope de la tasa de divisas (ver fxRate.js).
    const lineasGuardadas = [];

    // En una ronda incremental se parte de lo que ya sumaban las líneas de la cuenta: su total
    // sin el descuento ni el recargo de cabecera, que se vuelven a aplicar abajo (no cambian).
    let total = append
      ? (parseFloat(sale.total) || 0) + (parseFloat(sale.discount_amount) || 0) - (parseFloat(sale.service_charge) || 0)
      : 0;
    // Venta al mayor (ver precioMayor.js), sobre la cuenta completa: el mínimo se cuenta con
    // todo el modelo. El cliente es el que manda la caja ahora, o el que ya tenía la cuenta.
    // Una ronda incremental (append) no lo evalúa: la caja rehace la cuenta entera al cobrar.
    const reglaMayor = append ? null : await cargarMayor({
      warehouse_id: warehouseId,
      customer_id: body.customer_id !== undefined ? body.customer_id : sale.customer_id,
      product_ids: items.map(i => i.product_id),
      transaction,
    });
    const mayorDe = decidirMayor(reglaMayor, items.map(it => ({
      product_id: it.product_id,
      qty: it.qty,
      // La base es el detal: el que manda la caja (precio de la cuenta) o el de la sucursal.
      base: it.price ?? reglaMayor?.productos.get(parseInt(it.product_id, 10))?.price,
      manual: it.line_discount === undefined ? manualPrevio.has(parseInt(it.product_id, 10)) : !!leerDescuentoLinea(it.line_discount),
    })), activePromos);
    // Restaurante: el plato se vende aunque no alcance un ingrediente (ver recipeStock.js).
    let sinInsumo;
    for (const [idx, item] of items.entries()) {
      const product = await Product.findByPk(item.product_id, { transaction, lock: true });
      if (!product) throw bad(`Producto ${item.product_id} no encontrado`, 404);

      // Si el carrito no manda precio, el que rige es el de la sucursal de la venta; el del
      // catálogo queda como último recurso, para lo que no tiene ficha ahí. El costo sale de
      // la misma ficha, por lo mismo. Servicios y combos también la consultan: no descuentan
      // existencias, pero la sucursal puede haberles fijado precio propio y es el que la caja
      // muestra al armar el carrito — mismo criterio que createSale.js.
      let precioBase = product.price;
      let costoBase  = product.cost_price;
      const ficha = await ProductStock.findOne({
        where: { warehouse_id: warehouseId, product_id: product.id },
        attributes: ["price", "cost_price"],
        transaction,
      });
      if (ficha?.price != null) precioBase = ficha.price;
      if (ficha?.cost_price != null) costoBase = ficha.cost_price;
      // Al mayor: el precio al mayor reemplaza al detal y la línea va sin promoción.
      const alMayor = mayorDe[idx];
      const listPrice = alMayor ? parseFloat(item.price ?? precioBase) : null;
      const unitPrice = alMayor ? parseFloat(alMayor.price) : parseFloat(item.price ?? precioBase);
      const promosLinea = alMayor ? [] : activePromos;
      const qty = parseFloat(item.qty);
      if (qty <= 0) continue;

      // Dos pistas de redondeo, igual que en createSale.js: el total en $ va con el precio
      // redondeado a 2 decimales (lo que el cajero ve por línea) y el descuento que se guarda
      // en la línea con el precio completo, que es la base del subtotal en Bs.
      // El descuento manual reemplaza a la promoción, como en createSale (ver lineDiscount.js).
      const previo = manualPrevio.get(product.id) || null;
      const manual = item.line_discount === undefined ? previo : leerDescuentoLinea(item.line_discount);
      const lineDiscountUsd = manual
        ? calcDescuentoLinea(manual, round2(unitPrice), qty)
        : calcLineDiscount(product.id, round2(unitPrice), qty, promosLinea);
      const lineDiscountBs = manual
        ? calcDescuentoLinea(manual, unitPrice, qty)
        : calcLineDiscount(product.id, unitPrice, qty, promosLinea);
      subtotalBruto += round2(unitPrice) * qty;
      // Solo se controla lo que cambia: el descuento que ya estaba lo autorizó quien lo dio.
      const mismo = previo && manual && previo.mode === manual.mode && Math.abs(previo.value - manual.value) < 0.000005;
      if (manual && !mismo) descuentosNuevos.push({ nombre: product.name, bruto: round2(unitPrice) * qty, descuento: lineDiscountUsd });
      // `discount` se guarda POR UNIDAD: la BD calcula subtotal = (price - discount) * quantity.
      const unitDiscount = qty > 0 ? parseFloat((lineDiscountBs / qty).toFixed(5)) : 0;

      // Costo congelado: sin esto, el reporte de márgenes recalcula la utilidad de esta
      // venta con el costo de reposición del día en que se consulte. En un combo el
      // producto no lleva costo propio: es la suma del costo de sus ingredientes.
      let unitCost = costoBase != null ? parseFloat(costoBase) : null;
      let components = null;

      if (product.is_combo) {
        const comboItems = await ProductComboItem.findAll({ where: { combo_id: product.id }, transaction });
        if (!comboItems.length) {
          throw bad(`El combo "${product.name}" no tiene ingredientes configurados: agrégaselos en Productos o desmárcalo como combo`);
        }

        // Se valida todo el combo antes de tocar nada: si falta un solo ingrediente, la
        // línea no debe quedar a medio descontar.
        const ingredientsData = [];
        for (const cItem of comboItems) {
          const ingredient = await Product.findByPk(cItem.product_id, { transaction, lock: true });
          if (!ingredient) throw bad(`Un ingrediente del combo "${product.name}" ya no existe`, 404);

          const qtyNeeded = qty * parseFloat(cItem.quantity);
          // Servicio dentro del combo: suma su costo, no mueve existencias (ver comboStock.js).
          if (ingredient.is_service) {
            const ficha = await ProductStock.findOne({ where: { warehouse_id: warehouseId, product_id: ingredient.id }, transaction });
            ingredientsData.push({ ingredient, qtyNeeded, stockEntry: ficha, servicio: true });
            continue;
          }
          if (sinInsumo === undefined) sinInsumo = await vendeSinInsumo(warehouseId, transaction);
          let stockEntry = await ProductStock.findOne({
            where: { warehouse_id: warehouseId, product_id: ingredient.id },
            transaction,
            lock: true,
          });
          if (sinInsumo && !stockEntry) stockEntry = await fichaEnCero(warehouseId, ingredient.id, transaction);
          const currentQty = parseFloat(stockEntry?.qty || 0);
          if (currentQty < qtyNeeded && !sinInsumo) {
            throw bad(`Stock insuficiente del ingrediente "${ingredient.name}" para el combo "${product.name}". Disponible: ${currentQty}, Requerido: ${qtyNeeded}`);
          }
          ingredientsData.push({ ingredient, qtyNeeded, stockEntry });
        }
        components = fotoConsumo(ingredientsData, qty);

        // Cada ingrediente a lo que costó en esta sucursal.
        const comboCost = ingredientsData.reduce(
          (acc, ing) => acc + parseFloat(ing.stockEntry?.cost_price ?? ing.ingredient.cost_price ?? 0) * ing.qtyNeeded,
          0
        );
        unitCost = qty > 0 ? parseFloat((comboCost / qty).toFixed(5)) : null;

        for (const ing of ingredientsData) {
          if (ing.servicio) continue;
          await ing.stockEntry.decrement("qty", { by: ing.qtyNeeded, transaction });
          await syncTotalStock(ing.ingredient.id, transaction);
        }
      } else if (!product.is_service) {
        const stockEntry = await ProductStock.findOne({
          where: { warehouse_id: warehouseId, product_id: product.id },
          transaction,
          lock: true,
        });
        const currentQty = parseFloat(stockEntry?.qty || 0);
        if (currentQty < qty) {
          throw bad(`Stock insuficiente para "${product.name}". Disponible: ${currentQty}`);
        }
        await stockEntry.decrement("qty", { by: qty, transaction });
        await syncTotalStock(product.id, transaction);
      }

      await SaleItem.create(
        {
          sale_id: saleId,
          product_id: product.id,
          name: product.name,
          price: unitPrice,
          quantity: qty,
          discount: unitDiscount,
          line_discount_mode:  manual ? manual.mode : null,
          line_discount_value: manual ? manual.value : null,
          discount_by:         manual ? (mismo ? previo.by : (req?.employee?.id || null)) : null,
          cost_price: unitCost,
          wholesale: !!alMayor,
          list_price: listPrice,
          note: notaDe(item),
          seat: puestoDe(item),
          components,
        },
        { transaction }
      );
      lineasGuardadas.push({
        price: unitPrice, quantity: qty, discount: unitDiscount,
        line_discount_mode: manual ? manual.mode : null, line_discount_value: manual ? manual.value : null,
      });

      total += round2(unitPrice) * qty - lineDiscountUsd;
    }

    // Datos de cabecera que la caja puede cambiar sobre una cuenta ya abierta. El caso típico
    // es el restaurante: la cuenta se pausa a nombre de la mesa y al cobrar se cambia al
    // cliente real. Sin esto la venta se cobraba a nombre de la mesa —el recibo mostraba el
    // cliente nuevo y la base guardaba el viejo— y la deuda quedaba pegada a "Mesa 01".
    // Solo se tocan las claves que vienen en el body: `null` es un valor válido (Cliente
    // General), así que la guarda es contra `undefined`, no contra falsy.
    const headerPatch = {};
    for (const k of ["customer_id", "currency_id", "exchange_rate", "serie_id"]) {
      if (body[k] !== undefined) headerPatch[k] = body[k];
    }

    // Mesa: se asigna, se cambia o se quita (null) solo si el body la nombra. Quien re-pausa
    // sin nombrarla —la vista BARRA— no se la quita.
    if (body.table_id !== undefined) {
      headerPatch.table_id = body.table_id ? (await assertTable(body.table_id, sale.warehouse_id, transaction)).id : null;
    }

    // Vendedor de la comisión: mismo criterio que la mesa. Si sigue siendo el mismo, el % que
    // quedó copiado al abrir la cuenta no se toca.
    if (body.seller_id !== undefined && (parseInt(body.seller_id) || null) !== (sale.seller_id || null)) {
      Object.assign(headerPatch, await sellerForSale(body.seller_id, transaction));
    }

    // Propina (ver services/tips): marca, persona y, al cobrar, persona o pozo. Quien reescribe
    // la cuenta sin nombrarlas (la vista BARRA, una caja vieja) no las toca.
    Object.assign(headerPatch, await propinaDeVenta(body, {
      companyId: sale.company_id, sale,
      waiterId: sale.waiter_id || req?.employee?.id || sale.employee_id || null,
      cobrando: sale.status === "espera" && body.status === "borrador",
      transaction,
    }));

    // Cambiar de serie no puede saltar de sucursal: la serie pertenece a un almacén.
    if (headerPatch.serie_id && parseInt(headerPatch.serie_id) !== parseInt(sale.serie_id)) {
      const nuevaSerie = await Serie.findByPk(headerPatch.serie_id, { transaction });
      if (!nuevaSerie || !nuevaSerie.active) {
        const e = new Error("Serie no encontrada o inactiva"); e.status = 400; throw e;
      }
      if (nuevaSerie.warehouse_id && sale.warehouse_id && parseInt(nuevaSerie.warehouse_id) !== parseInt(sale.warehouse_id)) {
        const e = new Error("La serie seleccionada no pertenece al almacén de la venta"); e.status = 400; throw e;
      }
    }

    const discAmt = parseFloat(discount_amount ?? sale.discount_amount) || 0;
    // El recargo se conserva si el body no lo trae: reabrir una cuenta para agregarle una
    // ronda no debe borrar la propina que ya se le había cargado.
    const chargeAmt = Math.max(0, parseFloat(service_charge ?? sale.service_charge) || 0);

    // Tasa de divisas: la decide quien manda `fx_rate` (null la quita). Quien reescribe la
    // cuenta sin nombrarla —la vista BARRA suma una ronda— conserva la que tenía, igual que el
    // recargo. Su parte del descuento no es un descuento manual (ver fxRate.js).
    const fxBody = body.fx_rate !== undefined ? body : {
      fx_rate: sale.fx_rate, fx_discount: sale.fx_discount, fx_currency_id: sale.fx_currency_id,
    };
    const fxCambio = body.fx_rate !== undefined && (
      Math.abs((parseFloat(body.fx_rate) || 0) - (parseFloat(sale.fx_rate) || 0)) > 0.000005
      || Math.abs((parseFloat(body.fx_discount) || 0) - (parseFloat(sale.fx_discount) || 0)) > 0.000005
    );
    const { fx, manual: discManual } = fxCambio
      ? await leerTasaDivisas(req, fxBody, { lineas: lineasGuardadas, descuentoTotal: discAmt, recargo: chargeAmt, transaction })
      : {
          fx: {
            fx_rate: fxBody.fx_rate ?? null, fx_currency_id: fxBody.fx_currency_id ?? null, fx_discount: parseFloat(fxBody.fx_discount) || 0,
            fx_base_rate: fxBody.fx_rate ? (body.fx_base_rate ?? sale.fx_base_rate ?? null) : null,
          },
          manual: Math.max(0, discAmt - (parseFloat(fxBody.fx_discount) || 0)),
        };

    // Permiso y tope de los descuentos nuevos. El global solo si cambió: la cuenta pudo
    // pausarla alguien con más permisos que quien la cobra.
    const manualPrevioGlobal = Math.max(0, (parseFloat(sale.discount_amount) || 0) - (parseFloat(sale.fx_discount) || 0));
    const globalCambio = Math.abs(discManual - manualPrevioGlobal) > 0.000005;
    await assertDescuentosPermitidos(
      req, { lineas: descuentosNuevos, subtotal: subtotalBruto, global: globalCambio ? discManual : 0 }, transaction
    );
    const chargeLabel = chargeAmt > 0
      ? ((service_charge_label ?? sale.service_charge_label)?.trim().slice(0, 40)
        || ((headerPatch.service_charge_is_tip ?? sale.service_charge_is_tip) ? "Propina" : "Servicio"))
      : null;
    // 2 decimales: sale.total es el monto "oficial" de la factura en $.
    // La precisión completa vive en sale_items (price/discount/subtotal).
    total = parseFloat((total - discAmt + chargeAmt).toFixed(2));
    if (total < 0) total = 0;

    // Al cobrar una cuenta en espera se la pasa a 'borrador' para que el pago le asigne
    // el correlativo. Solo se admite esa transición: cualquier otro cambio de estado
    // debe pasar por su propio flujo (cobro, crédito o anulación).
    const statusPatch = (sale.status === "espera" && body.status === "borrador")
      ? { status: "borrador" }
      : {};
    // Una cuenta que atendió un mesonero se factura a nombre de quien la cobra. Los mesoneros
    // no cobran, y el resumen del turno cuenta las ventas por employee_id: sin esto, el cajero
    // cobraría ventas que no aparecen en su turno. El mesonero queda en waiter_id.
    if (statusPatch.status && sale.waiter_id && req?.employee?.id) {
      statusPatch.employee_id = req.employee.id;
    }

    // Se suelta el bloqueo: los dos flujos que llegan aquí —pausar la cuenta y cobrarla—
    // terminan vaciando el carrito de la caja, así que a partir de este punto ya no la está
    // atendiendo nadie y otra caja debe poder tomarla.
    await sale.update(
      {
        total,
        discount_amount: discAmt,
        service_charge: chargeAmt,
        service_charge_label: chargeLabel,
        ...fx,
        held_by_employee_id: null,
        held_at: null,
        ...headerPatch,
        ...statusPatch,
      },
      { transaction }
    );

    await transaction.commit();

    return await getOneSale(saleId);
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
};