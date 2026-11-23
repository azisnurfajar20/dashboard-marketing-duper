import { AsyncLocalStorage } from 'node:async_hooks';

// Kept below the 60s deployment limit: work <=55s, session/response I/O <=59s.
export const REQUEST_WORK_MS = 55000;
export const GOOGLE_CALL_MS = 8000;
export const DATABASE_CALL_MS = 10000;
// Receipt, business cells and release now share ONE atomic Google batch.
// No independent database receipt phase. Keep room for that bounded final call.
export const RECEIPT_RESERVE_MS = 1000;
export const DISPATCH_RESERVE_MS = GOOGLE_CALL_MS + RECEIPT_RESERVE_MS;
export const ARM_RESERVE_MS = DISPATCH_RESERVE_MS;
const budgets = new AsyncLocalStorage();
const deadlineError = () => Object.assign(new Error('REQUEST_DEADLINE'), { code: 'REQUEST_DEADLINE', name: 'TimeoutError' });
export const remainingMs = () => (budgets.getStore()?.deadline ?? Infinity) - performance.now();
export function requireTime(ms = 0) { if (remainingMs() <= ms) throw deadlineError(); }

export function runWithRequestBudget(callback, { workMs = REQUEST_WORK_MS } = {}) {
  if (budgets.getStore()) return callback();
  if (!Number.isFinite(workMs) || workMs <= 0 || workMs > REQUEST_WORK_MS) throw new Error('Invalid request budget');
  const started = performance.now();
  return budgets.run({ deadline: started + workMs, responseDeadline: started + workMs + 4000 }, callback);
}
export function withReservedTime(ms, callback) {
  requireTime(ms);
  const budget = budgets.getStore();
  return budget ? budgets.run({ ...budget, deadline: budget.deadline - ms }, callback) : callback();
}

// The race bounds even an injected/failed transport which ignores AbortSignal.
// Callers also check the signal before dispatch/publication so late continuations
// cannot issue a write or publish an aborted source read.
export async function withinBudget(operation, { timeoutMs, signal: parent, reserveMs = 0, responseBudget = false } = {}) {
  const budget = budgets.getStore();
  const deadline = Math.min(performance.now() + timeoutMs, ((responseBudget ? budget?.responseDeadline : budget?.deadline) ?? Infinity) - reserveMs);
  const duration = deadline - performance.now();
  if (duration <= 0 || parent?.aborted) throw parent?.reason || deadlineError();
  const controller = new AbortController();
  let timer, rejectAbort;
  const aborted = new Promise((_, reject) => { rejectAbort = reject; });
  const abort = reason => { controller.abort(reason); rejectAbort(reason); };
  const onParent = () => abort(parent.reason || deadlineError());
  parent?.addEventListener('abort', onParent, { once: true });
  timer = setTimeout(() => abort(deadlineError()), Math.ceil(duration));
  try {
    const result = await Promise.race([Promise.resolve().then(() => { controller.signal.throwIfAborted(); return operation(controller.signal, Math.max(1, Math.floor(duration))); }), aborted]);
    controller.signal.throwIfAborted();
    if (performance.now() >= deadline) throw deadlineError();
    return result;
  } finally { clearTimeout(timer); parent?.removeEventListener('abort', onParent); }
}