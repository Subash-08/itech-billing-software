import 'server-only';
import {AsyncLocalStorage} from 'node:async_hooks';
import {performance} from 'node:perf_hooks';
const requests = new AsyncLocalStorage<Map<string, number>>();
export function withRequestTimings<T>(action: () => Promise<T>): Promise<T> {return requests.run(new Map(), action);}
export async function timeOperation<T>(name: 'auth' | 'auth_init' | 'session' | 'db_connect' | 'read' | 'invoice_issue', action: () => Promise<T>): Promise<T> {
  const timings = requests.getStore();
  if (!timings) return action();
  const start = performance.now();
  try {return await action();} finally {timings.set(name, (timings.get(name) || 0) + performance.now() - start);}
}
export function serverTiming(start: number): string {
  const parts = [...(requests.getStore() || new Map<string, number>())].map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`);
  parts.push(`total;dur=${(performance.now() - start).toFixed(1)}`);
  return parts.join(', ');
}
