// src/constants/tabs.js
export const ALL_TABS = [
    // El Dashboard va bajo el permiso de Reportes: muestra facturación, cobranza, saldo en
    // cajas y cuentas por cobrar, que es la misma información gerencial de ese módulo. Un
    // cajero no debe verla, y antes la veía porque el tab no pedía permiso alguno.
    { key: "Dashboard",     label: "Dashboard",     mobileLabel: "Inicio",     perm: "reports.view",    color: "from-teal-500 to-teal-700" },
    { key: "Cobro",         label: "Venta (POS)",   mobileLabel: "Venta",      perm: "sales.view",      color: "from-emerald-500 to-emerald-700" },
    // Agenda de citas: extra por empresa. Varios permisos abren la pantalla: el profesional
    // (agenda.own) ve solo la suya.
    { key: "Agenda",        label: "Agenda",        mobileLabel: "Agenda",     perm: ["agenda.own", "agenda.view", "agenda.book", "agenda.setup"], companyFlag: "citas_enabled", color: "from-teal-500 to-teal-700" },
    // Bandeja de los pedidos del catálogo: se revisan y se aceptan antes de pasar a la caja.
    // Para toda empresa con el catálogo público encendido.
    { key: "Pedidos",       label: "Pedidos",       mobileLabel: "Pedidos",    perm: "sales.create",    companyFlag: "catalog_enabled",     color: "from-sky-500 to-sky-700" },
    { key: "Catálogo",      label: "Catálogo",      mobileLabel: "Catálogo",   perm: "products.view",   color: "from-violet-500 to-violet-700" },
    { key: "Clientes",      label: "Contactos",     mobileLabel: "Contactos",   perm: "customers.view",  color: "from-sky-500 to-sky-700" },
    { key: "Inventario",    label: "Inventario / Sucursales", mobileLabel: "Inventario", perm: "inventory.view",  color: "from-amber-500 to-amber-700" },
    { key: "Compras",       label: "Compras",       mobileLabel: "Compras",    perm: "purchases.view",  color: "from-orange-500 to-orange-700" },
    // `companyFlag`: además del permiso, la empresa tiene que tener el módulo contratado
    // (lo enciende el superusuario en Empresas, como la vitrina).
    { key: "Fábrica",       label: "Fábrica",       mobileLabel: "Fábrica",    perm: "factory.view",    companyFlag: "fabrica_enabled", color: "from-stone-500 to-stone-700" },
    { key: "Cocina",        label: "Cocina",        mobileLabel: "Cocina",     perm: "kitchen.view",    companyFlag: "cocina_enabled",  color: "from-red-500 to-red-700" },
    // Fichas técnicas de los platos: costo, food cost y lo que descuenta cada venta. Mismo
    // interruptor de restaurante; se trabaja con los permisos del catálogo.
    { key: "Recetas",       label: "Recetas",       mobileLabel: "Recetas",    perm: "products.view",   companyFlag: "cocina_enabled",  color: "from-lime-500 to-lime-700" },
    // Mismo interruptor de restaurante que Cocina.
    { key: "Mesas",        label: "Mesas",         mobileLabel: "Mesas",      perm: "tables.view",     companyFlag: "cocina_enabled",  color: "from-orange-500 to-orange-700" },
    // Comisiones por vendedor: extra por empresa. Elegir el vendedor en la caja no pide este
    // permiso (va con cobrar); la pantalla es del dueño.
    { key: "Comisiones",    label: "Comisiones",    mobileLabel: "Comisiones", perm: "commissions.view", companyFlag: "comisiones_enabled", color: "from-fuchsia-500 to-fuchsia-700" },
    // Propinas: extra por empresa. Marcar la propina y elegir el mesonero en la caja no pide
    // este permiso (va con cobrar); la pantalla es del dueño.
    { key: "Propinas",      label: "Propinas",      mobileLabel: "Propinas",   perm: "tips.view",       companyFlag: "propinas_enabled", color: "from-amber-500 to-amber-700" },
    // Nómina básica: extra por empresa. Sueldo, horario referencial, adelantos, préstamos y pago.
    { key: "Nómina",        label: "Nómina",        mobileLabel: "Nómina",     perm: "nomina.view",     companyFlag: "nomina_enabled", color: "from-sky-500 to-sky-700" },
    // Cobranza por sectores: extra por empresa. El cobrador de calle ve solo sus sectores.
    { key: "Cobranza",      label: "Cobranza",      mobileLabel: "Cobranza",   perm: ["cobranza.view", "cobranza.manage"], companyFlag: "cobranza_enabled", color: "from-emerald-500 to-emerald-700" },
    { key: "Contabilidad",  label: "Contabilidad",  mobileLabel: "Contab.",    perm: "accounting.view", color: "from-green-500 to-green-700" },
    { key: "Reportes",      label: "Reportes",      mobileLabel: "Reportes",   perm: "reports.view",    color: "from-indigo-500 to-indigo-700" },
    // Deja de ser exclusivo del admin: con el permiso `employees` un encargado gestiona el
    // personal de SU sucursal. El backend es el que impone ese recorte —y que no pueda crear
    // administradores—; acá solo se decide a quién se le muestra el módulo.
    { key: "Empleados",     label: "Empleados",     mobileLabel: "Usuarios",   perm: "employees.view",  color: "from-pink-500 to-pink-700" },
    { key: "Empresas",      label: "Empresas",      mobileLabel: "Empresas",   superuserOnly: true, color: "from-rose-500 to-rose-700" },
    // Aparte de Configuración a propósito: tocar la tasa del día es tarea de caja/admin, no
    // de dueño de empresa, y antes exigía el mismo permiso que abre el RIF y la facturación.
    { key: "Monedas",       label: "Monedas",       mobileLabel: "Monedas",    perm: "currencies.view", color: "from-cyan-500 to-cyan-700" },
    { key: "Configuración", label: "Configuración", mobileLabel: "Config.",    perm: "config.view",     color: "from-slate-500 to-slate-700" },
];

// Se conserva solo por compatibilidad con pantallas viejas: la matriz de Roles se dibuja
// con el catálogo que publica el backend (GET /employees/permissions).
export const PERM_LABELS = [
    { key: "sales",      label: "Ventas (POS)" },
    { key: "products",   label: "Catálogo / Productos" },
    { key: "customers",  label: "Clientes" },
    { key: "inventory",  label: "Inventario" },
    { key: "purchases",  label: "Compras" },
    { key: "accounting", label: "Contabilidad" },
    { key: "reports",    label: "Reportes" },
    // Gestionar el personal de su propia sucursal. Nunca alcanza para tocar usuarios de otra
    // sucursal ni para crear administradores: eso lo bloquea el backend.
    { key: "employees",  label: "Usuarios de su sucursal" },
    { key: "config",     label: "Configuración" },
];
