import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { publicApi } from "../services/api";
import { swr, claveProductos } from "../services/publicCache";
import { isIntegerUnit } from "../helpers/unitFormatter";
import { applyBrandColor } from "../helpers/brandColor";
import { useTheme } from "./useTheme";
import { PAGE_SIZE, round3 } from "../components/PublicCatalog/shared";
import { lineTotalFor } from "../helpers/promo";
import { monedaLocal } from "../helpers/currency";

/**
 * Estado y lógica del catálogo público.
 *
 * Vivía dentro de PublicCatalogPage, que acumulaba 37 useState junto a 700 líneas de JSX en
 * el mismo componente. Separarlo sigue el patrón del resto del sistema —useCatalog, usePagos,
 * useEgresos— donde la página solo compone y el hook carga con el estado.
 *
 * Todo lo que persiste va por token: el mismo navegador puede tener abiertos los catálogos de
 * dos tiendas distintas sin que se pisen el carrito ni la identidad.
 */
export function usePublicCatalog(token, initialProductId = null) {
    const { dark, toggle } = useTheme();
    const [store, setStore] = useState(null);
    // Ya llegaron categorías/menú de la sucursal: la carga general de la tienda no las pisa.
    const porSucursal = useRef(false);
    const [currencies, setCurrencies] = useState([]);
    const [categories, setCategories] = useState([]);
    const [warehouses, setWarehouses] = useState([]);
    // Contenido de vitrina que edita la tienda desde Ajustes. Solo lo usan los temas que lo
    // saben pintar; el estándar los ignora y se ve igual que siempre.
    const [banners, setBanners] = useState([]);
    const [features, setFeatures] = useState([]);
    const [menu, setMenu] = useState([]);
    // Entrega y pago que ofrece la tienda (Configuración → Pedidos web). Depende de la sucursal:
    // cada una tiene su ubicación (de ahí se mide el delivery) y sus cuentas: se renueva al elegirla.
    const [checkout, setCheckout] = useState(null);
    const [products, setProducts] = useState([]);
    const [total, setTotal] = useState(0);
    const [search, setSearch] = useState("");
    const [category, setCategory] = useState("");
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState(null);
    const reqRef = useRef(0);

    // ── Ficha de producto ────────────────────────────────────────
    // Cada producto tiene dirección propia (/catalogo/<tienda>/p/<id>): es lo que la tienda
    // comparte por WhatsApp. Abrir una ficha empuja una entrada al historial, así el botón
    // atrás del teléfono cierra la ficha en vez de sacar al cliente del catálogo.
    const [productId, setProductId] = useState(initialProductId);
    const [productDetail, setProductDetail] = useState(null);
    const [productLoading, setProductLoading] = useState(false);
    const [productError, setProductError] = useState(null);
    // Si la ficha se abrió navegando dentro del catálogo hay una entrada nuestra en el
    // historial y cerrar es history.back(); si se llegó por enlace directo NO la hay, y un
    // back() sacaría al cliente de la tienda — ahí se reescribe la dirección y ya.
    const openedViaPush = useRef(false);

    const baseUrl = `/catalogo/${token}`;

    const openProduct = (id) => {
        window.history.pushState({ catalogProduct: id }, "", `${baseUrl}/p/${id}`);
        openedViaPush.current = true;
        setProductId(id);
    };

    const closeProduct = () => {
        if (openedViaPush.current) {
            window.history.back(); // el popstate de abajo limpia el estado
        } else {
            window.history.replaceState(null, "", baseUrl);
            setProductId(null);
        }
    };

    // Atrás/adelante del navegador: la dirección manda y el estado la sigue.
    useEffect(() => {
        const onPop = () => {
            const m = window.location.pathname.match(/\/p\/(\d+)\/?$/);
            setProductId(m ? parseInt(m[1], 10) : null);
            if (!m) openedViaPush.current = false;
        };
        window.addEventListener("popstate", onPop);
        return () => window.removeEventListener("popstate", onPop);
    }, []);

    // La carga de la ficha depende de `branch`, que todavía no existe en este punto del
    // hook (se calcula más abajo, a partir de `warehouses` y `branchId`). Ese efecto va
    // después de esa declaración — buscar "Carga de la ficha de producto" más abajo.

    // Carrito: se guarda por token para que cerrar la pestaña sin querer no borre lo
    // que el cliente venía armando.
    const cartKey = `catalog_cart_${token}`;
    const [cart, setCart] = useState(() => {
        try { return JSON.parse(localStorage.getItem(`catalog_cart_${token}`)) || []; }
        catch { return []; }
    });
    const [cartOpen, setCartOpen] = useState(false);
    const [showCats, setShowCats] = useState(false);
    const [delivery, setDelivery] = useState("");

    // Sucursal elegida. El precio es de la empresa pero el stock es de cada local, así que
    // toda la pantalla cuelga de esto: qué productos se listan y contra qué existencias se
    // valida el pedido. Se recuerda por token —quien vuelve entra directo a su tienda de
    // siempre— y si esa sucursal deja de publicarse, `branch` queda en null y se vuelve a
    // preguntar en vez de mostrarle el catálogo de otra.
    const branchKey = `catalog_branch_${token}`;
    const [branchId, setBranchId] = useState(() => {
        try { return localStorage.getItem(`catalog_branch_${token}`) || ""; }
        catch { return ""; }
    });
    // Volver a la puerta desde la cabecera. Es un estado aparte y no un branchId vacío para
    // no perder cuál era la tienda actual: hace falta para saber si el cliente terminó
    // cambiándose o se quedó donde estaba.
    const [switchingBranch, setSwitchingBranch] = useState(false);

    // Identidad del visitante. Se recuerda en el navegador para que no tenga que
    // escribir su cédula cada vez que abre el enlace.
    const identityKey = `catalog_identity_${token}`;
    const [identity, setIdentity] = useState(() => {
        try { return JSON.parse(localStorage.getItem(`catalog_identity_${token}`)) || null; }
        catch { return null; }
    });

    const saveIdentity = (next) => {
        setIdentity(next);
        try { localStorage.setItem(identityKey, JSON.stringify(next)); } catch { /* modo privado */ }
    };

    // Salir con el carrito lleno se pregunta: cerrar sesión también olvida la tienda, y con
    // ella lo que el cliente venía armando deja de tener sentido.
    const [logoutAsk, setLogoutAsk] = useState(false);
    const requestLogout = () => {
        if (cart.length > 0) return setLogoutAsk(true);
        forgetIdentity();
    };
    const confirmLogout = () => { setLogoutAsk(false); forgetIdentity(); };
    const cancelLogout = () => setLogoutAsk(false);

    const [profileOpen, setProfileOpen] = useState(false);
    const [editingProfile, setEditingProfile] = useState(false);
    const [editName, setEditName] = useState("");
    const [editPhone, setEditPhone] = useState("");

    const openProfileModal = () => {
        if (!identity) return;
        setEditName(identity.name || "");
        setEditPhone(identity.phone || "");
        setEditingProfile(false);
        setProfileOpen(true);
    };

    const handleSaveProfile = () => {
        if (!identity) return;
        const updated = {
            ...identity,
            name: editName.trim(),
            phone: editPhone.trim(),
        };
        saveIdentity(updated);
        setEditingProfile(false);
    };

    const forgetIdentity = () => {
        setIdentity(null);
        setCartOpen(false);
        setOrdersOpen(false);
        setProfileOpen(false);
        setSelectedOrder(null);
        // Cerrar sesión es empezar de cero: también se olvida la tienda elegida, así que al
        // volver a identificarse el cliente puede escoger otra. El carrito se va con ella
        // porque lo que había dentro era stock de la sucursal anterior.
        setBranchId("");
        setSwitchingBranch(false);
        setCart([]);
        try {
            localStorage.removeItem(identityKey);
            localStorage.removeItem(branchKey);
        } catch { /* modo privado */ }
    };

    // Seguimiento de pedidos. Los ids enviados desde este navegador se recuerdan aparte:
    // un pedido rechazado se borra del servidor (no queda como 'anulado', porque nunca fue
    // un documento), así que sin esta lista simplemente desaparecería de la pantalla del
    // cliente sin explicación.
    const placedKey = `catalog_placed_${token}`;
    const [placedIds, setPlacedIds] = useState(() => {
        try { return JSON.parse(localStorage.getItem(`catalog_placed_${token}`)) || []; }
        catch { return []; }
    });
    const [ordersOpen, setOrdersOpen]       = useState(false);
    const [selectedOrder, setSelectedOrder] = useState(null);
    const [myOrders, setMyOrders]           = useState(null);
    const [ordersLoading, setOrdersLoading] = useState(false);
    const [ordersError, setOrdersError]     = useState(null);

    const rememberPlaced = (id) => {
        setPlacedIds(prev => {
            const next = [id, ...prev.filter(x => x !== id)].slice(0, 30);
            try { localStorage.setItem(placedKey, JSON.stringify(next)); } catch { /* modo privado */ }
            return next;
        });
    };

    const loadMyOrders = useCallback(async () => {
        if (!identity) return;
        setOrdersLoading(true);
        setOrdersError(null);
        try {
            const r = await publicApi.myOrders(token, identity.document);
            setMyOrders(r.data.orders || []);
        } catch (e) {
            setOrdersError(e.message || "No se pudieron cargar tus pedidos.");
        } finally {
            setOrdersLoading(false);
        }
    }, [token, identity]);

    const openMyOrders = () => { setOrdersOpen(true); loadMyOrders(); };

    // Pedidos que este navegador envió y el servidor ya no devuelve: la tienda los
    // rechazó. Se muestran igual, para que el cliente no se quede esperando algo que no
    // va a llegar.
    //
    // La consulta trae solo los últimos 15, así que "no está en la lista" no basta: un
    // pedido más viejo que el más antiguo devuelto simplemente quedó fuera de página, no
    // fue rechazado. Los ids son correlativos, así que sirven para distinguirlo.
    const oldestReturnedId = myOrders?.length ? Math.min(...myOrders.map(o => o.id)) : 0;
    const rejectedIds = myOrders
        ? placedIds.filter(id => id > oldestReturnedId && !myOrders.some(o => o.id === id))
        : [];

    // Cuántos siguen en curso, para el distintivo de la cabecera.
    const openOrdersCount = (myOrders || []).filter(o => ["enviado", "confirmado", "listo", "en_camino"].includes(o.stage)).length;

    const [sending, setSending] = useState(false);
    const [sendError, setSendError] = useState(null);
    // Pedido ya registrado en el servidor. Mientras exista, el panel muestra la
    // confirmación en vez del carrito.
    const [placedOrder, setPlacedOrder] = useState(null);
    // Clave de idempotencia del envío en curso: sobrevive a los reintentos y solo se
    // renueva cuando el pedido entra. Sin ella, un doble toque o un reintento por señal
    // mala le deja al comercio el mismo pedido dos veces en la lista.
    const orderKeyRef = useRef(null);

    useEffect(() => {
        try { localStorage.setItem(cartKey, JSON.stringify(cart)); } catch { /* modo privado */ }
    }, [cart, cartKey]);

    const baseCur = currencies.find(c => c.is_base) || null;
    const altCur = monedaLocal(currencies) || null;

    const fmt = (amount, cur) => {
        if (!cur) return "";
        const value = parseFloat(amount) * (cur.is_base ? 1 : cur.exchange_rate);
        // Sin separador de miles, como el resto del sistema: el cliente ve el mismo número que
        // le dirá la caja y el del ticket. El "$" va pegado ("$36.00"); los símbolos con
        // letras llevan espacio ("Bs. 30926.26").
        return cur.symbol === "$" ? `$${value.toFixed(2)}` : `${cur.symbol} ${value.toFixed(2)}`;
    };

    const ordersEnabled = !!store?.orders_enabled;
    // La identificación solo tiene sentido si la tienda acepta pedidos: es lo que enlaza
    // al visitante con su ficha. Con los pedidos apagados el enlace es una vitrina y pedir
    // la cédula para mirar precios no aportaría nada.
    // `store` null todavía = cabecera cargando; no se decide nada hasta tenerla.
    const gated = !!store && ordersEnabled && !identity;

    // Con una sola tienda publicada no hay nada que preguntar. Con ninguna —la empresa no
    // marcó ningún almacén como local de venta— se sigue con el stock de la empresa, que es
    // como funcionaba el catálogo antes de que existieran las sucursales.
    const branch = warehouses.find(w => String(w.id) === String(branchId))
        || (warehouses.length === 1 ? warehouses[0] : null);
    // Va después de la identificación: primero el cliente dice quién es y recién entonces
    // elige tienda. Al revés, quien cerraba sesión volvía a la cédula pero ya no podía
    // cambiar de sucursal, porque la elección seguía guardada de la visita anterior.
    const branchGate = !!store && !gated && warehouses.length > 1 && (!branch || switchingBranch);
    // Cada sede puede tener su WhatsApp: el botón flotante, la consulta por un producto, el pie
    // y "Escribir a la tienda" van al de la sucursal elegida. Sin número propio, el de la empresa.
    const tienda = useMemo(
        () => (store && branch?.whatsapp ? { ...store, whatsapp: branch.whatsapp } : store),
        [store, branch?.whatsapp],
    );

    // Categorías (y el menú, que se arma a partir de ellas) según la sucursal.
    //
    // La carga inicial de la tienda —más arriba, al montar— no puede saberlo: el cliente
    // todavía no eligió dónde compra. Sin esto, "Nuestras categorías" y el menú mostraban lo
    // que tuviera publicado CUALQUIER sucursal de la empresa, y una tienda sin ese producto
    // se veía con categorías que al tocarlas daban "no se encontraron productos" — la vitrina
    // parecía rota en vez de simplemente vacía ahí.
    //
    // Solo se piden de nuevo categorías y menú, no la tienda entera: nombre, logo, moneda y
    // banners no cambian con la sucursal, y repetirlos sería tráfico de más sin necesidad.
    useEffect(() => {
        if (!branch?.id) return;
        let alive = true;
        const aplicar = (r) => {
            if (!alive) return;
            porSucursal.current = true;
            setCategories(r.data.categories || []);
            setMenu(r.data.menu || []);
            setCheckout(r.data.checkout || null);
        };
        const { cached, fresh } = swr(`s:${token}:${branch.id}`, () => publicApi.getStore(token, { warehouse_id: branch.id }));
        if (cached) aplicar(cached);
        fresh.then(aplicar).catch(() => { /* si falla, se queda con la lista de la carga inicial */ });
        return () => { alive = false; };
    }, [token, branch?.id]);

    // Carga de la ficha de producto. Depende de `branch`: de ella salen el precio y la
    // disponibilidad, así que cambiar de sucursal con la ficha abierta la vuelve a pedir —
    // puede pasar de disponible a "no está en esta tienda".
    useEffect(() => {
        if (!productId) { setProductDetail(null); setProductError(null); return; }
        let alive = true;
        setProductLoading(true);
        setProductError(null);
        publicApi.getProduct(token, productId, { warehouse_id: branch?.id || "" })
            .then((r) => { if (alive) setProductDetail(r.data); })
            .catch((e) => { if (alive) setProductError(e.status === 404 ? "Este producto ya no está disponible." : (e.message || "No se pudo cargar el producto.")); })
            .finally(() => alive && setProductLoading(false));
        return () => { alive = false; };
    }, [token, productId, branch?.id]);

    const chooseBranch = (id) => {
        // Cambiar de tienda cambia el catálogo: lo que estaba en el carrito puede no existir
        // en la otra. Se vacía en vez de dejar que el pedido lo rechace línea por línea.
        if (branch && String(branch.id) !== String(id)) setCart([]);
        setBranchId(String(id));
        setSwitchingBranch(false);
        setCartOpen(false);
        try { localStorage.setItem(branchKey, String(id)); } catch { /* modo privado */ }
    };

    // lineTotalFor ya descuenta las unidades gratis de una promo "compra y lleva" cuando la
    // cantidad de la línea completa el mínimo — mismo cálculo que hace el servidor al
    // confirmar el pedido (ver createOrder), para que el total en pantalla no cambie
    // sorpresivamente al enviar.
    const cartTotal = cart.reduce((sum, it) => sum + lineTotalFor(it), 0);

    // Paso de cantidad: las unidades contables van de uno en uno; peso y volumen admiten
    // medios, que es como se pide en mostrador ("medio kilo").
    const stepFor = (unit) => (isIntegerUnit(unit) ? 1 : 0.5);

    // honorPromo: solo la sección "Ofertas y combos" lo pasa en true. Desde cualquier otro
    // lado —una categoría, el buscador, la ficha del producto— agregar es agregar de a uno,
    // como siempre: la promo es un anuncio de esa sección, no algo que el producto arrastre
    // consigo a cualquier lista donde aparezca. El descuento en sí (freeUnitsFor) sigue
    // aplicándose igual en todos lados en cuanto la cantidad de la línea cruce el mínimo.
    //
    // Con honorPromo, CADA toque agrega el grupo completo (12), no solo el primero: la
    // sección es justo para comprar la promoción, así que "Agregar otro" ahí significa "otra
    // promoción", no "una lata más" — dos toques arman 24, tres 36. Fuera de esa sección
    // "Agregar otro" sigue siendo la unidad de siempre.
    // Producto con variantes en el que se tocó "Agregar": se elige talla o color en el
    // selector (VariantChooserModal, montado en PublicCatalogPage) y entra la variante.
    const [variantPick, setVariantPick] = useState(null);
    // Plato con adicionales (término, extras): "Agregar" abre la ficha para elegirlos
    // (AddonChooserModal, montado en PublicCatalogPage). El tema de menú usa su propia ficha.
    const [addonPick, setAddonPick] = useState(null);

    const addToCart = (p, honorPromo = false) => {
        if (p?.has_variants) { setVariantPick(p); return; }
        if (p?.addons?.length) { setAddonPick(p); return; }
        const grupo = (p.promo_buy_qty && p.promo_get_qty) ? p.promo_buy_qty + p.promo_get_qty : null;
        setCart(prev => {
            const found = prev.find(it => it.id === p.id);
            if (found) {
                const currentQty = typeof found.qty === "number" ? found.qty : (parseFloat(found.qty) || 0);
                const paso = (honorPromo && grupo) ? grupo : stepFor(found.unit);
                return prev.map(it => it.id === p.id ? { ...it, qty: round3(currentQty + paso) } : it);
            }
            const qtyInicial = (honorPromo && grupo) ? grupo : stepFor(p.unit);
            return [...prev, {
                id: p.id, name: p.name, price: p.price, unit: p.unit, image_url: p.image_url,
                promo_buy_qty: p.promo_buy_qty ?? null, promo_get_qty: p.promo_get_qty ?? null,
                qty: qtyInicial,
            }];
        });
    };

    // Agregar desde el modal de "personalizar" del tema de menú: cantidad y nota elegidas a
    // mano, no el paso de a uno de addToCart. La nota es del PRODUCTO —una por línea, no una
    // por cada vez que se toca "+"—, así que reabrir el modal sobre algo que ya está en el
    // carrito reemplaza cantidad y nota en vez de sumar una línea aparte: es la misma línea,
    // solo que el cliente decidió pedir más o cambiar lo que había escrito.
    const setCartItem = (p, qty, rawNote) => {
        if (p?.has_variants) { setVariantPick(p); return; }
        const note = String(rawNote || "").trim().slice(0, 200) || null;
        const cantidad = parseFloat(qty);
        setCart(prev => {
            const sinEsteProducto = prev.filter(it => it.id !== p.id);
            if (!(cantidad > 0)) return sinEsteProducto; // 0 = quitarlo del carrito
            return [...sinEsteProducto, {
                id: p.id, name: p.name, price: p.price, unit: p.unit, image_url: p.image_url,
                promo_buy_qty: p.promo_buy_qty ?? null, promo_get_qty: p.promo_get_qty ?? null,
                qty: cantidad, note: note || undefined,
            }];
        });
    };

    // Plato con adicionales: cada combinación (opciones + nota) es su propia línea, con id propio
    // ("32:1,4:sin hielo"), así dos hamburguesas con distinto término no se mezclan. El precio de
    // la línea es el del plato; los extras van aparte en extras_price (ver lineTotalFor), igual
    // que en la venta, donde cada extra es una línea propia.
    const addAddonItem = (p, qty, rawNote, options = []) => {
        const note = String(rawNote || "").trim().slice(0, 200) || null;
        const cantidad = parseFloat(qty);
        if (!(cantidad > 0)) return;
        const ids = options.map(o => o.id).sort((a, b) => a - b);
        const key = `${p.id}:${ids.join(",")}:${(note || "").toLowerCase()}`;
        const extras = options.reduce((s, o) => s + (Math.round((parseFloat(o.price) || 0) * 100) / 100), 0);
        setCart(prev => {
            const found = prev.find(it => it.id === key);
            if (found) return prev.map(it => it.id === key ? { ...it, qty: round3((parseFloat(it.qty) || 0) + cantidad) } : it);
            return [...prev, {
                id: key, product_id: p.id, name: p.name, price: p.price, unit: p.unit, image_url: p.image_url,
                promo_buy_qty: p.promo_buy_qty ?? null, promo_get_qty: p.promo_get_qty ?? null,
                qty: cantidad, note: note || undefined,
                options: options.map(o => ({ id: o.id, name: o.name, price: o.price })), extras_price: extras,
            }];
        });
    };

    const changeQty = (id, delta) => {
        setCart(prev => prev.flatMap(it => {
            if (it.id !== id) return [it];
            const currentQty = typeof it.qty === "number" ? it.qty : (parseFloat(it.qty) || 0);
            const next = round3(currentQty + delta * stepFor(it.unit));
            return next > 0 ? [{ ...it, qty: next }] : [];
        }));
    };

    const setQtyDirect = (id, raw) => {
        if (raw === "") {
            setCart(prev => prev.map(it => it.id === id ? { ...it, qty: "" } : it));
            return;
        }
        let targetNq = parseFloat(raw);
        if (isNaN(targetNq)) return;
        setCart(prev => prev.map(it => {
            if (it.id !== id) return it;
            const isInt = isIntegerUnit(it.unit);
            let nq = targetNq;
            if (isInt) {
                nq = Math.floor(nq);
            } else {
                nq = round3(nq);
            }
            return { ...it, qty: nq };
        }));
    };

    const handleQtyBlur = (id, unit) => {
        setCart(prev => prev.flatMap(it => {
            if (it.id !== id) return [it];
            const num = parseFloat(it.qty);
            if (isNaN(num) || num <= 0) {
                const minVal = isIntegerUnit(unit) ? 1 : stepFor(unit);
                return [{ ...it, qty: minVal }];
            }
            return [it];
        }));
    };

    const removeFromCart = (id) => setCart(prev => prev.filter(it => it.id !== id));
    const clearCart = () => { setCart([]); setCartOpen(false); };

    // Los datos del cliente ya se capturaron al entrar, así que aquí solo queda el
    // carrito: pedirlos otra vez en el panel sería repetir el mismo formulario.
    const canSubmit = !!identity && cart.length > 0;

    // Con entrega o pago configurados, "Enviar" abre el paso final (CheckoutSheet) y es ese paso
    // el que envía, con lo que eligió el cliente. Sin nada configurado, se envía directo.
    const [checkoutOpen, setCheckoutOpen] = useState(false);
    const usesCheckout = !!checkout?.enabled;

    // Envía el pedido al comercio. El detalle viaja a su sistema, no por WhatsApp: allá
    // queda como una cuenta pendiente que pueden facturar. El carrito se vacía solo
    // cuando el servidor confirma; si algo falla, el cliente no pierde lo que armó.
    const submitOrder = async (arg = null) => {
        // Los temas lo llaman desde un onClick (llega el evento); solo el paso final manda datos.
        const extra = arg?.fromCheckout ? arg : null;
        if (!canSubmit || sending) return;
        if (usesCheckout && !extra) { setSendError(null); setCheckoutOpen(true); return; }
        if (!orderKeyRef.current) {
            orderKeyRef.current = crypto?.randomUUID?.() ?? `o-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        }
        setSending(true);
        setSendError(null);
        try {
            const r = await publicApi.createOrder(token, {
                items: cart.map(it => ({ product_id: it.product_id ?? it.id, quantity: it.qty, note: it.note || null, options: it.options?.map(o => o.id) })),
                customer_name: identity.name,
                customer_phone: identity.phone,
                customer_document: identity.document,
                note: extra ? extra.note : delivery.trim(),
                idempotency_key: orderKeyRef.current,
                // El pedido nace en la tienda que el cliente eligió: es contra ese stock que
                // se valida y es esa caja la que lo verá.
                warehouse_id: branch?.id || null,
                ...(extra ? { fulfillment: extra.fulfillment, delivery: extra.delivery, payment: extra.payment } : {}),
            });
            orderKeyRef.current = null;
            setPlacedOrder({ id: r.data.id, total: r.data.total, payment: r.data.payment || null, fulfillment: extra?.fulfillment || null });
            setCart([]);
            setCheckoutOpen(false);
            // La confirmación vive en el carrito de cada tema.
            setCartOpen(true);
            rememberPlaced(r.data.id);
            loadMyOrders();
        } catch (e) {
            setSendError(e.message || "No se pudo enviar el pedido. Intenta de nuevo.");
        } finally {
            setSending(false);
        }
    };

    // Reportar el pago de un pedido ya enviado, desde su detalle en "Mis pedidos".
    const [reportOrder, setReportOrder] = useState(null);
    const canReportPayment = !!checkout?.payment_options?.length;
    const sendPaymentReport = async (order, pago) => {
        await publicApi.reportPayment(token, order.id, { ...pago, document: identity.document });
        // La hoja NO se cierra aquí: muestra "Pago reportado" y se cierra sola después
        // (ReportPaymentModal), para que el cliente vea que el pago entró.
        // El detalle abierto se refresca con el estado nuevo del pago.
        const r = await publicApi.myOrders(token, identity.document).catch(() => null);
        if (r) {
            const orders = r.data.orders || [];
            setMyOrders(orders);
            setSelectedOrder(prev => (prev ? orders.find(o => o.id === prev.id) || prev : prev));
        }
    };

    // Mensaje corto a propósito: el detalle ya está en el sistema del comercio. Esto solo
    // abre la conversación para que puedan responder y mandar la factura.
    const waHref = (tienda?.whatsapp && placedOrder)
        ? `https://wa.me/${tienda.whatsapp}?text=${encodeURIComponent(
            `Hola, acabo de enviar el pedido #${placedOrder.id} a nombre de ${identity?.name || ""}.`
        )}`
        : null;

    const closeConfirmation = () => {
        setPlacedOrder(null);
        setCartOpen(false);
        setDelivery("");
    };

    // Cabecera de la tienda: una sola vez. Con lo guardado de la visita anterior (swr) la
    // portada se dibuja al instante y se corrige cuando llega lo fresco; solo si no hay nada
    // guardado y la red falla se muestra "no disponible".
    useEffect(() => {
        let alive = true;
        const aplicar = (r) => {
                if (!alive) return;
                setStore(r.data.store);
                // El catálogo hereda el color de la empresa: para el cliente final esta
                // página es la tienda, no un módulo del POS.
                if (r.data.store?.brand_color) applyBrandColor(r.data.store.brand_color);
                // En la vitrina el dólar se escribe "$", no "Ref.": "Ref." es lenguaje de caja
                // (el monto de referencia del ERP) y al cliente final no le dice nada. Se
                // cambia aquí, en la fuente, para que precios, carrito, pedido y el mensaje
                // de WhatsApp digan lo mismo.
                setCurrencies((r.data.currencies || []).map((c) =>
                    c.code === "USD" || /^ref\.?$/i.test(String(c.symbol || "").trim()) ? { ...c, symbol: "$" } : c));
                setWarehouses(r.data.warehouses || []);
                setBanners(r.data.banners || []);
                setFeatures(r.data.features || []);
                // Categorías, menú y checkout de la SUCURSAL mandan sobre los generales: con la
                // caché, la versión por sucursal puede llegar antes que esta y no debe pisarse.
                if (!porSucursal.current) {
                    setCategories(r.data.categories || []);
                    setMenu(r.data.menu || []);
                    setCheckout(r.data.checkout || null);
                }
        };
        const { cached, fresh } = swr(`s:${token}`, () => publicApi.getStore(token));
        if (cached) aplicar(cached);
        fresh.then(aplicar).catch(() => { if (alive && !cached) setError("Este catálogo no está disponible."); });
        return () => { alive = false; };
    }, [token]);

    // Productos: se recargan al buscar o cambiar de categoría (con debounce en la búsqueda).
    // Mientras el visitante no se identifique no se pide nada: la pantalla que vería son
    // los datos de la tienda, no un catálogo.
    // Tampoco antes de tener la tienda: hasta que no se sepa si hay sucursales, pedir
    // productos sería listar el stock de todas para reemplazarlo enseguida.
    //
    // En el tema boutique la portada no usa esta lista (tiene sus carriles propios, que piden
    // lo suyo): pedirla ahí era una consulta más en la carga, compitiendo con lo que sí se ve.
    // Se pide en cuanto el cliente busca o entra a una categoría.
    //
    // Con swr: la misma categoría vista antes aparece al instante y se refresca por detrás. Las
    // búsquedas no se guardan en el navegador (solo se unen las repetidas).
    const portadaPropia = store?.theme === "boutique" && !search && !category;
    useEffect(() => {
        if (!store || gated || branchGate || portadaPropia) return;
        const id = ++reqRef.current;
        setLoading(true);
        const t = setTimeout(() => {
            const params = { search, category_id: category, limit: PAGE_SIZE, offset: 0, warehouse_id: branch?.id || "" };
            const { cached, fresh } = swr(claveProductos(token, params), () => publicApi.getProducts(token, params), { persist: !search });
            if (cached) {
                setProducts(cached.data.products || []);
                setTotal(cached.data.total || 0);
                setLoading(false);
            }
            fresh
                .then(r => {
                    if (id !== reqRef.current) return; // llegó tarde, ya hay otra búsqueda
                    setProducts(r.data.products || []);
                    setTotal(r.data.total || 0);
                })
                .catch(() => id === reqRef.current && !cached && setError("No se pudieron cargar los productos."))
                .finally(() => id === reqRef.current && setLoading(false));
        }, search ? 300 : 0);
        return () => clearTimeout(t);
        // `store` entra por su id de tienda y no como objeto: el objeto cambia cuando lo fresco
        // reemplaza a lo guardado, y eso volvía a pedir la lista sin que nada hubiera cambiado.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token, search, category, gated, !!store, branchGate, branch?.id, portadaPropia]);

    // Una carga al entrar para que el distintivo de "Mis pedidos" diga algo desde el
    // principio. No se repite sola: quien esté esperando abre el panel y ve el estado
    // fresco, sin dejar el teléfono consultando en bucle.
    // Va un momento después de abrir: es solo para el número de la cabecera, y pedirlo junto
    // con la tienda y los carriles le quitaba conexión a lo que el cliente sí está mirando.
    useEffect(() => {
        if (!identity || gated) return;
        const t = setTimeout(loadMyOrders, 1500);
        return () => clearTimeout(t);
    }, [identity, gated, loadMyOrders]);

    const loadMore = useCallback(() => {
        if (loadingMore || products.length >= total) return;
        setLoadingMore(true);
        publicApi.getProducts(token, { search, category_id: category, limit: PAGE_SIZE, offset: products.length, warehouse_id: branch?.id || "" })
            .then(r => setProducts(p => [...p, ...(r.data.products || [])]))
            .catch(() => { })
            .finally(() => setLoadingMore(false));
    }, [token, search, category, products.length, total, loadingMore, branch?.id]);

    return {
        // tema
        dark, toggle,
        // tienda y catálogo
        store: tienda, currencies, categories, products, total, error,
        banners, features, menu,
        search, setSearch, category, setCategory,
        loading, loadingMore, loadMore,
        baseCur, altCur, fmt, ordersEnabled, gated,
        // sucursal
        warehouses, branch, branchGate, chooseBranch, openBranchGate: () => setSwitchingBranch(true),
        // ficha de producto
        productId, productDetail, productLoading, productError, openProduct, closeProduct,
        // carrito
        cart, cartTotal, cartOpen, setCartOpen,
        addToCart, setCartItem, changeQty,
        variantPick, setVariantPick, setQtyDirect, handleQtyBlur, removeFromCart, clearCart,
        addonPick, setAddonPick, addAddonItem,
        showCats, setShowCats, delivery, setDelivery,
        // identidad y perfil
        identity, saveIdentity, forgetIdentity,
        requestLogout, logoutAsk, confirmLogout, cancelLogout,
        profileOpen, setProfileOpen, openProfileModal, handleSaveProfile,
        editingProfile, setEditingProfile,
        editName, setEditName, editPhone, setEditPhone,
        // pedidos
        ordersOpen, setOrdersOpen, openMyOrders, loadMyOrders,
        myOrders, ordersLoading, ordersError,
        selectedOrder, setSelectedOrder,
        rejectedIds, openOrdersCount,
        // envío
        canSubmit, submitOrder, sending, sendError,
        placedOrder, closeConfirmation, waHref,
        // entrega y pago
        checkout, usesCheckout, checkoutOpen, setCheckoutOpen,
        reportOrder, setReportOrder, canReportPayment, sendPaymentReport,
    };
}
