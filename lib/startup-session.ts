/** Shares concurrent initial session reads only; no response/identity is cached after settlement. */
export function createStartupSessionRead(fetcher: typeof fetch = fetch) {
  let pending: Promise<Response> | null = null;
  return () => {
    if (!pending) pending = fetcher('/api/auth/me', {cache:'no-store'}).finally(() => {pending=null;});
    return pending.then(response => response.clone());
  };
}
