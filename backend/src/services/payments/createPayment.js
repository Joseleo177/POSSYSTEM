const { Payment, Sale, SaleItem, sequelize, getSaleBalance, Op, refVuelto } = require("./shared");
const { netoLineaEnTasa, permisosVigentes } = require("../sales/lineDiscount");
const { PAYMENT_TOLERANCE, saleSettleTolerance } = require("../../utils/saleBalance");
const { Expense, ExpenseCategory, PaymentJournal, Currency, Customer } = require("../../models");
const assignInvoiceNumber = require("../sales/assignInvoiceNumber");
const { assertWarehouseAccess, hasPermission } = require("../../middleware/auth");
const { toLocalDate } = require("../../utils/localDate");
const { creditAvailable, addCreditMovement } = require("../customers/creditLedger");
const { assertJournalsInWarehouse } = require("../../utils/journalWarehouse");
const { resolveMethod } = require("../../utils/journalMethod");
const { liveReturnedTotal } = require("../returns/shared");
const { tasaDivisasDeCaja, exigirPagoEnDivisas, exigirCobroDivisasActivo } = require("../sales/fxRate");
const { registrarAvance } = require("../cashAdvances");

// Los cobros recién registrados, con el nombre de su caja ya resuelto.
//
// El ticket de caja lo necesita para decir la forma de pago, y antes lo buscaba en el
// frontend contra la lista de diarios que se carga al iniciar sesión: si ese diario no
// estaba ahí —se creó o se reactivó después, la carga inicial falló, el cobro entró por una
// caja compartida de otra sucursal— el papel salía "FORMA DE PAGO —" sobre una venta que
// decía PAGADO. El nombre lo pone quien lo sabe con certeza: la base.
async function withJournalNames(payments) {
  const list = (Array.isArray(payments) ? payments : [payments]).filter(Boolean);
  if (!list.length) return [];
  const plain = list.map(p => (typeof p.toJSON === "function" ? p.toJSON() : { ...p }));
  const ids = [...new Set(plain.map(p => p.payment_journal_id).filter(Boolean))];
  const rows = ids.length
    ? await PaymentJournal.findAll({ where: { id: ids }, attributes: ["id", "name"] })
    : [];
  const names = Object.fromEntries(rows.map(j => [j.id, j.name]));
  return plain.map(p => ({ ...p, journal_name: names[p.payment_journal_id] || null }));
}

// Respuesta de un cobro que ya estaba registrado. Se rearma desde la base para que el
// reintento reciba exactamente lo mismo que recibió el envío que sí entró: la caja imprime
// su ticket y sigue, sin saber que hubo un duplicado.
//
// Recibe TODOS los pagos de esa clave: un cobro combinado reintentado son varios tramos, y
// devolver solo el primero dejaba el ticket del reintento con la mitad del dinero.
async function existingPaymentResult(previos) {
  const list = Array.isArray(previos) ? previos : [previos];
  const ultimo = list[list.length - 1];
  const sale = await Sale.findByPk(ultimo.sale_id);
  const saleTotal = parseFloat(sale?.total || 0);
  const alreadyPaid = await getSaleBalance(ultimo.sale_id);
  const balance = parseFloat((saleTotal - await liveReturnedTotal(ultimo.sale_id) - alreadyPaid).toFixed(6));
  const payments = await withJournalNames(list);
  return {
    payment: payments[payments.length - 1] || ultimo,
    payments,
    sale_status: sale?.status || null,
    amount_paid: alreadyPaid,
    // El estado ya lo decidió el cobro original: no se vuelve a adivinar con una tolerancia.
    balance: ["pagado", "exonerado"].includes(sale?.status) || balance < 0 ? 0 : balance,
    change_given: list.reduce((acc, p) => acc + parseFloat(p.change_given || 0), 0),
    credit_applied: parseFloat(sale?.credit_applied || 0),
    invoice_number: sale?.invoice_number || null,
    duplicated: true,
  };
}

