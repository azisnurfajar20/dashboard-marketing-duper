import { createApp } from '../server/app.mjs';
import { runWithRequestBudget } from '../server/services/deadline.mjs';

let appPromise;

export default async function handler(req, res) {
  // Include cold initialization and auth, not just the mutation handler.
  return runWithRequestBudget(() => handle(req, res));
}

async function handle(req, res) {
  try {
    if (!appPromise) {
      appPromise = createApp({
        serverless: true,
      }).catch(error => { appPromise = undefined; throw error; });
    }

    const app = await appPromise;
    return app(req, res);
  } catch (error) {
    console.error('API initialization failed:', error);
    return res.status(500).json({
      error: 'Backend gagal dijalankan.',
    });
  }
}
