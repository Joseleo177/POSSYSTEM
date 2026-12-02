// Totales del carrito del POS. Vivían dentro de CartContext; están aquí, sin React, para que las
// pruebas de backend/tests/dinero comparen lo que muestra la caja con lo que el servidor factura
// y cobra. El contexto los llama tal cual: cualquier cambio de cuenta se hace aquí.
//
// Regla: el carrito hace LA CUENTA DEL SERVIDOR sobre las mismas líneas que le va a mandar.
// - $ (sales.total): Σ (round2(precio) × cant − descuento de la línea con 5 decimales)
//   − descuento + recargo, en el orden de createSale.
// - Bs (lo que pide el cobro): netoLineaEnTasa por línea − round2(descuento × tasa)
//   + round2(recargo × tasa), con el descuento y el recargo tal como se guardan (5 decimales).
//   Es saleTotalAtRate / createPayment.totalBsAt.
//
// Antes la pista en Bs se calculaba por su lado (el % sobre el subtotal en Bs, la promoción sin
// redondear por línea) y la caja mostraba hasta Bs 21 más o menos de lo que después pedía el
// cobro (pruebas de dinero, 02-12-2026).
import { netoLineaEnTasa, descuentoDivisas, totalBsEnTasa } from "./currency.js";

const round2 = n => Math.round((parseFloat(n) || 0) * 100) / 100;
// Descuentos y recargos se guardan con 5 decimales (sales.discount_amount, service_charge).
const round5 = n => parseFloat((parseFloat(n) || 0).toFixed(5));

// Descuento manual de la línea, si la caja le dio uno (ver setLineDiscount). Reemplaza a la
// promoción de esa línea, igual que en el servidor (services/sales/lineDiscount.js).
export const manualDe = (item) => (item?.ld_mode && parseFloat(item.ld_value) > 0)
  ? { mode: item.ld_mode, value: parseFloat(item.ld_value) }
  : null;

// Descuento TOTAL de la línea sobre el bruto de su pista: el porcentaje sale de ese bruto y
// el monto llega ya expresado en la moneda de la pista. Nunca más que la propia línea.
export const manualSobre = (m, bruto, montoEnPista) =>
  Math.min(Math.max(m.mode === "pct" ? bruto * m.value / 100 : montoEnPista, 0), bruto);

// Misma cuenta que calcLineDiscount en el servidor (services/sales/promoDiscounts.js).
const descuentoPromo = (promo, unit, qty) => {
  if (promo?.type === "percentage") return parseFloat((unit * qty * parseFloat(promo.discount_pct) / 100).toFixed(5));
  if (promo?.type === "buy_x_get_y") {
    const gratis = Math.floor(qty / (promo.buy_qty + promo.get_qty)) * promo.get_qty;
    return parseFloat((gratis * unit).toFixed(5));
  }
  return 0;
};

// Las líneas como las guarda la factura (createSale): precio completo y descuento POR UNIDAD
// con 5 decimales, de la promoción o del descuento manual. `descUsd` es el descuento de la línea
// en la pista en $ (con el precio redondeado), que es el que suma sales.total. Las usan los
// totales, la venta sin conexión y la tasa de divisas.
export const lineasFactura = (cartEf, promos = []) => {
  const promoDeLinea = (id) => {
    const p = promos.find(pr => pr.product_ids?.includes(id));
    return p ? { type: p.type, discount_pct: p.discount_pct, buy_qty: p.buy_qty, get_qty: p.get_qty } : null;
  };
  return cartEf.filter(i => parseFloat(i.qty) > 0).map(i => {
    const quantity = parseFloat(i.qty);
    const price = parseFloat(i.price) || 0;
    // El descuento manual reemplaza a la promoción, como en createSale. Al mayor no lleva
    // promoción: no se acumulan (helpers/precioMayor.js).
    const manual = manualDe(i);
    const promo = manual || i.mayor ? null : promoDeLinea(i.id);
    // Manual: calcDescuentoLinea (5 decimales). Promoción: calcLineDiscount (5 decimales).
    const descLinea = (unit) => manual
      ? round5(manualSobre(manual, unit * quantity, manual.value))
      : descuentoPromo(promo, unit, quantity);
    const discount = quantity > 0 ? parseFloat((descLinea(price) / quantity).toFixed(5)) : 0;
    return {
      product_id: i.id, name: i.name, price, quantity, discount, promo, manual,
      // Al mayor: la venta sin conexión lo registra igual que createSale.
      wholesale: !!i.mayor, list_price: i.mayor ? i.precio_detal : null,
      line_discount_mode: manual?.mode ?? null, line_discount_value: manual?.value ?? null,
      subtotal: parseFloat(((price - discount) * quantity).toFixed(5)),
      descUsd: descLinea(round2(price)),
      iva_tipo: i.iva_tipo || (i.is_exempt ? "E" : "G"),
      iva_rate: i.iva_rate != null ? parseFloat(i.iva_rate) : (i.iva_tipo === "E" || i.is_exempt ? 0 : 16),
      is_exempt: i.iva_tipo === "E" || !!i.is_exempt,
    };
  });
};

// Lo que se le rebaja a una línea de factura en Bs: su bruto convertido menos lo que el cobro
// le va a pedir (netoLineaEnTasa).
const rebajaLineaBs = (l, vesRate) => round2(l.price * vesRate) * l.quantity - netoLineaEnTasa(l, vesRate);

// Lo que se le rebaja a una línea del carrito, venga de la caja o de una promoción, en cada
// pista. Para pintarla en el carrito y la revisión.
export const descuentoLineaUsd = (item, promos = []) => lineasFactura([item], promos)[0]?.descUsd || 0;
export const descuentoLineaBs = (item, promos = [], vesRate) => {
  if (!vesRate) return 0;
  const l = lineasFactura([item], promos)[0];
  return l ? rebajaLineaBs(l, vesRate) : 0;
};

