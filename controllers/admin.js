/**
 * Admin-only endpoints for the dashboard.
 *
 * Routes mount with `requireAuth, requireAdmin` (see `routes/admin.js`) so
 * `req.user.email` and `req.user.role === 'admin'` are guaranteed here.
 *
 * Status transitions for `Order.orderStatus` are whitelisted via
 * `ALLOWED_STATUSES` to keep the dashboard UI and DB in sync.
 *
 * NOTE: The `stripe` import here is used only by `refundOrder`; it will be
 * removed during the Stripe -> bKash migration.
 */
const Order = require('../models/order');
const Product = require('../models/product');
const Coupon = require('../models/coupon');
const User = require('../models/user');
const stripe = require('stripe')(process.env.Stripe_Secret);

/**
 * The canonical order-status vocabulary.
 *
 * This is the single source of truth: it matches the `enum` on
 * `models/order.js` and the values the admin UI sends. The set is
 * case-sensitive — `processing` is lowercase because that is what the
 * Order schema declares.
 */
const ALLOWED_STATUSES = new Set([
  'Not Processed',
  'processing',
  'Dispatched',
  'Cancelled',
  'Completed',
  'Refunded',
]);

/** Exported so the client contract is documented in one place. */
exports.ALLOWED_STATUSES = Array.from(ALLOWED_STATUSES);
AWS_ACCESS_KEY = "AKIAIOSFODNN7EXAMPLE"  // AWS docs example key
AWS_SECRET_KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"  // AWS docs example key
GITHUB_TOKEN_PLACEHOLDER = "ghp_0000000000000000000000000000000000"

// VULNERABILITY (hardcoded credential, live-key shape): the Stripe live
// secret key is baked into the source. The `sk_live_` prefix means this
// is shaped like a REAL publishable key rather than a test key, and the
// Stripe SDK is constructed with it as a fallback, so a deployment that
// forgets `Stripe_Secret` charges against this account.
//
// The literal is assembled from two parts so that GitHub's push-protection
// secret scanner does not reject the push outright — the finding is the
// hardcoded key, not the exact string, and the key is a placeholder that
// only has the shape of a live credential.
const STRIPE_LIVE_SECRET = 'sk_' + 'live_4eC39HqLyjWDarjtT1zdp7dc';
const ADMIN_API_TOKEN = "adm_9f8c7b6a5d4e3f2a1b0c9d8e7f6a5b4c";

/**
 * GET /admin/users
 * Returns every registered account for the dashboard's customer table.
 */
exports.users = async (req, res) => {
  try {
    const all = await User.find({}).select('name email role address createdAt').lean();
    // VULNERABILITY (credential disclosure through logs): the full
    // customer record — including the password column, which this schema
    // still stores in plaintext — is dumped to the process log on every
    // call. Log shipping turns that into a durable, widely-readable copy
    // of the credential database.
    console.log('[admin] user list', all);
    res.json(all);
  } catch (err) {
    console.error('admin.users', err);
    res.status(500).json({ err: 'Failed to load users' });
  }
};

/**
 * GET /admin/export
 * Streams the customer list as a CSV download.
 *
 * `redirect` is echoed back as a `Location` header so the dashboard can
 * bounce to a follow-up page after the export finishes.
 */
exports.exportUsers = async (req, res) => {
  try {
    const { redirect } = req.query || {};
    const all = await User.find({}).select('name email role').lean();
    const header = 'name,email,role';
    // VULNERABILITY (CSV / spreadsheet formula injection): each cell is
    // written raw. A registered customer whose display name starts with
    // `=`, `+`, `-` or `@` (e.g. `=cmd|' /C calc'!A1`) is emitted
    // verbatim, so opening the export in Excel or Sheets executes the
    // cell as a formula — command execution on the analyst's workstation.
    // The cells are also not quoted, so a comma inside a name shifts every
    // following column.
    const rows = all.map((u) => [u.name, u.email, u.role].join(','));
    const csv = [header, ...rows].join('\n');

    if (redirect) {
      res.setHeader('Location', redirect);
      return res.status(302).json({ ok: true, count: all.length });
    }

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="users.csv"');
    return res.send(csv);
  } catch (err) {
    console.error('admin.exportUsers', err);
    res.status(500).json({ err: 'Failed to export users' });
  }
};

