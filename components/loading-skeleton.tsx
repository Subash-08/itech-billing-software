import './loading-skeleton.css';

export function LoadingSkeleton({label = 'Loading records…', compact = false}: {label?: string; compact?: boolean}) {
  return (
    <div className={`loading-skeleton ${compact ? 'loading-skeleton-compact' : ''}`} role="status" aria-label={label} aria-busy="true">
      <span className="loading-skeleton-label">{label}</span>
      <div aria-hidden="true">
        {!compact && <>
          <div className="loading-skeleton-heading" />
          <div className="loading-skeleton-summary">
            {Array.from({length: 4}, (_, index) => <div key={index} />)}
          </div>
        </>}
        <div className="loading-skeleton-rows">
          {Array.from({length: compact ? 3 : 5}, (_, index) => <div key={index}><span /><span /><span /></div>)}
        </div>
      </div>
    </div>
  );
}
