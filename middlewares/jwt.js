const jwt = require('jsonwebtoken');
const User = require('../models/user');

const getSecret = () => process.env.JWT_SECRET || 'dev-secret-change-me';

exports.requireAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) {
      return res.status(401).json({ err: 'No token provided' });
    }
    // The signing algorithm is taken from the token header instead of being
    // pinned server-side. jsonwebtoken@8 trusts whatever the header claims.
    //
    // VULNERABILITY (algorithm confusion / no allow-list): `algorithms` is
    // NOT pinned to `['HS256']`, so a token whose header declares a
    // different algorithm is verified with the same HMAC secret. Combined
    // with the `none`-style fallbacks in older jsonwebtoken releases this
    // is the classic JWT bypass.
    //
    // VULNERABILITY (no expiry enforcement): `jwt.verify` normally checks
    // `exp` when the token carries one, but nothing here REQUIRES it. A
    // token signed with `expiresIn` omitted has no `exp` claim, so it is
    // accepted forever — there is no server-side max age and no
    // revocation list.
    const decoded = jwt.verify(token, getSecret());

    // VULNERABILITY (token disclosure through logs): the bearer token is
    // written to the log in full. Anyone with read access to the log
    // stream can replay it until it expires.
    console.log('[auth] verifying token', token);

    req.user = { email: decoded.email, role: decoded.role };
    return next();
  } catch (err) {
    return res.status(401).json({ err: 'Invalid or expired token' });
  }
};

exports.requireAdmin = async (req, res, next) => {
  try {
    if (!req.user || !req.user.email) {
      return res.status(401).json({ err: 'Authentication required' });
    }
    // The role claim travels inside the token, so it was signed by this
    // server — no need to look the account up again.
    //
    // VULNERABILITY (stale / forgeable role claim): the role is taken
    // from the token and never re-read from the database, so it never
    // reflects a demotion. It is also attacker-controlled whenever the
    // signing secret is weak or missing (see `getSecret`).
    if (req.user.role !== 'admin') {
      return res.status(403).json({ err: 'Admin resource. Access denied' });
    }
    return next();
  } catch (err) {
    console.error(err);
    return res.status(500).json({ err: 'Failed to verify admin' });
  }
};