/**
 * Todos los totales del carrito en las dos pistas.
 *
 * `cartEf` es el carrito como se cobra (con el precio al mayor puesto, ver aplicarMayor).
 * `discountRaw` y `chargeRaw` son lo tecleado: porcentaje, o monto en la moneda de pantalla
 * (`isVesPrimary` dice cuál es). `fxRate` es la tasa de divisas tecleada (0 = sin ella).
 *
 * El descuento y el recargo se deciden en la moneda que el cajero tiene en pantalla —el 10 % de
 * lo que ve, o el monto que tecleó— y se guardan en $ con 5 decimales. La otra pista sale de ese
 * monto guardado, igual que en el servidor.
 */
export function totalesCarrito({
  cartEf, promos = [], vesRate = null, isVesPrimary = false,
  discountRaw = 0, discountMode = "pct", chargeRaw = 0, chargeMode = "amount",
  fxEnabled = false, fxRate = 0,
}) {
  const lineas = lineasFactura(cartEf, promos);
  const enBs = isVesPrimary && !!vesRate;

  // ── Líneas ──
  const subtotalUsd = cartEf.reduce((s, i) => s + round2(i.price) * i.qty, 0);
  // Por separado, para que el resumen distinga "Promociones" de "Descuentos por línea".
  const promoDiscountUsd = lineas.reduce((s, l) => s + (l.manual ? 0 : l.descUsd), 0);
  const lineManualUsd = lineas.reduce((s, l) => s + (l.manual ? l.descUsd : 0), 0);

  const subtotalBs = vesRate
    ? cartEf.reduce((s, i) => s + round2((parseFloat(i.price) || 0) * vesRate) * i.qty, 0)
    : null;
  const promoDiscountBs = vesRate ? lineas.reduce((s, l) => s + (l.manual ? 0 : rebajaLineaBs(l, vesRate)), 0) : 0;
  const lineManualBs = vesRate ? lineas.reduce((s, l) => s + (l.manual ? rebajaLineaBs(l, vesRate) : 0), 0) : 0;

  // ── Descuento global ──
  // Se topa al subtotal: un descuento mayor dejaría el total en negativo y la venta cobrando al
  // revés.
  const pct = (n) => n * (discountRaw / 100);
  const discountAmountUsd = round5(Math.min(
    discountMode === "pct"
      ? (enBs ? round2(pct(subtotalBs)) / vesRate : pct(subtotalUsd))
      : (enBs ? discountRaw / vesRate : (isVesPrimary ? 0 : discountRaw)),
    subtotalUsd
  ));
  const discountAmountBs = vesRate ? round2(discountAmountUsd * vesRate) : 0;

  // Neto antes del recargo, en el orden en que suma createSale (`total += bruto − descuento`).
  // El paréntesis importa: en un medio céntimo exacto (383,595) el otro orden de la coma
  // flotante redondea al céntimo de al lado.
  const lineasUsd = lineas.reduce((s, l) => s + (round2(l.price) * l.quantity - l.descUsd), 0);
  const netUsd = lineasUsd - discountAmountUsd;
  const netBs = vesRate
    ? round2(lineas.reduce((s, l) => s + netoLineaEnTasa(l, vesRate), 0) - discountAmountBs)
    : null;

  // ── Recargo ──
  // En porcentaje se aplica sobre el consumo neto —el 10% es del consumo, no de sí mismo—.
  const chargeUsd = round5(Math.max(0, chargeMode === "pct"
    ? (enBs ? round2(netBs * (chargeRaw / 100)) / vesRate : netUsd * (chargeRaw / 100))
    : (enBs ? chargeRaw / vesRate : (isVesPrimary ? 0 : chargeRaw))));
  const chargeBs = vesRate ? round2(chargeUsd * vesRate) : 0;

  // sales.total: createSale lo topa en cero. El cobro tampoco pide menos de cero (pendingBsAt).
  const totalUsd = Math.max(0, netUsd + chargeUsd);
  const totalBs = vesRate ? Math.max(0, round2(netBs + chargeBs)) : null;

  // Tasa de divisas: solo con bolívares en la caja y por encima de la tasa del sistema (por
  // debajo sería un recargo, y para eso está el suyo). El total en Bs no cambia —a esa tasa, en
  // bolívares se paga lo de siempre—; baja el de divisas, y la diferencia viaja como descuento.
  const fxActivo = fxEnabled && !!vesRate && fxRate > vesRate && (totalBs ?? 0) > 0;
  const fxDiscount = fxActivo
    ? descuentoDivisas({ lineas, manual: discountAmountUsd, recargo: chargeUsd, totalBs, tasa: fxRate })
    : 0;
  const totalUsdCobro = Math.max(0, totalUsd - fxDiscount);
  // Los bolívares que va a pedir el cobro a la tasa especial. Son los de siempre salvo, a veces,
  // un céntimo de redondeo: se muestran estos para que pantalla, cobro y ticket digan lo mismo.
  const totalBsCobro = fxDiscount > 0
    ? totalBsEnTasa({ lineas, descuento: discountAmountUsd + fxDiscount, recargo: chargeUsd, tasa: fxRate })
    : totalBs;

  return {
    subtotalUsd, discountAmountUsd, promoDiscountUsd, lineManualUsd, netUsd,
    subtotalBs, discountAmountBs, promoDiscountBs, lineManualBs, netBs,
    chargeUsd, chargeBs, totalUsd, totalBs,
    fxActivo, fxDiscount, totalUsdCobro, totalBsCobro,
  };
}