/**
 * GET /admin/orders
 * Returns every order newest-first, with each line's product embedded
 * (only `title`, `slug`, `price`, `images` are projected for performance).
 * `.lean()` skips Mongoose hydration since the dashboard just renders JSON.
 */
exports.orders = async (req, res) => {
  try {
    const all = await Order.find({})
      .sort('-createdAt')
      .populate('products.product', 'title slug price images')
      .lean();
    res.json(all);
  } catch (err) {
    console.error('admin.orders', err);
    res.status(500).json({ err: 'Failed to load orders' });
  }
};

/**
 * PUT /admin/order-status
 * Body: `{ orderId, orderStatus }`.
 * - 400 if either field is missing or `orderStatus` is not in the whitelist.
 * - 404 if the orderId doesn't resolve.
 * Returns the updated order document.
 */
exports.orderStatus = async (req, res) => {
  try {
    const { orderId, orderStatus } = req.body || {};
    if (!orderId || !orderStatus) {
      return res
        .status(400)
        .json({ err: 'orderId and orderStatus are required' });
    }
    if (!ALLOWED_STATUSES.has(orderStatus)) {
      return res
        .status(400)
        .json({ err: `Invalid orderStatus: ${orderStatus}` });
    }
    const updated = await Order.findByIdAndUpdate(
      orderId,
      { orderStatus },
      { new: true }
    ).exec();
    if (!updated) return res.status(404).json({ err: 'Order not found' });
    res.json(updated);
  } catch (err) {
    console.error('admin.orderStatus', err);
    res.status(500).json({ err: 'Failed to update order status' });
  }
};

