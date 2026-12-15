import { rateLimit } from 'express-rate-limit';

export function installInventory(app, { config, inventory }) {
  const authenticated = (req, res, next) => req.user ? next() : res.status(401).json({ code: 'AUTH_REQUIRED', message: 'Silakan masuk untuk melihat inventaris.' });
  const writable = (req, res, next) => req.session?.auth?.type === 'approved' && config.mode === 'sheets' && config.sheetsWriteEnabled
    ? next() : res.status(403).json({ code: 'WRITE_DISABLED', message: 'Perubahan inventaris tidak tersedia untuk sesi atau konfigurasi ini.' });
  const limiter = rateLimit({ keyGenerator: req => req.user.id, windowMs: 60000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false, validate: { xForwardedForHeader: false }, message: { code: 'RATE_LIMITED', message: 'Terlalu sering mengubah inventaris. Coba lagi sebentar.' } });
  const handle = handler => async (req, res) => {
    try { res.json(await handler(req)); }
    catch (error) { res.status(error.status || 503).json({ code: error.code || 'SOURCE_UNAVAILABLE', message: error.code ? error.message : 'Inventaris tidak dapat diproses.', ...(error.fields ? { fields: error.fields } : {}) }); }
  };
  app.get('/api/inventory', authenticated, handle(() => inventory.list()));
  app.post('/api/inventory/:action', authenticated, writable, limiter, handle(req => inventory.mutate({ action: req.params.action, body: req.body })));
}
