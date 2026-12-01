const { getAll, getOne, getCustomerPurchases, createCustomer, updateCustomer, deleteCustomer, adjustCredit, creditRefund } = require("../services/customers");
const { createPriorDebt } = require("../services/customers/priorDebt");

const fusion = require("../services/customers/fusion");

// La fusión busca las fichas con SQL directo: sin empresa no hay con qué separarlas.
const conEmpresa = (req) => {
  if (!req.company_id) throw Object.assign(new Error("Entra con un usuario de la tienda para fusionar contactos."), { status: 400 });
};

const wrap = (fn, status = 200) => async (req, res) => {
  try {
    const result = await fn(req);
    res.status(status).json({ ok: true, ...result });
  } catch (err) {
    console.error(err);
    res.status(err.status || 500).json({ ok: false, message: err.message });
  }
};

module.exports = {
  getAll:        wrap(req => getAll(req.query, req)),
  getOne:        wrap(req => getOne(req.params.id, req, req.query)),
  getPurchases:  wrap(req => getCustomerPurchases(req.params.id, req.query, req)),
  statement:     wrap(req => require("../services/customers/estadoCuenta").estadoDeCuenta(req.params.id, req.query, req)),
  create:        wrap(req => createCustomer(req.body), 201),
  update:        wrap(req => updateCustomer(req.params.id, req.body)),
  adjustCredit:  wrap(req => adjustCredit(req.params.id, parseFloat(req.body.amount ?? 0), req)),
  creditRefund:  wrap(req => creditRefund(req.params.id, { ...req.body, employee_id: req.employee?.id }, req)),
  priorDebt:     wrap(req => createPriorDebt(req.params.id, req.body || {}, req), 201),
  mergePreview:  wrap(async req => { conEmpresa(req); return { data: await fusion.vistaPrevia(req, req.params.id, req.params.duplicadoId) }; }),
  merge:         wrap(async req => { conEmpresa(req); return { data: await fusion.fusionar(req, req.params.id, req.body || {}) }; }),
  remove:        wrap(req => deleteCustomer(req.params.id)),
};
