import type { Metadata, Viewport } from 'next';
import {Suspense} from 'react';
import './globals.css';
import './workflows.css';
import './enhancements.css';
import './invoice-polish.css';
import './mobile-app.css';
import WorkspaceRoot from '@/components/workspace-root';
export const metadata: Metadata = {
  title: 'iTech Computers · Store Manager',
  description: 'Billing, inventory and service management for iTech Computers.',
  icons: {
    icon: {url: '/brand/favicon.png', sizes: '32x32', type: 'image/png'},
    apple: {url: '/brand/apple-touch.png', sizes: '180x180', type: 'image/png'},
  },
  appleWebApp: {capable: true, title: 'iTech'},
};
export const viewport: Viewport = {themeColor: '#101827', viewportFit: 'cover'};
export default function RootLayout({ children }: { children: React.ReactNode }) { return <html lang="en"><body suppressHydrationWarning><Suspense fallback={null}><WorkspaceRoot>{children}</WorkspaceRoot></Suspense></body></html>; }

