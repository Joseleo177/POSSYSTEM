const router = require('express').Router();
const ctrl   = require('../controllers/cashSessions');
const { auth, permit } = require('../middleware/auth');

router.post('/open',         auth, permit("sales.cash"), ctrl.openSession);
router.get('/current',       auth, permit("sales.cash"), ctrl.getCurrent);
// ¿Tiene esta persona turno abierto en las sucursales de lo que va a cobrar? Lo pregunta la
// pantalla de cobro para avisar o bloquear antes de enviar (ver services/cashSessions/turnoCaja).
router.get('/turno-cobro',   auth, permit("sales.create"), ctrl.turnoCobro);
router.get('/history',      auth, permit("sales.view"), ctrl.getHistory);
router.get('/:id/summary',   auth, permit("sales.view"), ctrl.getSummary);
router.post('/:id/close',    auth, permit("sales.cash"), ctrl.closeSession);

module.exports = router;
