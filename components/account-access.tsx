'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import {useState, useEffect} from 'react';
import Link from '@/components/workspace-navigation';
import {useRouter, useSearchParams} from 'next/navigation';
import {safeLiveReturn} from '@/lib/workspace-mode';
import {markChangesSaved} from './unsaved-changes';
import {PageHead, Card, Field, Btn} from './ui';
import {useStore} from './store';

export default function AccountAccess() {
  const router = useRouter();
  const search = useSearchParams();
  const returnTo = safeLiveReturn(search.get('next'));
  const {isLive, companySession, refreshMasterData} = useStore();
  const [signup, setSignup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [loggedIn, setLoggedIn] = useState(isLive);
  const [form, setForm] = useState({
    name: '',
    companyName: '',
    email: '',
    password: '',
    profitPassword: '',
  });

  useEffect(() => {
    setLoggedIn(isLive);
  }, [isLive]);

  return (
    <>
      <PageHead
        title="Company account"
        description="Sign in to manage your shop, or try the demo with sample data."
      />
      <div className="notice">
        {isLive ? (
          <span>
            Connected to live company account: <b>{companySession?.company?.name}</b> ({companySession?.user?.email}).
          </span>
        ) : (
          <span>
            Sign in to open your company records. You can also try the demo without an account.
          </span>
        )}
      </div>
      <Card title={loggedIn ? 'Account session' : signup ? 'Register your company' : 'Sign in'}>
        <form data-unsaved-scope="account-sign-in"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setMessage('');
            try {
              const response = await fetch('/api/auth/' + (signup ? 'signup' : 'login'), {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify(signup ? form : {email: form.email, password: form.password}),
              });
              const result = await response.json();
              if (!response.ok) throw new Error(result.error || result.message || 'Request failed');
              if (signup) {
                setMessage('Account created. Awaiting administrator approval before first sign-in.');
              } else {
                setMessage('Signed in to ' + (result.user?.companyName || 'your company') + '. Master data loaded.');
                setLoggedIn(true);
                await refreshMasterData();
                markChangesSaved('[data-unsaved-scope="account-sign-in"]');
                router.replace(returnTo);
              }
              setForm((f) => ({...f, password: '', profitPassword: ''}));
            } catch (error) {
              setMessage(error instanceof Error ? error.message : 'Unable to reach backend');
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="form-body form-grid">
            {loggedIn ? (
              <div className="full stack" style={{padding: '12px 0'}}>
                <p>
                  Signed in as <b>{companySession?.user?.name || 'Company User'}</b> (
                  {companySession?.user?.email || form.email})
                </p>
                <p className="muted">Company: {companySession?.company?.name || 'Your Company'}</p>
                <Link className="btn" href={returnTo}>Open live shop</Link>
              </div>
            ) : (
              <>
                {signup && (
                  <>
                    <Field label="Company name">
                      <input
                        required
                        maxLength={120}
                        value={form.companyName}
                        onChange={(e) => setForm({...form, companyName: e.target.value})}
                      />
                    </Field>
                    <Field label="Your name">
                      <input
                        required
                        maxLength={100}
                        value={form.name}
                        onChange={(e) => setForm({...form, name: e.target.value})}
                      />
                    </Field>
                  </>
                )}
                <Field label="Email">
                  <input
                    required
                    type="email"
                    autoComplete="username"
                    value={form.email}
                    onChange={(e) => setForm({...form, email: e.target.value})}
                  />
                </Field>
                <Field label="Login password">
                  <input
                    required
                    type="password"
                    minLength={signup ? 12 : 1}
                    maxLength={128}
                    autoComplete={signup ? 'new-password' : 'current-password'}
                    value={form.password}
                    onChange={(e) => setForm({...form, password: e.target.value})}
                  />
                </Field>
                {signup && (
                  <Field label="Separate profit password (at least 12 characters)">
                    <input
                      required
                      type="password"
                      minLength={12}
                      maxLength={128}
                      autoComplete="new-password"
                      value={form.profitPassword}
                      onChange={(e) => setForm({...form, profitPassword: e.target.value})}
                    />
                  </Field>
                )}
              </>
            )}
            {message && (
              <p className="full notice" role="status">
                {message}
              </p>
            )}
          </div>
          <div className="form-actions">
            {loggedIn ? (
              <Btn
                secondary
                onClick={async () => {
                  const response = await fetch('/api/auth/logout', {method: 'POST'});
                  if (response.ok) {
                    await refreshMasterData();
                    setLoggedIn(false);
                    setMessage('Signed out.');
                  } else {
                    setMessage('Sign out failed. Try again.');
                  }
                }}
              >
                Sign out
              </Btn>
            ) : (
              <>
                <Btn
                  secondary
                  onClick={() => {
                    setSignup(!signup);
                    setMessage('');
                  }}
                >
                  {signup ? 'I already have an account' : 'Register company'}
                </Btn>
                <Btn type="submit" disabled={busy}>
                  {busy ? 'Please wait…' : signup ? 'Create pending account' : 'Sign in'}
                </Btn>
              </>
            )}
            <Link className="btn secondary" href="/demo">
              Try demo without login
            </Link>
          </div>
        </form>
      </Card>
    </>
  );
}
