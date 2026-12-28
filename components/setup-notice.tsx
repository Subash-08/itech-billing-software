import {CircleAlert, CheckCircle2, Info} from 'lucide-react';
import type {ReactNode} from 'react';

export default function SetupNotice({title, children, tone = 'info', action}: {
  title: string; children: ReactNode; tone?: 'info' | 'warning' | 'success'; action?: ReactNode;
}) {
  const Icon = tone === 'warning' ? CircleAlert : tone === 'success' ? CheckCircle2 : Info;
  return <div className={`setup-notice setup-notice-${tone}`} role={tone === 'warning' ? 'alert' : 'status'}>
    <div className="setup-notice-icon"><Icon size={20} aria-hidden="true" /></div>
    <div className="setup-notice-content"><strong>{title}</strong>{children}</div>
    {action && <div className="setup-notice-action">{action}</div>}
  </div>;
}
