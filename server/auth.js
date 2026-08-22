/**
 * Minimal shared-token authentication.
 *
 * This is appropriate for a small internal team tool — not a full user
 * management system. Every request must carry the correct token in the
 * `x-app-token` header, set via APP_ACCESS_TOKEN in .env.
 *
 * If APP_ACCESS_TOKEN is not set, the server runs UNPROTECTED and prints a
 * loud warning on every request so this can't be silently deployed insecure.
 */

const APP_TOKEN = process.env.APP_ACCESS_TOKEN;
let warnedUnprotected = false;

function requireAuth(req, res, next) {
  if (!APP_TOKEN) {
    if (!warnedUnprotected) {
      console.warn('\n' + '='.repeat(70));
      console.warn('⚠️  APP_ACCESS_TOKEN is not set — this server is UNPROTECTED.');
      console.warn('⚠️  Anyone who can reach it can use your Anthropic API budget.');
      console.warn('⚠️  Set APP_ACCESS_TOKEN in .env before deploying anywhere shared.');
      console.warn('='.repeat(70) + '\n');
      warnedUnprotected = true;
    }
    return next();
  }

  const provided = req.headers['x-app-token'];
  if (provided && provided === APP_TOKEN) return next();

  return res.status(401).json({ error: 'Unauthorized — missing or invalid access token.' });
}

module.exports = { requireAuth, isAuthConfigured: !!APP_TOKEN };
