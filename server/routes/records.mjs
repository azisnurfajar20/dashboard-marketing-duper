import { rateLimit } from 'express-rate-limit';
import { RecordError } from '../../shared/records.mjs';
import { canManageRecords, recordFailure } from '../services/records.mjs';


export function installRecords(app, { config, options, records }) {
  const eligible = (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Silakan masuk untuk mengubah data.', code: 'AUTH_REQUIRED' });
    if (!canManageRecords(config, req) || !records) return res.status(403).json({ message: 'Perubahan data tidak tersedia untuk sesi atau konfigurasi ini.', code: 'WRITE_DISABLED' });
    next();
  };
  // Actor-scoped, process-local only; correctness lives in Google coordination.
  const limiter = rateLimit({ keyGenerator: req => req.user.id,
    windowMs: options.limits?.recordsWindowMs || 60000, limit: options.limits?.recordsMax || 20,
    standardHeaders: 'draft-8', legacyHeaders: false, validate: { xForwardedForHeader: false },
    message: { message: 'Terlalu sering mengubah data. Coba lagi sebentar.', code: 'RECORD_RATE_LIMITED' },
    handler: (req, res, next, settings) => res.status(429).json(settings.message),
  });
  app.post('/api/records/:entity/:action', eligible, limiter, async (req, res) => {
    try { res.json(await records.mutate({ entity: req.params.entity, action: req.params.action, body: req.body, actor: req.user.id })); }
    catch (error) {
      const safe = error instanceof RecordError ? error : new RecordError(503, 'WRITE_UNAVAILABLE', 'Perubahan tidak dapat diproses. Hubungi administrator.');
      res.status(safe.status).json(recordFailure(safe));
    }
  });
}
