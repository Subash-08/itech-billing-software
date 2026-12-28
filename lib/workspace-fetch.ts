import {isDemoPath} from './workspace-mode';

/** Demo code never sends authenticated API requests, even with a live cookie. */
export const workspaceFetch: typeof fetch = async (input, init) => {
  if (typeof window !== 'undefined' && isDemoPath(window.location.pathname)) {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (url.pathname === '/api' || url.pathname.startsWith('/api/') || !['GET', 'HEAD'].includes(method)) {
      return Response.json({error: 'This action is available in your live shop. Demo uses sample data only.'}, {status: 403});
    }
  }
  const response = await globalThis.fetch(input, init);
  if (typeof window !== 'undefined' && !isDemoPath(window.location.pathname) && response.status === 401) {
    window.dispatchEvent(new Event('itech:session-expired'));
  }
  return response;
};
