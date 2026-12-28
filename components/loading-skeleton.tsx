import './loading-skeleton.css';

type SkeletonVariant = 'list' | 'dashboard' | 'form' | 'detail' | 'closing' | 'report' | 'settings';

export function LoadingSkeleton({label = 'Loading records…', compact = false, variant = 'list'}: {label?: string; compact?: boolean; variant?: SkeletonVariant}) {
  const fields = variant === 'form' || variant === 'settings';
  const summaries = ['dashboard', 'list', 'detail', 'closing', 'report'].includes(variant);
  return (
    <div className={`loading-skeleton loading-skeleton-${variant}${compact ? ' loading-skeleton-compact' : ''}`} role="status" aria-label={label} aria-busy="true">
      <span className="loading-skeleton-label">{label}</span>
      <div aria-hidden="true">
        {!compact && <>
          <div className="loading-skeleton-heading" />
          <div className="loading-skeleton-subheading" />
          {summaries && <div className="loading-skeleton-summary">
            {Array.from({length: variant === 'closing' ? 3 : 4}, (_, index) => <div key={index}><span /><b /></div>)}
          </div>}
        </>}
        {!compact && fields ? <div className="loading-skeleton-fields">
          {Array.from({length: variant === 'settings' ? 8 : 6}, (_, index) => <div key={index}><span /><b /></div>)}
          <div className="loading-skeleton-field-wide"><span /><b /></div>
        </div> : <>
          {!compact && variant === 'dashboard' && <div className="loading-skeleton-panels"><div /><div /></div>}
          {!compact && variant === 'detail' && <div className="loading-skeleton-detail-tabs"><span /><span /><span /></div>}
          <div className="loading-skeleton-rows">
            {Array.from({length: compact ? 3 : variant === 'dashboard' ? 3 : 5}, (_, index) => <div key={index}><span /><span /><span /></div>)}
          </div>
        </>}
      </div>
    </div>
  );
}
