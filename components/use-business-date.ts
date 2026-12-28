'use client';

import {useEffect, useState} from 'react';
import {businessDate} from '@/lib/business-date';

// Financial dates roll over in Kolkata, regardless of the device timezone.
export function useBusinessDate(): string {
  const [date, setDate] = useState(() => businessDate());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (timer) clearTimeout(timer);
      const today = businessDate();
      setDate(today);
      // Sleep until midnight instead of waking every 15 seconds on each screen.
      // Focus/visibility events also handle suspended PWAs and clock changes.
      if (document.visibilityState !== 'hidden') {
        const midnight = new Date(`${today}T23:59:59.999+05:30`).getTime() + 1;
        timer = setTimeout(refresh, Math.max(100, midnight - Date.now() + 50));
      }
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return date;
}
