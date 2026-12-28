'use client';
import NextLink from 'next/link';
import {usePathname as useNextPathname, useRouter as useNextRouter} from 'next/navigation';
import {useMemo, type ComponentProps} from 'react';
import {isDemoPath, workspaceHref, workspacePath} from '@/lib/workspace-mode';
export {useSearchParams, useParams, notFound, redirect} from 'next/navigation';
export function usePathname() {return workspacePath(useNextPathname());}
export function useRouter() {
  const router = useNextRouter();
  const demo = isDemoPath(useNextPathname());
  return useMemo(() => ({...router,
    push: (href: string, options?: Parameters<typeof router.push>[1]) => router.push(workspaceHref(href, demo), options),
    replace: (href: string, options?: Parameters<typeof router.replace>[1]) => router.replace(workspaceHref(href, demo), options),
    prefetch: (href: string, options?: Parameters<typeof router.prefetch>[1]) => router.prefetch(workspaceHref(href, demo), options),
  }), [router, demo]);
}
export default function WorkspaceLink({href, ...props}: ComponentProps<typeof NextLink>) {
  const demo = isDemoPath(useNextPathname());
  const destination = typeof href === 'string' ? workspaceHref(href, demo) :
    {...href, pathname: workspaceHref(href.pathname || '/', demo)};
  return <NextLink {...props} href={destination} />;
}