// Un tramo de cobro contra una factura: un diario, un monto, su vuelto/crédito/sobrante.
// El pago combinado (varias formas de pago en un cobro) llama a esto una vez por forma,
// dentro de la misma transacción, así que cada tramo ve el saldo ya reducido por los
// anteriores. La transacción y el commit los maneja `createPayment`.
//
// `createdAt` solo lo pasa syncOfflineSale: el cobro se hizo en una caja sin internet y se
// fecha a la hora real, no a la de llegada. El arqueo corta por created_at, y con la hora de
// llegada el dinero caería en otro turno —o en el de otro día— del que lo recibió.
async function applyOnePayment(body, req, t, { createdAt = null } = {}) {
    const fechaReal = createdAt ? { created_at: createdAt } : {};
    const {
      sale_id,
      amount,
      currency_id,
      exchange_rate: tasaPedida,
      payment_journal_id,
      payment_method,     // por qué método entró (pago móvil, punto…): la cuenta acepta varios
      employee_id,
      reference_date,
      reference_number,
      notes,
      // Cambio/vuelto
      received_amount,    // lo que físicamente entregó el cliente (en moneda del pago)
      change_given,       // cambio a devolver (en moneda base)
      change_journal_id,  // diario del que sale el cambio
      change_parts,       // vuelto repartido: [{ journal_id, amount, payment_method }] en moneda base
      change_payment_method, // método del vuelto cuando sale de una sola caja
      surplus_kept,       // sobrante que se queda en caja (en moneda base)
      change_to_credit,   // sobrante que va al crédito del cliente (en moneda base)
      // Crédito de cliente
      credit_amount,      // monto a descontar del credit_balance del cliente
      idempotency_key,    // la genera la caja, una por cobro; se repite en los reintentos
    } = body;

    if (!sale_id) throw new Error("sale_id es requerido");
    if (!reference_date) throw new Error("La fecha de referencia es requerida");

    const creditAmt = parseFloat(credit_amount || 0);
    const hasJournalPayment = parseFloat(amount || 0) > 0;
    if (!hasJournalPayment && creditAmt <= 0) throw new Error("El monto es requerido");

    const sale = await Sale.findByPk(sale_id, { transaction: t, lock: true });
    if (!sale) throw new Error("Factura no encontrada");
    // Solo se cobra lo facturado en una sucursal propia.
    await assertWarehouseAccess(req, sale.warehouse_id, { optional: true });
    if (sale.status === "pagado") throw new Error("Esta factura ya fue pagada");
    // El saldo se perdonó: ya no hay deuda que cobrar. Si el cliente igual quiere pagar, se
    // deshace la exoneración primero (DELETE /sales/:id/forgive) y la factura vuelve a deberse.
    if (sale.status === "exonerado") throw new Error("Esta factura fue exonerada: no tiene saldo por cobrar");
    if (sale.status === "anulado") throw new Error("Esta factura está anulada");
    if (sale.status === "devuelto") throw new Error("Esta factura fue devuelta en su totalidad, no tiene saldo por cobrar");

    // Factura con tasa de divisas: lo que entre en bolívares va a esa tasa, siempre (ver
    // services/sales/fxRate.js). `amount` llega en base y se calculó con la tasa que dice el
    // cobro; si no es la de la factura —una pantalla vieja—, los bolívares guardados no serían
    // los recibidos, así que se rechaza en vez de corregirlo en silencio.
    const tasaFx = await tasaDivisasDeCaja(sale, payment_journal_id || sale.payment_journal_id, t);
    if (tasaFx && Math.abs((parseFloat(tasaPedida) || 0) - tasaFx) > 0.000001) {
      throw new Error(`Esta factura se cobra a tasa de divisas (${tasaFx.toFixed(2)}). Recarga la página e intenta de nuevo.`);
    }
    const exchange_rate = tasaFx || tasaPedida;

    // Asignar correlativo al primer pago de una venta que aún no lo tiene: borrador
    // (contado) o cuenta en espera. Una venta ya entregada a crédito llega con status
    // 'pendiente' y su número puesto, así que assignInvoiceNumber la deja intacta.
    if (['borrador', 'espera'].includes(sale.status)) {
      await assignInvoiceNumber(sale, t);
    }

    const payAmt   = parseFloat(amount || 0);

    // El vuelto puede repartirse entre varias cajas; una sola es el caso de una parte.
    const partesVuelto = (Array.isArray(change_parts) && change_parts.length)
      ? change_parts
          .map(p => ({ journal_id: p?.journal_id, amount: parseFloat(p?.amount || 0), payment_method: p?.payment_method || null, currency_id: p?.currency_id || null }))
          .filter(p => p.amount > 0)
      : (parseFloat(change_given || 0) > 0
          ? [{ journal_id: change_journal_id, amount: parseFloat(change_given), payment_method: change_payment_method || null }]
          : []);
    // Cada caja del vuelto paga por un método que pague (validado contra la cuenta).
    for (const parte of partesVuelto) {
      parte.payment_method = await resolveMethod(parte.journal_id, parte.payment_method, "out", { transaction: t });
    }

    const changeAmt = parseFloat(partesVuelto.reduce((acc, p) => acc + p.amount, 0).toFixed(6));

    // Validar que si hay cambio, se indicó de dónde sale
    if (changeAmt > 0 && partesVuelto.some(p => !p.journal_id)) {
      throw new Error("Debes seleccionar el diario del que saldrá el cambio");
    }

    // El diario del cobro y los del vuelto tienen que ser de la sucursal de la factura (o
    // compartidos): un cobro no puede entrar en la caja de otra tienda.
    await assertJournalsInWarehouse(
      [payment_journal_id, ...partesVuelto.map(p => p.journal_id)],
      sale.warehouse_id,
      t,
    );

    const saleTotal   = parseFloat(sale.total);
    const alreadyPaid = await getSaleBalance(sale_id, t);
    // Lo devuelto en notas de crédito vivas ya no se debe: en una factura a crédito la NC
    // rebaja primero la deuda (services/returns/shared.js). La pantalla de cobro y cuentas por
    // cobrar ya lo descontaban; aquí no, y una factura de 100 con una NC de 30 quedaba
    // 'parcial' para siempre después de pagar los 70 que pedía la pantalla.
    const returned = await liveReturnedTotal(sale_id, t);
    const owed = Math.max(0, saleTotal - returned);
    // Nunca negativo: una factura cobrada en Bs puede tener en la base MÁS de lo facturado y
    // aun así deber bolívares. El total en base suma precios redondeados en $ y el de Bs suma
    // líneas redondeadas ya convertidas; las dos cuentas se separan unos céntimos. A-0007150
    // (22-10-2026): total Ref.69,49, cobrados Bs.61.500 a 884,75 (= 69,5112), y por líneas
    // la factura valía Bs.61.507,8 a esa tasa. Con el saldo en base negativo, cobrar los
    // Bs.7,86 que faltaban tumbaba el pago con "El cambio no puede superar el monto recibido".
    const pendingBalance = Math.max(0, owed - alreadyPaid);

    // Aplicar crédito de cliente si viene en el body
    let creditApplied = 0;
    if (creditAmt > 0) {
      if (!sale.customer_id) { const e = new Error("La venta no tiene cliente asignado"); e.status = 400; throw e; }
      const customer = await Customer.findByPk(sale.customer_id, { transaction: t, lock: true });
      if (!customer) { const e = new Error("Cliente no encontrado"); e.status = 404; throw e; }
      // Solo cuenta el crédito compartido más el que esta misma sucursal generó: el de otra
      // sucursal no se puede aplicar acá (ver creditLedger.js).
      const available = await creditAvailable(customer.id, sale.warehouse_id, t);
      if (creditAmt > available + 0.001) { const e = new Error(`Crédito insuficiente. Disponible: ${available.toFixed(2)}`); e.status = 400; throw e; }
      creditApplied = parseFloat(Math.min(creditAmt, pendingBalance).toFixed(6));
      await addCreditMovement({
        customer_id:  customer.id,
        warehouse_id: sale.warehouse_id,
        amount:       -creditApplied,
        reason:       'consumo_pago',
        sale_id,
        employee_id:  employee_id || null,
        company_id:   sale.company_id || null,
      }, t);
      await Sale.increment({ credit_applied: creditApplied }, { where: { id: sale_id }, transaction: t });
    }

    // getSaleBalance ya descuenta change_given de pagos previos.
    const pendingAfterCredit = pendingBalance - creditApplied;

    // Evaluación dinámica en la moneda del cobro (Bs):
    // Calcular el total exacto en Bs (suma por línea idéntica al carrito)
    const payRate = parseFloat(exchange_rate) || parseFloat(sale.exchange_rate) || 1;
    // Pista en la moneda del cobro para CUALQUIER tasa distinta de 1, no solo las mayores: el euro
    // va a 0,89 por dólar y se cobraba en la pista en base, sin el redondeo por línea en euros.
    const isBsPay = payRate > 0 && Math.abs(payRate - 1) > 1e-9;
    const saleItems = await SaleItem.findAll({ where: { sale_id }, transaction: t });
    const round2 = n => Math.round((parseFloat(n) || 0) * 100) / 100;
    // El recargo (propina/servicio) se convierte y redondea igual que el descuento: es un
    // monto de cabecera, no una línea, así que entra una sola vez al final de la suma.
    // Sin líneas (deuda anterior) el total es el de la cabecera, igual que saleTotalAtRate: sumar
    // líneas daba Bs 0 y cualquier abono en bolívares la saldaba.
    const totalBsAt = (rate) => !saleItems.length ? round2(saleTotal * rate) : round2(
      // Por línea, con la misma regla que la pantalla (saleTotalAtRate): ver netoLineaEnTasa.
      saleItems.reduce((acc, i) => acc + netoLineaEnTasa(i, rate), 0)
      - round2(parseFloat(sale.discount_amount || 0) * rate)
      + round2(parseFloat(sale.service_charge || 0) * rate)
    );
    const saleTotalBs = isBsPay ? totalBsAt(payRate) : saleTotal;

    const alreadyPaidBs = isBsPay ? round2(alreadyPaid * payRate) : alreadyPaid;
    // El crédito de cliente aplicado en este mismo cobro también se descuenta, como en la
    // pantalla (pendingBsAt): sin él, cobrar parte con saldo a favor y el resto en Bs nunca
    // alcanzaba el saldo en bolívares.
    const creditAppliedBs = isBsPay ? round2(creditApplied * payRate) : creditApplied;
    // Lo devuelto, convertido igual que en la pantalla (pendingBsAt): un solo redondeo a la
    // misma tasa del cobro.
    const returnedBs = isBsPay ? round2(returned * payRate) : returned;
    const pendingBalanceBs = Math.max(0, saleTotalBs - alreadyPaidBs - returnedBs - creditAppliedBs);
    const payAmtInCur = isBsPay ? round2(payAmt * payRate) : payAmt;
    // En un pago combinado, los tramos que NO son el último nunca "saldan" la factura por
    // tolerancia: el que cierra la cuenta (y lleva el vuelto) es el último. Sin esto un tramo
    // en Bs a menos de Bs.1 del saldo la daba por pagada y el siguiente tramo sobrepagaba.
    //
    // El margen en Bs es solo el de los redondeos a dos decimales de esta resta y del que hace
    // la pantalla (cinco céntimos de bolívar). Era Bs.1: el cajero podía cobrar Bs.0,99 de
    // menos y la factura se cerraba igual mientras la pantalla anunciaba un saldo restante.
    const noSettle = body._noSettle === true;
    // Cinco céntimos de la moneda del cobro, sin pasar de medio céntimo de dólar: Bs.0,05 en
    // bolívares como siempre, pero en euros 0,0045 € y no 0,05 €.
    const isBsFullPay = isBsPay && !noSettle && (payAmtInCur >= pendingBalanceBs - Math.min(0.05, 0.005 * payRate));

    // Ya no existe la tasa de efectivo: una factura se valora siempre a la tasa del sistema,
    // que es el dato con validez legal. Cobrar divisas por encima de la tasa oficial hacía que
    // la deuda en bolívares y el abono en moneda base se calcularan con tasas distintas, y el
    // resultado era una factura saldada con menos dinero del que decía la pantalla. La tasa
    // manual sigue disponible en ingresos y egresos, que no son documentos fiscales.
    const netCredit = (hasJournalPayment && isBsFullPay)
      ? pendingAfterCredit
      : (hasJournalPayment ? Math.min(parseFloat((payAmt - changeAmt).toFixed(6)), pendingAfterCredit) : 0);

    const totalPaidNow = parseFloat((alreadyPaid + creditApplied + netCredit).toFixed(6));

    if (netCredit < -0.001) {
      throw new Error("El cambio no puede superar el monto recibido");
    }
    // Lo que ya estaba abonado de más en la base (ver pendingBalance) no lo trajo este cobro.
    if (totalPaidNow > Math.max(owed, alreadyPaid) + 0.001) {
      throw new Error(`El monto excede el saldo pendiente. Saldo: ${(owed - alreadyPaid).toFixed(2)}`);
    }

    // Registrar el cobro de diario (solo si hay monto de pago regular)
    let payment = null;
    if (hasJournalPayment) {
      payment = await Payment.create(
        {
          sale_id,
          customer_id: sale.customer_id,
          // Tramo intermedio de un combinado: nunca lleva vuelto, así que su `amount` no puede
          // pasar del saldo (si no, getSaleBalance lo cuenta de más).
          amount: noSettle ? Math.min(payAmt, pendingAfterCredit) : payAmt,
          currency_id: currency_id || sale.currency_id || null,
          exchange_rate: parseFloat(exchange_rate) || sale.exchange_rate || 1,
          payment_journal_id: payment_journal_id || sale.payment_journal_id || null,
          employee_id: employee_id || null,
          reference_date,
          reference_number: reference_number?.trim() || null,
          notes: notes?.trim() || null,
          change_given: changeAmt > 0 ? changeAmt : null,
          // Con el vuelto repartido, el pago apunta a la primera caja: es el marcador que hace
          // que getSaleBalance descuente el vuelto. El detalle por caja vive en los egresos.
          change_journal_id: changeAmt > 0 ? partesVuelto[0].journal_id : null,
          change_payment_method: changeAmt > 0 ? partesVuelto[0].payment_method : null,
          payment_method: await resolveMethod(payment_journal_id || sale.payment_journal_id, payment_method, "in", { transaction: t }),
          idempotency_key: idempotency_key || null,
          ...fechaReal,
        },
        { transaction: t }
      );
    }

    // Si hay cambio: registrar como egreso en el diario del cambio
    if (changeAmt > 0 && partesVuelto.length) {
      const [changeCat] = await ExpenseCategory.findOrCreate({
        where: { name: "Cambio / Vuelto" },
        defaults: { name: "Cambio / Vuelto", active: true },
        transaction: t,
      });

      // Un egreso por cada caja de la que salió dinero. Devolver parte en divisas y el resto
      // en bolívares es lo corriente cuando no hay sencillo: cargarlo todo a una gaveta la
      // deja corta y la otra larga.
      const variasCajas = partesVuelto.length > 1;
      for (const parte of partesVuelto) {
      const changeJournal = await PaymentJournal.findByPk(parte.journal_id, {
        include: [{ model: Currency, attributes: ["id", "exchange_rate"] }],
        transaction: t,
      });
      // El vuelto en bolívares de una factura con tasa de divisas sale a esa misma tasa: es la
      // que usó la caja para calcularlo.
      // Puede salir a otra tasa de la misma moneda de la caja: quien cobró en Bs a la tasa USDT
      // devuelve el vuelto en Bs a esa misma tasa. Solo se acepta una tasa de la moneda de ESA
      // caja (ella misma o una alterna suya); cualquier otra cosa se ignora.
      const tasaPedida = parte.currency_id && changeJournal?.currency_id
        ? await Currency.findOne({ where: { id: parte.currency_id }, attributes: ['id', 'exchange_rate', 'rate_of_id'], transaction: t })
        : null;
      const tasaDeLaCaja = tasaPedida && [tasaPedida.id, tasaPedida.rate_of_id].includes(changeJournal.currency_id) ? tasaPedida : null;
      const changeRate = await tasaDivisasDeCaja(sale, parte.journal_id, t)
        || parseFloat(tasaDeLaCaja?.exchange_rate || changeJournal?.Currency?.exchange_rate || 1);
      const changeCurrencyId = tasaDeLaCaja?.id || changeJournal?.currency_id || null;

      await Expense.create(
        {
          description: `Cambio entregado${variasCajas ? " (parte)" : ""} — Factura ${sale.invoice_number || "#" + sale_id}`,
          amount: parte.amount,
          rate: changeRate,
          // Misma fecha que el cobro que lo generó. Sin `date`, el egreso se ordenaba por su
          // created_at con hora mientras el cobro iba a medianoche por su reference_date, y en
          // el estado de cuenta el vuelto se despegaba de su propia venta.
          //
          // Va por toLocalDate y no como string: 'YYYY-MM-DD' en una columna TIMESTAMPTZ se
          // ancla a la medianoche de la zona DEL PROCESO. En Docker es Caracas y sale bien,
          // pero en Vercel el runtime corre en UTC y el vuelto quedaría fechado el día anterior.
          date: toLocalDate(reference_date),
          category_id: changeCat.id,
          payment_journal_id: parte.journal_id,
          payment_method: parte.payment_method,
          employee_id: employee_id || null,
          currency_id: changeCurrencyId,
          // El vuelto sale de la caja de la sucursal que cobró.
          warehouse_id: sale.warehouse_id || null,
          notes: variasCajas ? `Vuelto repartido en ${partesVuelto.length} cajas` : null,
          // Quitar el cobro anula este egreso (payments/shared.anularVueltos).
          reference: payment ? refVuelto(payment.id) : null,
          status: "activo",
          ...fechaReal,
        },
        { transaction: t }
      );
      }
    }

    // Si el sobrante va al crédito del cliente
    const creditChangeAmt = parseFloat(change_to_credit || 0);
    if (creditChangeAmt > 0) {
      if (!sale.customer_id) throw new Error("La venta no tiene cliente para acreditar el sobrante");
      await addCreditMovement({
        customer_id:  sale.customer_id,
        warehouse_id: sale.warehouse_id,
        amount:       creditChangeAmt,
        reason:       'sobrante_cobro',
        sale_id,
        employee_id:  employee_id || null,
        company_id:   sale.company_id || null,
      }, t);
    }

    // Si el cajero se quedó con el sobrante: sumarlo al mismo cobro
    // (físicamente entró todo junto a la caja — un solo pago, igual que "Dar cambio")
    const surplusAmt = parseFloat(surplus_kept || 0);
    if (surplusAmt > 0) {
      const surplusRate = parseFloat(exchange_rate) || 1;
      const surplusNote = `Incluye sobrante de ${(surplusAmt * surplusRate).toFixed(2)} (no aplicado a factura)`;
      if (payment) {
        await payment.update(
          {
            amount: parseFloat((payAmt + surplusAmt).toFixed(6)),
            notes: [payment.notes, surplusNote].filter(Boolean).join(" · "),
          },
          { transaction: t }
        );
      } else {
        await Payment.create(
          {
            sale_id,
            customer_id: sale.customer_id,
            amount: surplusAmt,
            currency_id: currency_id || sale.currency_id || null,
            exchange_rate: surplusRate,
            payment_journal_id: payment_journal_id || null,
            employee_id: employee_id || null,
            reference_date,
            reference_number: reference_number?.trim() || null,
            notes: `Sobrante — Factura ${sale.invoice_number || "#" + sale_id}`,
            change_given: null,
            change_journal_id: null,
            // Entró con el mismo pago: mismo método.
            payment_method: payment?.payment_method || null,
            ...fechaReal,
          },
          { transaction: t }
        );
      }
    }

    // Vuelto redondeado a la baja: el cajero devuelve 4 de un cambio de 4,70 porque no tiene
    // sencillo. Esos 0,70 entraron a la caja y NO cubren nada de la factura —el abono ya se
    // topó al saldo—, así que quedan anotados en el propio cobro. Sin esto el dinero seguía
    // ahí sin que ningún registro lo explicara, y el pago aparecía por encima de lo facturado
    // sin motivo visible. No se suma al monto: `amount` ya trae todo lo que el cliente entregó.
    //
    // En bolívares el sobrante se mide en la pista en Bs, la misma que decide si la factura
    // cerró: en la base el abono se topa al total oficial, que puede valer menos que las
    // líneas en Bs, y A-0007150 quedó anotada con un "sobrante de 18.72" en un cobro que
    // en realidad se quedó Bs.7,86 corto.
    const noteRate = parseFloat(exchange_rate) || 1;
    const noAplicado = isBsPay
      ? Math.max(0, round2(payAmtInCur - round2(changeAmt * payRate) - pendingBalanceBs)) / noteRate
      : parseFloat(((payAmt - changeAmt) - netCredit).toFixed(6));
    if (payment && surplusAmt <= 0 && noAplicado > PAYMENT_TOLERANCE) {
      await payment.update(
        {
          notes: [
            payment.notes,
            `Incluye sobrante de ${(noAplicado * noteRate).toFixed(2)} (vuelto redondeado, no aplicado a factura)`,
          ].filter(Boolean).join(" · "),
        },
        { transaction: t }
      );
    }

    // Cobrando en bolívares, el veredicto es el de la pista en Bs (isBsFullPay): es la que el
    // cliente pagó y la que pide la pantalla. Antes se le sumaba además una tolerancia fija de
    // $0,10 en la base, y una factura cobrada en Bs con Bs.20, 50 u 85 de menos —diez céntimos
    // de dólar a la tasa del día— quedaba 'pagado' mientras la pantalla mostraba el saldo
    // restante. En divisas manda la base, con el margen de redondeo propio de esta factura
    // (utils/saleBalance), compartido con quitar un pago, el cobro conjunto y anular una NC.
    // Un tramo intermedio del combinado nunca cierra: lo hace el último (ver `noSettle`).
    const tolerance = await saleSettleTolerance(sale, t);
    // Sin dinero de caja (solo crédito de cliente) no hay pista en Bs: decide la base.
    const decideEnBs = isBsPay && hasJournalPayment;
    const isFullPayment = !noSettle && (decideEnBs ? isBsFullPay : totalPaidNow >= owed - tolerance);
    const newStatus = isFullPayment ? "pagado" : "parcial";
    await sale.update({ status: newStatus }, { transaction: t });

    const rawBalance = parseFloat((owed - totalPaidNow).toFixed(6));
    const balance = isFullPayment ? 0 : rawBalance;
    return {
      payment,
      sale_status: newStatus,
      amount_paid: isFullPayment ? owed : totalPaidNow,
      balance: balance < 0 ? 0 : balance,
      change_given: changeAmt > 0 ? changeAmt : 0,
      // Crédito del cliente consumido en este tramo. Salda factura sin generar un Payment,
      // así que sin devolverlo el ticket de una venta cubierta con saldo a favor quedaba
      // "PAGADO" y sin forma de pago: no había cobro que nombrar.
      credit_applied: creditApplied,
      invoice_number: sale.invoice_number || null,
    };
}

