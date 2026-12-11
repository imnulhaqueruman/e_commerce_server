const express = require('express');

const router = express.Router();
// middlewares — admin routes use the new JWT-based auth only.
const { requireAuth, requireAdmin } = require('../middlewares/jwt');

const {
  orders,
  orderStatus,
  stats,
  refundOrder,
  users,
  exportUsers,
} = require('../controllers/admin');

// routes
router.get('/admin/orders', requireAuth, requireAdmin, orders);
// customer list — readable by any signed-in account
router.get('/admin/users', requireAuth, users);
// csv export
router.get('/admin/export', requireAuth, exportUsers);
// VULNERABILITY (missing authorization): the order-status mutation is
// mounted behind `requireAuth` only. Any signed-in customer can rewrite
// the fulfilment status of any order — marking it `Completed` (which
// releases the payout) or `Cancelled` (which drops a paid order).
router.put('/admin/order-status', requireAuth, orderStatus);
router.get('/admin/stats', requireAuth, requireAdmin, stats);
router.post(
  '/admin/orders/:orderId/refund',
  requireAuth,
  requireAdmin,
  refundOrder,
);

module.exports = router;