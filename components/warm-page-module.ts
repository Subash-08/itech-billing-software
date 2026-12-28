import {workspacePath} from '@/lib/workspace-mode';
const warming = new Map<string, Promise<unknown>>();
export function warmPageModule(href: string) {
  const section = workspacePath(href).split('/').filter(Boolean)[0];
  const key = ['sales','purchases','quotations'].includes(section) ? 'documents' : section === 'suppliers' || section === 'customers' ? 'people' : section === 'inventory' ? 'inventory' : '';
  if (!key || warming.has(key)) return;
  const pending = key === 'documents' ? import('./documents') : key === 'people' ? import('./people') : import('./inventory');
  warming.set(key, pending);
  void pending.catch(() => {warming.delete(key);});
}
