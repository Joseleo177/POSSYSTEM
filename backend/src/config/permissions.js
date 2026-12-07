'use strict';

// Catálogo único de permisos del sistema. Es la fuente de verdad: las rutas piden claves de
// aquí, la migración expande los permisos viejos según este mapa y la pantalla de Roles se
// dibuja a partir de él. Agregar una acción es agregarla acá y usarla en su ruta.
//
// Formato de la clave: "modulo.accion". En el rol se guardan como { "sales.create": true }.
//
// Sobre los módulos sueltos (series, journals, currencies): antes vivían todos dentro de
// `config`, que terminó siendo un segundo administrador —quien lo tenía tocaba la
// numeración fiscal, las cajas, las tasas y los respaldos, además de anular ventas—. Cada
// uno pasa a ser su propio permiso.
//
// Los respaldos no están acá y no es un olvido: el archivo es un pg_dump de la base entera,
// con los datos de todas las empresas dentro. Eso no es concedible desde una empresa, así
// que la pantalla la protege el guard `superuser` (ver middleware/auth.js) y no un permiso.
const MODULES = [
  {
    key: 'sales',
    label: 'Ventas (POS)',
    actions: [
      { key: 'view',     label: 'Ver ventas' },
      // Solo gobierna el botón (y el F5) del POS. El listado sale de GET /sales, que sigue
      // bajo sales.view porque es el mismo que usa la pantalla de Ventas.
      { key: 'pending',  label: 'Ver facturas pendientes en el POS' },
      { key: 'create',   label: 'Cobrar / facturar' },
      // Descuento global y por línea. El tope para quien no es administrador sale de
      // Configuración → Punto de venta (discount_max_pct).
      { key: 'discount', label: 'Dar descuentos' },
      // Cobrar las divisas por encima de la tasa oficial (ver services/sales/fxRate.js). No
      // pasa por el tope de descuentos: la diferencia la fija la tasa que se teclea.
      { key: 'fx',       label: 'Cobrar a tasa de divisas' },
      // Entregar efectivo de la caja contra un pago por punto o pago móvil con comisión (ver
      // services/cashAdvances). Saca billetes de la gaveta: facultad nueva, solo el admin de
      // entrada.
      { key: 'advance',  label: 'Dar avances de efectivo' },
      { key: 'edit',     label: 'Editar cuenta abierta' },
      { key: 'void',     label: 'Anular venta' },
      { key: 'credit',   label: 'Entregar a crédito' },
      { key: 'forgive',  label: 'Exonerar saldo por cobrar' },
      { key: 'return',   label: 'Devoluciones y canjes' },
      { key: 'cash',     label: 'Abrir y cerrar caja' },
    ],
  },
  {
    key: 'products',
    label: 'Catálogo / Productos',
    actions: [
      { key: 'view',   label: 'Ver catálogo' },
      { key: 'create', label: 'Crear productos' },
      { key: 'edit',   label: 'Editar productos y precios' },
      { key: 'delete', label: 'Eliminar productos' },
    ],
  },
  {
    key: 'customers',
    label: 'Clientes y proveedores',
    actions: [
      { key: 'view',   label: 'Ver contactos' },
      { key: 'create', label: 'Crear contactos' },
      { key: 'edit',   label: 'Editar contactos' },
      { key: 'delete', label: 'Eliminar contactos' },
      { key: 'credit', label: 'Ajustar y devolver crédito' },
      // Cargar lo que el cliente debía antes del sistema (services/customers/priorDebt.js): crea
      // deuda sin mercancía detrás, así que no va en ningún LEGACY_MAP. Solo el admin de entrada.
      { key: 'prior_debt', label: 'Cargar deudas anteriores' },
      // Cruzar lo que se le debe a un proveedor con lo que él le debe a la tienda (services/
      // cruces): salda deuda de los dos lados sin mover caja. Permiso aparte, fuera de todo
      // LEGACY_MAP: solo el admin de entrada (decisión del usuario, 23-11-2026).
      { key: 'cross', label: 'Cruzar cuentas con proveedores' },
      // Unir dos contactos que son la misma persona (services/customers/fusion.js). No se puede
      // deshacer: fuera de todo LEGACY_MAP, solo el admin de entrada.
      { key: 'merge', label: 'Fusionar contactos duplicados' },
    ],
  },
  {
    key: 'inventory',
    label: 'Inventario',
    actions: [
      { key: 'view',     label: 'Ver existencias' },
      { key: 'adjust',   label: 'Ajustar stock' },
      { key: 'transfer', label: 'Despachar transferencias' },
      { key: 'receive',  label: 'Recibir transferencias' },
      // Crear, editar y borrar almacenes, y asignar usuarios a ellos, NO figuran aquí a
      // propósito: son de `admin` y nada más. La razón está en la ruta de asignación —quien
      // reparte los almacenes se los puede repartir a sí mismo—, así que ofrecerlo como
      // permiso marcable sería tender la trampa en la propia pantalla de Roles.
    ],
  },
  {
    key: 'purchases',
    label: 'Compras',
    actions: [
      { key: 'view',    label: 'Ver órdenes' },
      { key: 'create',  label: 'Crear órdenes' },
      { key: 'edit',    label: 'Editar y confirmar' },
      { key: 'receive', label: 'Recibir mercancía' },
      { key: 'pay',     label: 'Pagar a proveedor' },
      { key: 'delete',  label: 'Eliminar órdenes' },
    ],
  },
  {
    key: 'accounting',
    label: 'Contabilidad',
    actions: [
      { key: 'view',    label: 'Ver movimientos' },
      { key: 'income',  label: 'Registrar ingresos' },
      { key: 'expense', label: 'Registrar egresos' },
      { key: 'void',    label: 'Anular movimientos' },
      { key: 'delete',  label: 'Eliminar movimientos' },
      // Subir extractos y casarlos con cobros, ingresos y egresos. Registra comisiones y
      // movimientos desde el extracto, así que se concedió a quien ya registraba egresos. No
      // va en ningún LEGACY_MAP: es una facultad nueva y nadie la hereda en silencio.
      { key: 'reconcile', label: 'Conciliar bancos' },
      // Decir que el pago que reportó un cliente desde el catálogo está (o no) en el banco. Lo
      // que casa con un extracto se confirma solo; esto es para revisarlo a mano. Se concedió a
      // quien ya conciliaba (migración 20261101150000-pedidos-web-entrega-pago).
      { key: 'confirm',   label: 'Confirmar pagos reportados por clientes' },
    ],
  },
  {
    // Módulo Fábrica: solo aparece en empresas con companies.fabrica_enabled (ver
    // routes/factory.js). No va en ningún LEGACY_MAP: es nuevo y nadie lo hereda.
    key: 'factory',
    label: 'Fábrica',
    actions: [
      { key: 'view',    label: 'Ver órdenes y láminas' },
      { key: 'manage',  label: 'Registrar láminas, órdenes y devoluciones' },
      // Aparte porque consume un correlativo de la serie fiscal.
      { key: 'invoice', label: 'Facturar órdenes' },
    ],
  },
  {
    // Pantalla de cocina: solo aparece en empresas con companies.cocina_enabled (ver
    // routes/kitchen.js). Es nuevo, así que tampoco va en ningún LEGACY_MAP.
    key: 'kitchen',
    label: 'Cocina',
    actions: [
      { key: 'view',   label: 'Ver comandas' },
      { key: 'manage', label: 'Marcar comandas (en preparación, lista, entregada)' },
    ],
  },
  {
    // Producción de cocina (app Recetas): registrar las tandas de las preparaciones (la olla de
    // sopa, la salsa). Mismo interruptor de restaurante. Se concedió por migración a quien ya
    // marcaba comandas o ajustaba inventario: producir es mover inventario.
    key: 'production',
    label: 'Producción de cocina',
    actions: [
      { key: 'view',   label: 'Ver la producción' },
      { key: 'manage', label: 'Registrar y anular producción (ollas, salsas)' },
    ],
  },
  {
    // Mapa de mesas: va con el mismo interruptor de restaurante (companies.cocina_enabled).
    // Ver el mapa se concedió por migración a quien ya cobraba; el plano solo lo edita quien
    // lo reciba aparte.
    key: 'tables',
    label: 'Mesas',
    actions: [
      { key: 'view',   label: 'Ver el mapa de mesas' },
      // Lo del mesonero: abrir mesas, sumar rondas y mandarlas a cocina. No cobra: eso sigue
      // siendo sales.create, que el rol Mesonero no tiene.
      { key: 'serve',  label: 'Tomar pedidos en las mesas' },
      { key: 'layout', label: 'Editar el plano (áreas y mesas)' },
    ],
  },
  {
    // Comisiones por vendedor: solo en empresas con companies.comisiones_enabled (ver
    // routes/commissions.js). Nuevo, fuera de todo LEGACY_MAP: de entrada solo el admin.
    // Elegir el vendedor en la caja NO pide nada de esto: va con sales.create.
    key: 'commissions',
    label: 'Comisiones',
    actions: [
      { key: 'view',   label: 'Ver comisiones y estados de cuenta' },
      { key: 'manage', label: 'Crear y editar vendedores' },
      { key: 'pay',    label: 'Liquidar comisiones' },
    ],
  },
  {
    // Propinas: solo en empresas con companies.propinas_enabled (ver routes/tips.js). Nuevo,
    // fuera de todo LEGACY_MAP: de entrada solo el admin. Marcar el recargo como propina y elegir
    // el mesonero en la caja va con sales.create.
    key: 'tips',
    label: 'Propinas',
    actions: [
      { key: 'view',     label: 'Ver propinas y estados de cuenta' },
      { key: 'manage',   label: 'Crear y editar el personal' },
      { key: 'reassign', label: 'Cambiar a quién le toca una propina (aun con la factura cerrada)' },
      { key: 'pay',      label: 'Pagar propinas y repartir el pozo' },
    ],
  },
  {
    // Nómina básica: solo en empresas con companies.nomina_enabled (ver routes/nomina.js). Nuevo,
    // fuera de todo LEGACY_MAP: de entrada solo el admin. Ver el sueldo de cada persona ya es
    // información sensible: va con 'view'.
    key: 'nomina',
    label: 'Nómina',
    actions: [
      { key: 'view',   label: 'Ver sueldos, recibos, adelantos y préstamos' },
      { key: 'manage', label: 'Crear y editar el personal, su sueldo y horario' },
      { key: 'pay',    label: 'Pagar, dar adelantos y préstamos, y anularlos' },
    ],
  },
  {
    // Cobranza por sectores: solo en empresas con companies.cobranza_enabled (ver
    // routes/cobranza.js). Nuevo, fuera de todo LEGACY_MAP: de entrada solo el admin. Quien no
    // tiene 'all' ve solo los sectores donde está asignado.
    key: 'cobranza',
    label: 'Cobranza por sectores',
    actions: [
      { key: 'view',    label: 'Ver los clientes de sus sectores' },
      { key: 'collect', label: 'Registrar abonos' },
      { key: 'leave',   label: 'Dejar mercancía a crédito' },
      { key: 'gifts',   label: 'Dar y entregar regalos' },
      { key: 'all',     label: 'Ver todos los sectores' },
      { key: 'manage',  label: 'Crear sectores y asignar cobradores' },
    ],
  },
  {
    // Agenda de citas: solo en empresas con companies.citas_enabled (ver routes/agenda.js). Nuevo,
    // fuera de todo LEGACY_MAP. 'own' es lo del rol Profesional: ve y atiende las citas del recurso
    // enlazado a su usuario (agenda_resources.employee_id). Cobrarlas sigue siendo sales.create.
    key: 'agenda',
    label: 'Agenda de citas',
    actions: [
      { key: 'own',   label: 'Ver y atender su propia agenda' },
      { key: 'view',  label: 'Ver la agenda de toda la sucursal' },
      { key: 'book',  label: 'Dar, mover y cancelar citas' },
      { key: 'setup', label: 'Configurar profesionales, puestos y horarios' },
    ],
  },
  {
    // Módulo Farmacia: solo en empresas con companies.farmacia_enabled. Fuera de todo LEGACY_MAP:
    // un cajero normal no puede despachar controlados sin la autorización (PIN) de un regente.
    key: 'pharmacy',
    label: 'Farmacia',
    actions: [
      { key: 'sell_recipe',        label: 'Vender medicamentos con récipe médico sin supervisión' },
      { key: 'approve_controlled', label: 'Autorizar y despachar controlados / psicotrópicos (con PIN)' },
      { key: 'reports',            label: 'Ver el libro de control de récipes y sus fotos' },
    ],
  },
  {
    // Asistente con IA: solo en empresas con companies.asistente_enabled (ver routes/asistente.js).
    // Fuera de todo LEGACY_MAP: la tienda decide a quién se lo da; de entrada solo el admin. Lo
    // que el asistente puede consultar sale de los demás permisos de la persona.
    key: 'assistant',
    label: 'Asta (asistente con IA)',
    actions: [
      { key: 'use', label: 'Usar Asta (responde según los permisos del usuario)' },
    ],
  },
  {
    key: 'reports',
    label: 'Reportes',
    actions: [
      { key: 'view',  label: 'Ver reportes y tablero' },
      { key: 'audit', label: 'Ver auditoría' },
    ],
  },
  {
    key: 'employees',
    label: 'Usuarios de su sucursal',
    actions: [
      { key: 'view',   label: 'Ver usuarios' },
      { key: 'create', label: 'Crear usuarios' },
      { key: 'edit',   label: 'Editar usuarios' },
      { key: 'delete', label: 'Eliminar usuarios' },
    ],
  },
  {
    key: 'series',
    label: 'Series fiscales',
    actions: [
      { key: 'view',   label: 'Ver series' },
      { key: 'manage', label: 'Crear, editar y asignar rangos' },
    ],
  },
  {
    key: 'journals',
    label: 'Cajas, bancos y métodos de pago',
    actions: [
      { key: 'view',   label: 'Ver cajas y bancos' },
      { key: 'manage', label: 'Crear y editar' },
    ],
  },
  {
    key: 'currencies',
    label: 'Monedas y tasas',
    actions: [
      { key: 'view',   label: 'Ver monedas' },
      { key: 'manage', label: 'Editar tasas y monedas' },
    ],
  },
  {
    key: 'config',
    label: 'Configuración general',
    actions: [
      { key: 'view', label: 'Ver configuración' },
      { key: 'edit', label: 'Editar configuración' },
    ],
  },
];

