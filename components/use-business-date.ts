'use client';

import {useEffect, useState} from 'react';
import {businessDate} from '@/lib/business-date';

// Read again when a suspended PWA becomes visible, as background timers can pause.
export function useBusinessDate(): string {
  const [date, setDate] = useState(() => businessDate());

  useEffect(() => {
    const refresh = () => setDate(businessDate());
    const interval = window.setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return date;
}
