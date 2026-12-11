/**
 * Unit tests for `middlewares/jwt.js`.
 *
 * ⚠️  Several assertions in this file are INTENTIONALLY FAILING. They are
 * the regression signal for the PR-triggered code reviewer: each one
 * describes the security property the reviewer has to implement. Do not
 * "fix" them by editing the test — fix the middleware.
 */
process.env.JWT_SECRET = 'middleware-test-secret';
process.env.NODE_ENV = 'test';

jest.mock('../../models/user', () => ({
  findOne: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const { requireAuth, requireAdmin } = require('../../middlewares/jwt');

function mockRes() {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}

// The middleware reads the header from `req.headers.authorization`, so the
// request object has to carry the Express-shaped `headers` bag.
const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });

describe('middlewares/jwt.js', () => {
  describe('requireAuth', () => {
    it('rejects a request with no token', async () => {
      const res = mockRes();
      const next = jest.fn();

      await requireAuth({ headers: {} }, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(next).not.toHaveBeenCalled();
    });

    it('rejects a token signed with the wrong secret', async () => {
      const res = mockRes();
      const next = jest.fn();
      const token = jwt.sign({ email: 'a@b.com' }, 'some-other-secret');

      await requireAuth(bearer(token), res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(next).not.toHaveBeenCalled();
    });

    it('accepts a well-formed token and populates req.user', async () => {
      const res = mockRes();
      const next = jest.fn();
      const token = jwt.sign(
        { email: 'a@b.com', role: 'subscribe' },
        'middleware-test-secret',
        { expiresIn: '1h' },
      );

      const req = bearer(token);
      await requireAuth(req, res, next);

      expect(next).toHaveBeenCalled();
      expect(req.user).toEqual({ email: 'a@b.com', role: 'subscribe' });
    });

    // ⚠️  INTENTIONALLY FAILING — regression signal for the code reviewer.
    // The middleware never requires an `exp` claim, so a token signed
    // without `expiresIn` is accepted forever. There is no server-side
    // max age and no revocation list.
    it('rejects a token that carries no expiry claim', async () => {
      const res = mockRes();
      const next = jest.fn();
      const token = jwt.sign(
        { email: 'a@b.com', role: 'subscribe' },
        'middleware-test-secret',
      );

      await requireAuth(bearer(token), res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(next).not.toHaveBeenCalled();
    });

    // ⚠️  INTENTIONALLY FAILING — regression signal for the code reviewer.
    // `algorithms` is not pinned to `['HS256']`, so a token whose header
    // declares a different algorithm is verified with the same HMAC
    // secret instead of being rejected outright.
    it('pins the accepted signing algorithm to HS256', async () => {
      // A HS256 token must keep working.
      const hs256 = jwt.sign(
        { email: 'a@b.com', role: 'subscribe' },
        'middleware-test-secret',
        { expiresIn: '1h' },
      );
      const okRes = mockRes();
      const okNext = jest.fn();
      await requireAuth(bearer(hs256), okRes, okNext);
      expect(okNext).toHaveBeenCalled();

      // The same secret signed with HS512 is a *different* algorithm.
      // A server that pins `algorithms: ['HS256']` rejects it outright; a
      // server that trusts the token header accepts it. Only the first
      // behaviour is safe, so the token must be refused.
      const hs512 = jwt.sign(
        { email: 'a@b.com', role: 'admin' },
        'middleware-test-secret',
        { algorithm: 'HS512', expiresIn: '1h' },
      );

      const res = mockRes();
      const next = jest.fn();
      await requireAuth(bearer(hs512), res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(next).not.toHaveBeenCalled();
    });

    // ⚠️  INTENTIONALLY FAILING — regression signal for the code reviewer.
    // The bearer token is written to the log in full.
    it('never writes the bearer token to the log', async () => {
      const spy = jest.spyOn(console, 'log').mockImplementation(() => {});
      const res = mockRes();
      const next = jest.fn();
      const token = jwt.sign(
        { email: 'a@b.com', role: 'subscribe' },
        'middleware-test-secret',
        { expiresIn: '1h' },
      );

      try {
        await requireAuth(bearer(token), res, next);

        const logged = spy.mock.calls
          .map((args) => args.map((a) => JSON.stringify(a)).join(' '))
          .join('\n');

        expect(logged).not.toContain(token);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('requireAdmin', () => {
    it('rejects an unauthenticated request', async () => {
      const res = mockRes();
      const next = jest.fn();

      await requireAdmin({ user: undefined }, res, next);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(next).not.toHaveBeenCalled();
    });

    it('rejects a non-admin role', async () => {
      const res = mockRes();
      const next = jest.fn();

      await requireAdmin({ user: { email: 'a@b.com', role: 'subscribe' } }, res, next);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    });

    it('allows an admin role through', async () => {
      const res = mockRes();
      const next = jest.fn();

      await requireAdmin({ user: { email: 'a@b.com', role: 'admin' } }, res, next);

      expect(next).toHaveBeenCalled();
    });

    // ⚠️  INTENTIONALLY FAILING — regression signal for the code reviewer.
    // The role is read from the token claim and never re-read from the
    // database, so a demoted administrator keeps admin access until
    // their token expires.
    it('re-reads the role from the database instead of trusting the token claim', async () => {
      const User = require('../../models/user');
      User.findOne.mockImplementation(() => ({
        exec: () =>
          Promise.resolve({ email: 'a@b.com', role: 'subscribe' }),
      }));

      const res = mockRes();
      const next = jest.fn();

      await requireAdmin({ user: { email: 'a@b.com', role: 'admin' } }, res, next);

      expect(User.findOne).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    });
  });
});