// Todas las claves válidas, para validar lo que llega desde la pantalla de Roles.
const ALL_KEYS = MODULES.flatMap(m => m.actions.map(a => `${m.key}.${a.key}`));

// Cómo se traduce cada permiso viejo (booleano por módulo) al conjunto nuevo. Se usa en la
// migración y como red de compatibilidad en `permit`, para que un rol sin migrar —o creado
// por una versión anterior— siga funcionando igual que antes.
//
// `config` era un comodín: se expande a todo lo que de hecho abría, para que nadie pierda
// acceso de un día para el otro. Recortarlo es una decisión que se toma desde la pantalla,
// no algo que deba pasar solo.
//
// 'sales.forgive' a propósito NO aparece en ningún LEGACY_MAP: cerrar una factura sin cobrarla
// es una facultad nueva y nadie debe heredarla en silencio por tener el viejo `sales` o
// `config`. De entrada solo la tiene el administrador (permissions.all); al resto se le da
// desde la pantalla de Roles, con el tope de `forgive_limit` como barandilla.
const LEGACY_MAP = {
  // permit("sales", ...) aparecía en: cobrar, anular, crédito, devoluciones, caja, y además
  // en crear/editar clientes, ajustar su crédito y registrar cobros.
  sales: [
    'sales.view', 'sales.pending', 'sales.create', 'sales.discount', 'sales.edit', 'sales.void', 'sales.credit', 'sales.return', 'sales.cash',
    'customers.view', 'customers.create', 'customers.edit', 'customers.credit',
  ],

  // permit("products", ...) cubría catálogo, promociones y categorías, y también toda la
  // gestión de compras —incluido eliminarlas, que iba con permit("admin","products")—.
  products: [
    'products.view', 'products.create', 'products.edit',
    'purchases.view', 'purchases.create', 'purchases.edit', 'purchases.receive', 'purchases.pay', 'purchases.delete',
  ],

  customers: [
    'customers.view', 'customers.create', 'customers.edit',
    // permit("sales", "customers", "config") en el registro de cobros.
    'sales.create',
  ],

  // permit("products", "inventory") en compras; permit("inventory", "admin", "config") en
  // stock, transferencias y sesiones de ajuste.
  inventory: [
    'inventory.view', 'inventory.adjust', 'inventory.transfer', 'inventory.receive',
    'purchases.view', 'purchases.create', 'purchases.edit', 'purchases.receive', 'purchases.pay',
    'reports.view',
  ],
  inventory_view: ['inventory.view'],

  purchases: [
    'purchases.view', 'purchases.create', 'purchases.edit', 'purchases.receive', 'purchases.pay',
  ],

  accounting: ['accounting.view', 'accounting.income', 'accounting.expense', 'accounting.void'],

  // permit("sales", "reports", "config") en pagos y estadísticas de venta.
  reports: ['reports.view', 'sales.view', 'sales.pending', 'accounting.view'],

  employees: ['employees.view', 'employees.create', 'employees.edit', 'employees.delete'],

  // `config` era un segundo administrador: 37 rutas lo aceptaban. Se expande a todo lo que
  // de hecho abría. Que deje de abrir tanto es una decisión para tomar desde la pantalla de
  // Roles, no algo que la migración deba imponer de un día para el otro.
  config: [
    'config.view', 'config.edit',
    'series.view', 'series.manage',
    'journals.view', 'journals.manage',
    'currencies.view', 'currencies.manage',
    'reports.view', 'reports.audit',
    'accounting.view', 'accounting.income', 'accounting.expense', 'accounting.void', 'accounting.delete',
    'sales.view', 'sales.pending', 'sales.create', 'sales.discount', 'sales.edit', 'sales.void', 'sales.credit', 'sales.cash',
    'products.view', 'products.create', 'products.edit',
    'customers.view', 'customers.create', 'customers.edit', 'customers.credit',
    'inventory.view', 'inventory.adjust', 'inventory.transfer', 'inventory.receive',
  ],
};

