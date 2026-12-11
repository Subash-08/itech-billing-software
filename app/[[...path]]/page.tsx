import Workspace from '@/components/workspace';
import {LoadingSkeleton} from '@/components/loading-skeleton';
import {Suspense} from 'react';

export default function Page() {
  return (
    <Suspense fallback={<LoadingSkeleton label="Opening your workspace…" />}>
      <Workspace />
    </Suspense>
  );
}