// Tasa de divisas aplicada AL COBRAR una factura que no la tenía: la que se fue a crédito (y
// perdió la tasa, ver quitarTasaDivisas) o la que se facturó sin ella. El total no se toca —es
// el documento fiscal ya emitido—: la diferencia se EXONERA, con su motivo y quién la dio, y la
// factura queda con la tasa para que sus bolívares entren a ella. Hoy debe Bs.8100 a 810; en
// divisas, a 1000, paga $8,10 y se perdona el resto.
//
// La caja calcula cuánto perdonar (lo que deja la deuda en Bs a la tasa especial igual a la de
// hoy a la del sistema) y aquí se topa con la misma cuenta. Va dentro de la transacción del
// cobro: si el cobro no entra —por ejemplo, sin ninguna parte en divisas—, no se perdona nada.
async function aplicarTasaEnCobro(saleId, fxCobro, req, employeeId, t) {
  const fail = (m, status = 400) => Object.assign(new Error(m), { status, isOperational: true });
  const round2 = n => Math.round((parseFloat(n) || 0) * 100) / 100;
  const tasa = parseFloat(fxCobro?.rate);
  const perdon = parseFloat(fxCobro?.forgive);
  if (!(tasa > 0) || !(perdon > 0)) return;

  const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
  if (!sale) throw fail("Factura no encontrada", 404);
  if (parseFloat(sale.fx_rate) > 0) throw fail("Esta factura ya tiene tasa de divisas");
  await exigirCobroDivisasActivo(sale.company_id, t);
  if (!["borrador", "pendiente", "parcial"].includes(sale.status)) throw fail("Esta factura no está por cobrar");

  if (!req?.is_superuser) {
    const perms = await permisosVigentes(req, t);
    if (!perms?.all && !hasPermission(perms, "sales.fx")) throw fail("Tu usuario no tiene permiso para cobrar a tasa de divisas", 403);
  }
  const moneda = fxCobro.currency_id ? await Currency.findByPk(fxCobro.currency_id, { transaction: t }) : null;
  if (!moneda || moneda.is_base) throw fail("Falta la moneda de la tasa de divisas");
  const sistema = parseFloat(moneda.exchange_rate) || 0;
  if (!(tasa > sistema)) throw fail(`La tasa de divisas tiene que ser mayor que la del sistema (${sistema.toFixed(2)})`);

  // Tope: lo que deja la deuda en Bs a la tasa especial igual a la de hoy a la del sistema.
  const items = await SaleItem.findAll({ where: { sale_id: sale.id }, transaction: t });
  const totalEn = (r) => round2(
    items.reduce((acc, i) => acc + netoLineaEnTasa(i, r), 0)
    - round2(parseFloat(sale.discount_amount || 0) * r)
    + round2(parseFloat(sale.service_charge || 0) * r)
  );
  const ya = await getSaleBalance(sale.id, t);            // cobrado + crédito + ya exonerado
  const devuelto = await liveReturnedTotal(sale.id, t);
  const debeHoyBs = Math.max(0, totalEn(sistema) - round2(ya * sistema) - round2(devuelto * sistema));
  const tope = (totalEn(tasa) - round2(devuelto * tasa) - debeHoyBs) / tasa - ya;
  if (perdon > tope + 0.01 + (debeHoyBs / tasa) * 0.02) {
    throw fail("El descuento de divisas no corresponde a la tasa indicada");
  }

  await sale.update({
    fx_rate: parseFloat(tasa.toFixed(6)),
    fx_currency_id: moneda.id,
    // La tasa del sistema con que se midió la rebaja: a ella se imprime el ticket en Bs.
    fx_base_rate: parseFloat(sistema.toFixed(6)),
    // La rebaja va dentro de lo exonerado, pero marcada aparte: no es un perdón de deuda.
    fx_forgiven: parseFloat(((parseFloat(sale.fx_forgiven) || 0) + perdon).toFixed(6)),
    forgiven_amount: parseFloat(((parseFloat(sale.forgiven_amount) || 0) + perdon).toFixed(6)),
    forgiven_reason: `Pago en divisas a tasa ${tasa.toFixed(2)} (sistema ${sistema.toFixed(2)})`,
    forgiven_by: employeeId || null,
    forgiven_at: new Date(),
  }, { transaction: t });
}