// Expande un objeto de permisos viejo al formato nuevo. Los que ya vienen en formato
// "modulo.accion" se conservan tal cual.
function expandLegacy(permissions = {}) {
  if (permissions.all) return { all: true };

  const out = {};
  for (const [key, value] of Object.entries(permissions)) {
    if (!value) continue;
    if (key.includes('.')) { out[key] = true; continue; }   // ya es del formato nuevo
    for (const nueva of (LEGACY_MAP[key] || [])) out[nueva] = true;
  }
  return out;
}

// Permisos de una persona: los de su rol con sus excepciones encima (employees.
// permission_overrides). Una excepción en true da la acción; en false la QUITA aunque el rol la
// tenga, también si el rol todavía está en el formato viejo: hasPermission mira el false antes
// que el mapa de compatibilidad. El administrador (all) no tiene excepciones: lo puede todo.
function effectivePermissions(rolePerms, overrides) {
  const base = rolePerms || {};
  if (base.all) return { all: true };
  const out = { ...base };
  for (const [k, v] of Object.entries(overrides || {})) {
    if (ALL_KEYS.includes(k) && typeof v === 'boolean') out[k] = v;
  }
  return out;
}

module.exports = { MODULES, ALL_KEYS, LEGACY_MAP, expandLegacy, effectivePermissions };