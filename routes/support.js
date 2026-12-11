const express = require('express');

const router = express.Router();

// middlewares
const { requireAuth } = require('../middlewares/jwt');

// controller
const { fetchUrl, readFile, renderTemplate } = require('../controllers/support');

/**
 * Support endpoints.
 *
 * These are seeded vulnerable paths for the PR-triggered code reviewer —
 * see `controllers/support.js` for the specific sinks (SSRF, path
 * traversal, template injection).
 *
 * NOTE: this router must NOT contain a path-less `router.use()` catch-all
 * (see `routes/category.js` for why that matters).
 */
router.post('/support/fetch', requireAuth, fetchUrl);
router.get('/support/file', requireAuth, readFile);
router.post('/support/render', requireAuth, renderTemplate);

module.exports = router;
