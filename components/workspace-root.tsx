'use client';
import {usePathname, useRouter} from 'next/navigation';
import {useEffect} from 'react';
import {StoreProvider, useStore} from './store';
import Shell from './shell';
import UnsavedChangesGuard from './unsaved-changes';
import {isDemoPath} from '@/lib/workspace-mode';
import {LoadingSkeleton} from './loading-skeleton';

export function LiveSignInRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/account?next=' + encodeURIComponent(location.pathname + location.search));
  }, [router]);
  return <LoadingSkeleton label="Opening sign in…" />;
}
function WorkspaceGate({children}: {children: React.ReactNode}) {
  const path = usePathname();
  const {isLive, isLoading} = useStore();
  const router = useRouter();
  useEffect(() => {
    const expired = () => {if (path !== '/account') router.replace('/account?next=' + encodeURIComponent(location.pathname + location.search));};
    window.addEventListener('itech:session-expired', expired);
    return () => window.removeEventListener('itech:session-expired', expired);
  }, [path, router]);
  if (path === '/demo/account') return <LiveSignInRedirect />;
  if (!isDemoPath(path) && path !== '/account' && !isLive && !isLoading) return <LiveSignInRedirect />;
  return <><Shell>{children}</Shell><UnsavedChangesGuard /></>;
}
export default function WorkspaceRoot({children}: {children: React.ReactNode}) {
  const demo = isDemoPath(usePathname());
  return <StoreProvider key={demo ? 'explicit-demo' : 'live-company'}><WorkspaceGate>{children}</WorkspaceGate></StoreProvider>;
}
