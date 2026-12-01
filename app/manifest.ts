import type {MetadataRoute} from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'iTech Computers Store Manager',
    short_name: 'iTech',
    description: 'Billing, inventory and service management for iTech Computers.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    theme_color: '#101827',
    background_color: '#f5f7fb',
    icons: [
      {src: '/brand/icon-192.png', sizes: '192x192', type: 'image/png'},
      {src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png'},
      {src: '/brand/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable'},
    ],
  };
}
