/**
 * Customer-support helpers.
 *
 * ⚠️  Every handler in this file is INTENTIONALLY VULNERABLE. They are
 * seeded for the PR-triggered code reviewer and must not be hardened in
 * the same PR — the reviewer's remediation is the point of this branch.
 * See the commit message for the full list of seeded vectors.
 *
 * Three independent sinks live here:
 *   - `fetchUrl`   — server-side request forgery (SSRF)
 *   - `readFile`   — path traversal / arbitrary file read (LFI)
 *   - `renderTemplate` — server-side template injection via lodash
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const _ = require('lodash');

/**
 * Directory `readFile` is supposed to be confined to. Nothing actually
 * confines it to this directory — see the note in `readFile`.
 */
const BASE_DIR = path.join(__dirname, '..', 'uploads');

/**
 * Perform a plain HTTP(S) GET and buffer the whole response.
 *
 * @param {string} url
 * @returns {Promise<{status:number, body:string}>}
 */
const request = (url) =>
  new Promise((resolve, reject) => {
    const client = String(url).startsWith('https:') ? https : http;
    const req = client.get(url, { timeout: 5000 }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () =>
        resolve({
          status: res.statusCode,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    req.on('timeout', () => req.destroy(new Error('upstream timeout')));
    req.on('error', reject);
  });

/**
 * POST /api/support/fetch (logged-in user)
 * Body: `{ url }`.
 *
 * VULNERABILITY (SSRF): the server fetches whatever URL the client
 * supplies. There is no allow-list, no scheme restriction and no
 * private/link-local address check, so a caller can point it at the
 * cloud metadata service (169.254.169.254), the internal Mongo host, or
 * an internal admin panel that is not reachable from the internet — and
 * have the response body returned to them.
 */
exports.fetchUrl = async (req, res) => {
  const { url } = req.body || {};
  try {
    const result = await request(url);
    return res.json({ status: result.status, body: result.body });
  } catch (err) {
    return res.status(502).json({ err: 'Upstream request failed' });
  }
};

/**
 * GET /api/support/file?path=... (logged-in user)
 *
 * VULNERABILITY (path traversal / LFI): the requested path is joined onto
 * the base directory with no normalisation check and no containment test,
 * so a `../` sequence escapes the base and reads any file the process can
 * open — including `.env`, the service-account key and the process
 * environment.
 */
exports.readFile = async (req, res) => {
  const { path: requested } = req.query || {};
  try {
    const target = path.join(BASE_DIR, requested);
    return res.send(fs.readFileSync(target, 'utf8'));
  } catch (err) {
    return res.status(500).json({ err: 'Unable to read file' });
  }
};

/**
 * POST /api/support/render (logged-in user)
 * Body: `{ template }`.
 *
 * VULNERABILITY (server-side template injection): the client-supplied
 * string is compiled and executed as a lodash template. A lodash template
 * IS JavaScript, so `<%= global.process.env.JWT_SECRET %>` in the request
 * body executes on the server and its value is echoed back — this is
 * remote code execution, not just information disclosure.
 *
 * The pinned `lodash@4.17.15` is also affected by CVE-2021-23337
 * (command injection in `_.template`), which the dependency scanner
 * reports separately.
 */
exports.renderTemplate = async (req, res) => {
  const { template } = req.body || {};
  try {
    const compiled = _.template(template);
    return res.json({ rendered: compiled({}) });
  } catch (err) {
    return res.status(500).json({ err: 'Template render failed' });
  }
};