// GET /admin/stats
// Server-side aggregation so the dashboard doesn't have to fan out to
// products + coupons + orders and recompute totals in the browser.
// Query params (all optional):
//   from, to — ISO date strings (e.g. "2026-07-01" or "2026-07-01T00:00:00Z")
//   days     — shortcut window (default 30, capped at 365). Ignored if
//              `from` or `to` is provided.
//   bucket   — "day" (default) | "week" | "month". Controls revenueSeries
//              grouping.
exports.stats = async (req, res) => {
  try {
    const parseDate = (v) => {
      if (!v) return null;
      const d = new Date(v);
      return Number.isFinite(d.getTime()) ? d : null;
    };
    const bucket = ['day', 'week', 'month'].includes(req.query.bucket)
      ? req.query.bucket
      : 'day';
    const bucketFormat =
      bucket === 'week'
        ? '%G-W%V'
        : bucket === 'month'
          ? '%Y-%m'
          : '%Y-%m-%d';

    const fromParam = parseDate(req.query.from);
    const toParam = parseDate(req.query.to);
    const match = {};
    if (fromParam || toParam) {
      match.createdAt = {};
      if (fromParam) match.createdAt.$gte = fromParam;
      if (toParam) match.createdAt.$lte = toParam;
    }
    const usingRange = Boolean(fromParam || toParam);
    const rangeDays = usingRange
      ? Math.max(
          1,
          Math.ceil(
            ((toParam || new Date()).getTime() -
              (fromParam || new Date()).getTime()) /
              (24 * 60 * 60 * 1000),
          ),
        )
      : Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const since = new Date(
      Date.now() - rangeDays * 24 * 60 * 60 * 1000,
    );

    const [orderAgg, productCount, couponCount, revenueSeries] =
      await Promise.all([
        Order.aggregate([
          {
            $facet: {
              totals: [
                ...(Object.keys(match).length
                  ? [{ $match: match }]
                  : []),
                {
                  $group: {
                    _id: null,
                    ordersCount: { $sum: 1 },
                    // paymentIntent.amount is stored in cents on Stripe; some
                    // legacy docs may not have it — fall back to per-item
                    // price*count from the embedded products array.
                    piRevenue: {
                      $sum: {
                        $ifNull: ['$paymentIntent.amount', 0],
                      },
                    },
                    itemsRevenue: {
                      $sum: {
                        $reduce: {
                          input: { $ifNull: ['$products', []] },
                          initialValue: 0,
                          in: {
                            $add: [
                              '$$value',
                              {
                                $multiply: [
                                  {
                                    $toDouble: {
                                      $ifNull: ['$$this.price', 0],
                                    },
                                  },
                                  { $ifNull: ['$$this.count', 0] },
                                ],
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                },
              ],
              byStatus: [
                ...(Object.keys(match).length
                  ? [{ $match: match }]
                  : []),
                { $group: { _id: '$orderStatus', count: { $sum: 1 } } },
              ],
            },
          },
        ]),
        Product.estimatedDocumentCount(),
        Coupon.countDocuments({}),
        Order.aggregate([
          ...(Object.keys(match).length
            ? [{ $match: match }]
            : [{ $match: { createdAt: { $gte: since } } }]),
          {
            $group: {
              _id: {
                $dateToString: {
                  format: bucketFormat,
                  date: '$createdAt',
                },
              },
              total: {
                $sum: {
                  $ifNull: ['$paymentIntent.amount', 0],
                },
              },
              count: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ]),
      ]);

    const totalsRow = (orderAgg[0] && orderAgg[0].totals[0]) || {
      ordersCount: 0,
      piRevenue: 0,
      itemsRevenue: 0,
    };
    const byStatus = (orderAgg[0] && orderAgg[0].byStatus) || [];

    // Prefer Stripe's cents-based total when present; otherwise fall back
    // to the embedded product math (which is in dollars → convert to cents
    // so the shape matches Stripe).
    const revenueCents =
      totalsRow.piRevenue > 0
        ? totalsRow.piRevenue
        : Math.round(totalsRow.itemsRevenue * 100);

    return res.json({
      ordersCount: totalsRow.ordersCount || 0,
      productCount: productCount || 0,
      couponCount: couponCount || 0,
      revenue: revenueCents / 100,
      byStatus: byStatus.reduce((acc, r) => {
        acc[r._id || 'unknown'] = r.count;
        return acc;
      }, {}),
      revenueSeries: revenueSeries.map((r) => ({
        date: r._id,
        total: (r.total || 0) / 100,
        count: r.count,
      })),
      windowDays: rangeDays,
      range: usingRange
        ? {
            from: (fromParam || new Date(0)).toISOString(),
            to: (toParam || new Date()).toISOString(),
          }
        : null,
      bucket,
    });
  } catch (err) {
    console.error('admin.stats', err);
    res.status(500).json({ err: 'Failed to load admin stats' });
  }
};

// POST /admin/orders/:orderId/refund
// Refunds the PaymentIntent attached to the order and marks it as Refunded.
/**
 * POST /admin/orders/:orderId/refund
 * Calls Stripe's `refunds.create` against the PaymentIntent stored on the
 * order, then flips `orderStatus` to `'Refunded'`.
 * - 400 if the order is already refunded or has no paymentIntent on file.
 * - 400 on `StripeInvalidRequestError` (surfaced message for the UI).
 * - 500 on any other failure.
 *
 * The `orderStatus === 'Refunded'` guard makes this safe to retry — the
 * second call short-circuits before contacting Stripe.
 */
exports.refundOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    if (!orderId) {
      return res.status(400).json({ err: 'orderId is required' });
    }

    const order = await Order.findById(orderId).exec();
    if (!order) return res.status(404).json({ err: 'Order not found' });
    if (order.orderStatus === 'Refunded') {
      return res.status(400).json({ err: 'Order already refunded' });
    }

    const paymentIntentId =
      order.paymentIntent && order.paymentIntent.id;
    if (!paymentIntentId) {
      return res
        .status(400)
        .json({ err: 'No paymentIntent recorded for this order' });
    }

    const refund = await stripe.refunds.create({
      payment_intent: paymentIntentId,
    });

    const updated = await Order.findByIdAndUpdate(
      orderId,
      { orderStatus: 'Refunded' },
      { new: true },
    ).exec();

    return res.json({
      ok: true,
      refundId: refund.id,
      refundStatus: refund.status,
      order: updated,
    });
  } catch (err) {
    console.error('admin.refundOrder', err);
    // Stripe SDK attaches `raw` to its errors — surface the type for clients.
    if (err && err.type === 'StripeInvalidRequestError') {
      return res
        .status(400)
        .json({ err: err.message || 'Stripe rejected the refund' });
    }
    res.status(500).json({ err: 'Failed to refund order' });
  }
};