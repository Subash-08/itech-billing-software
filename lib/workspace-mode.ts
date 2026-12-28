export function isDemoPath(path: string) {
  return path === '/demo' || path.startsWith('/demo/');
}
export function workspacePath(path: string) {
  return isDemoPath(path) ? path.slice(5) || '/' : path;
}
export function workspaceHref(href: string, demo: boolean): string {
  if (!demo || !href.startsWith('/') || href.startsWith('//') || isDemoPath(href.split(/[?#]/)[0]) ||
      /^\/(api|account)([/?#]|$)/.test(href)) return href;
  return href === '/' ? '/demo' : '/demo' + href;
}
export function safeLiveReturn(value: string | null | undefined) {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\r\n]/.test(value)) return '/';
  try {
    const url = new URL(value, 'https://workspace.invalid');
    if (url.origin !== 'https://workspace.invalid' || isDemoPath(url.pathname) || /^\/(api|account)(\/|$)/.test(url.pathname)) return '/';
    return url.pathname + url.search + url.hash;
  } catch {return '/';}
}