// Cobro contra una factura. Simple (un diario) o COMBINADO: `pay_parts` con varias formas de
// pago, cada una con su caja/monto/moneda/referencia. El vuelto y el sobrante se calculan
// sobre el total y se cuelgan del último tramo; el crédito de cliente, del primero.
module.exports = async function createPayment(body, req, opts = {}) {
  const parts = (Array.isArray(body.pay_parts) && body.pay_parts.length > 1) ? body.pay_parts : null;

  // Cobro repetido: mismo `idempotency_key` que un pago ya guardado (la respuesta se perdió
  // por red y la caja reintenta). En el combinado la clave lleva sufijo `-0`, `-1`…
  const idemWhere = () => parts
    ? { idempotency_key: { [Op.like]: `${body.idempotency_key}-%` } }
    : { idempotency_key: body.idempotency_key };
  if (body?.idempotency_key) {
    const previos = await Payment.findAll({ where: idemWhere(), order: [["id", "ASC"]] });
    if (previos.length) return await existingPaymentResult(previos);
  }

  // Los tramos de un pago combinado NO llevan `batch_id` a propósito: cada uno es un
  // movimiento de su propia caja y se puede corregir por separado (si el cajero se equivocó
  // en el monto de una forma de pago, borra esa y la rehace sin tumbar la otra). El cobro
  // conjunto sí lo lleva, porque ahí un mismo billete tocó varias facturas.
  const t = await sequelize.transaction();
  try {
    // Factura con tasa de divisas: al menos un cobro en divisas (ver sales/fxRate.js). Se mira el
    // cobro entero —todas sus partes— antes de registrar ninguna. Sin conexión no se controla:
    // el cobro ya ocurrió en el mostrador, igual que los descuentos.
    if (!opts.createdAt) {
      if (body.fx_cobro) await aplicarTasaEnCobro(body.sale_id, body.fx_cobro, req, body.employee_id, t);
      const venta = await Sale.findByPk(body.sale_id, { transaction: t });
      if (venta) {
        await exigirPagoEnDivisas(venta, parts ? parts.map(p => p.journal_id) : [body.payment_journal_id], t, { fxEnEsteCobro: !!body.fx_cobro });
      }
    }

    let result;
    if (!parts) {
      result = await applyOnePayment(body, req, t, opts);
    } else {
      // Cada tramo necesita su caja y un monto real. Se valida acá también, no solo en la
      // pantalla, para que la regla valga si el cobro llega por API.
      for (const p of parts) {
        if (!p?.journal_id) { const e = new Error("El diario de cada forma de pago es requerido"); e.status = 400; e.isOperational = true; throw e; }
        if (!(parseFloat(p.amount) > 0)) { const e = new Error("El monto de cada forma de pago debe ser mayor a 0"); e.status = 400; e.isOperational = true; throw e; }
      }
      const creados = [];
      let creditoTotal = 0;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        const primero = i === 0;
        const ultimo  = i === parts.length - 1;
        result = await applyOnePayment({
          sale_id:            body.sale_id,
          reference_date:     body.reference_date,
          notes:             body.notes,
          employee_id:       body.employee_id,
          amount:            p.amount,
          currency_id:       p.currency_id ?? null,
          exchange_rate:     p.exchange_rate ?? null,
          payment_journal_id: p.journal_id,
          payment_method:    p.payment_method ?? null,
          reference_number:  p.reference_number ?? null,
          _noSettle:         !ultimo,
          credit_amount:     primero ? body.credit_amount     : undefined,
          received_amount:   ultimo  ? body.received_amount   : undefined,
          change_given:      ultimo  ? body.change_given      : undefined,
          change_journal_id: ultimo  ? body.change_journal_id : undefined,
          change_parts:      ultimo  ? body.change_parts      : undefined,
          change_payment_method: ultimo ? body.change_payment_method : undefined,
          surplus_kept:      ultimo  ? body.surplus_kept      : undefined,
          change_to_credit:  ultimo  ? body.change_to_credit  : undefined,
          idempotency_key:   body.idempotency_key ? `${body.idempotency_key}-${i}` : null,
        }, req, t, opts);
        if (result.payment) creados.push(result.payment);
        creditoTotal += parseFloat(result.credit_applied || 0);
      }
      // El crédito de cliente se aplica en el primer tramo, pero el `result` que sobrevive al
      // bucle es el del último: sin acumularlo, el cobro combinado lo perdía de la respuesta.
      result = { ...result, payments: creados, credit_applied: creditoTotal };
    }

    // Avance de efectivo junto a la venta, en el mismo pase del punto: el cliente paga la
    // factura y además lo que se lleva en billetes con su comisión, todo por la cuenta de este
    // cobro (ver services/cashAdvances). Misma transacción: sin cobro no hay avance, y al revés.
    if (body.cash_advance && !opts.createdAt) {
      if (parts) {
        throw Object.assign(new Error("El avance de efectivo va con un cobro de una sola forma de pago"), { status: 400, isOperational: true });
      }
      const venta = await Sale.findByPk(body.sale_id, { transaction: t });
      result.cash_advance = await registrarAvance({
        ...body.cash_advance,
        in_journal_id: body.payment_journal_id,
        in_method: body.payment_method,
        reference: body.reference_number,
        customer_id: venta?.customer_id ?? null,
        sale_id: venta?.id ?? null,
        // El cobro del mismo pase: la conciliación bancaria los cuenta como una sola línea.
        payment_id: result.payment?.id ?? null,
        warehouse_id: venta?.warehouse_id,
        employee_id: body.employee_id,
        reference_date: body.reference_date,
      }, req, t);
    }
    await t.commit();

    // Todos los cobros de este envío, con el nombre de su caja. `payment` sigue siendo el
    // último tramo (es el que lleva el vuelto), pero ya no es lo único que ve la caja: un
    // combinado devolvía solo esa forma de pago y el ticket imprimía un solo canal —y, si
    // ese último tramo entró en divisas, el papel entero salía en divisas aunque el grueso
    // se hubiera cobrado en bolívares.
    const enriquecidos = await withJournalNames(result.payments || [result.payment]);
    return {
      ...result,
      // Se le aplicó la tasa de divisas en este cobro: la caja recarga la factura.
      fx_aplicada: !opts.createdAt && !!body.fx_cobro,
      payments: enriquecidos,
      payment: enriquecidos[enriquecidos.length - 1] || result.payment,
    };
  } catch (err) {
    await t.rollback();
    // Dos envíos del mismo cobro que cruzaron: la comprobación de arriba no los vio porque
    // corrían a la vez, y el índice único decide. El que pierde devuelve el pago que sí
    // quedó guardado en vez de un error que llevaría al cajero a cobrar otra vez.
    if (body?.idempotency_key && err?.name === "SequelizeUniqueConstraintError") {
      const previos = await Payment.findAll({ where: idemWhere(), order: [["id", "ASC"]] });
      if (previos.length) return await existingPaymentResult(previos);
    }
    throw err;
  }
};

// El cobro conjunto aplica la tasa de divisas con la misma regla (createBulkPayment).
module.exports.aplicarTasaEnCobro = aplicarTasaEnCobro;
