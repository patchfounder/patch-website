import { useEffect, useRef, useState } from 'react';

function payloadState(payload = {}) {
  const state = String(payload.status || payload.state || payload.code || '').toLowerCase();

  if (payload.unlocked === true || payload.authenticated === true || state === 'unlocked') {
    return 'unlocked';
  }

  if (state === 'not_open' || state === 'not-open' || state === 'notopen') {
    return 'not_open';
  }

  if (
    state === 'unavailable' ||
    state === 'disabled' ||
    payload.available === false ||
    payload.enabled === false
  ) {
    return 'unavailable';
  }

  if (state === 'closed' || payload.open === false || payload.recruitmentOpen === false) {
    return 'closed';
  }

  return 'locked';
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

export function InvitationCodeRequest({ gateState, onBack }) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [nextIntake, setNextIntake] = useState(['closed', 'not_open', 'unavailable'].includes(gateState));
  const reference = useRef(null);
  const pending = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/recruitment/invitation-requests/status', { cache: 'no-store', signal: controller.signal })
      .then(async response => { if (response.ok) { const data = await response.json(); setNextIntake(!data.acceptingNow); } })
      .catch(() => {});
    return () => { controller.abort(); pending.current?.abort(); };
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (pending.current || status === 'uncertain') return;
    if (fullName.trim().length < 2 || !linkedinUrl.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter your full name, LinkedIn profile URL and a valid email address.'); return;
    }
    if (!reference.current) reference.current = globalThis.crypto.randomUUID();
    const controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 25_000);
    setStatus('sending'); setError('');
    try {
      const response = await fetch('/api/recruitment/invitation-requests', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        cache: 'no-store', signal: controller.signal,
        body: JSON.stringify({ requestId: reference.current, fullName: fullName.trim(), email: email.trim(), linkedinUrl: linkedinUrl.trim() }),
      });
      const data = await readJson(response);
      if (response.ok && data.ok === true && data.status === 'received' && data.requestId === reference.current) {
        setReceipt(data); setStatus('received'); setFullName(''); setEmail(''); setLinkedinUrl('');
      } else {
        setError(data.message || 'Your request could not be confirmed. Please try again later.');
        setStatus(response.status >= 500 || response.status === 409 ? 'uncertain' : 'idle');
      }
    } catch {
      setStatus('uncertain');
      setError(`We could not confirm your request. Please contact Recruitment at patrick@patch.app and quote ${reference.current} before submitting again.`);
    } finally { clearTimeout(timer); pending.current = null; }
  }

  if (receipt) return (
    <div className="coach-gate-form coach-invitation-receipt" role="status" aria-live="polite">
      <span className="coach-gate-kicker">Legal Speaking Coach</span>
      <h1 id="coach-gate-title">Request received</h1>
      <p>{receipt.message}</p>
      <p className="coach-invitation-reference">Your reference: {receipt.requestId}</p>
      <button type="button" className="coach-control coach-secondary-button" onClick={onBack}>Back to invitation code</button>
    </div>
  );

  const disabled = status === 'sending' || status === 'uncertain';
  return (
    <form className="coach-gate-form coach-invitation-form" onSubmit={submit} aria-busy={status === 'sending'}>
      <span className="coach-gate-kicker">Legal Speaking Coach</span>
      <h1 id="coach-gate-title">Request an invitation code</h1>
      <p>{nextIntake ? 'Applications are currently closed. Leave your details to register your interest in the next intake.'
        : 'Send us your details so we can review your LinkedIn profile. If approved, we’ll email you an invitation code and explain how to log in.'}</p>
      <label className="coach-field" htmlFor="coach-invitation-name"><span>Full name</span>
        <input id="coach-invitation-name" className="coach-field-input" name="fullName" autoComplete="name" maxLength={120} minLength={2} required disabled={disabled} value={fullName} onChange={event => setFullName(event.target.value)} />
      </label>
      <label className="coach-field" htmlFor="coach-invitation-linkedin"><span>LinkedIn profile URL</span>
        <input id="coach-invitation-linkedin" className="coach-field-input" name="linkedinUrl" type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="https://www.linkedin.com/in/your-name/" maxLength={500} required disabled={disabled} value={linkedinUrl} onChange={event => setLinkedinUrl(event.target.value)} />
      </label>
      <label className="coach-field" htmlFor="coach-invitation-email"><span>Email address</span>
        <input id="coach-invitation-email" className="coach-field-input" name="email" type="email" autoComplete="email" autoCapitalize="none" maxLength={254} required disabled={disabled} value={email} onChange={event => setEmail(event.target.value)} />
      </label>
      {error && <p className="coach-field-error" role="alert">{error}</p>}
      <button className="coach-control coach-primary-button coach-gate-submit" type="submit" disabled={disabled}>
        {status === 'sending' ? 'Sending…' : nextIntake ? 'Register interest' : 'Send request'}
      </button>
      <button className="coach-control coach-secondary-button coach-gate-refresh" type="button" disabled={status === 'sending'} onClick={onBack}>Back to invitation code</button>
    </form>
  );
}

export default function CoachPasswordGate({ onUnlocked }) {
  const [gateState, setGateState] = useState('checking');
  const [showRequest, setShowRequest] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [isUnlocking, setIsUnlocking] = useState(false);
  const requestRef = useRef(null);

  const checkStatus = async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setGateState('checking');
    setPasswordError('');

    try {
      const response = await fetch('/api/recruitment/status', {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
      const payload = await readJson(response);

      if (response.status === 503) {
        setGateState('error');
        return;
      }

      if (!response.ok && response.status !== 401 && response.status !== 403) {
        setGateState('error');
        return;
      }

      const nextState = payloadState(payload);
      if (nextState === 'unlocked') {
        // Opening the applicant route from the back office must always show the
        // password screen, even if this browser still has an older valid cookie.
        setGateState('locked');
        return;
      }

      setGateState(nextState);
    } catch (error) {
      if (error.name !== 'AbortError') {
        setGateState('error');
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
      }
    }
  };

  useEffect(() => {
    checkStatus();
    return () => requestRef.current?.abort();
  }, []);

  const unlock = async (event) => {
    event.preventDefault();
    if (isUnlocking) return;

    if (!password.trim()) {
      setPasswordError('Enter your invitation code.');
      return;
    }

    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setIsUnlocking(true);
    setPasswordError('');

    try {
      const response = await fetch('/api/recruitment/unlock', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password }),
        signal: controller.signal,
      });
      const payload = await readJson(response);

      if (payload.role === 'reviewer') {
        if (response.ok && payload.ok === true && payload.redirectTo === '/assessment') {
          setPassword('');
          window.location.replace('/assessment');
        } else {
          setPasswordError('Application access could not be unlocked. Please try again.');
        }
        return;
      }

      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('Retry-After'));
        const minutes = Math.ceil(retryAfter / 60);
        setPasswordError(
          Number.isFinite(retryAfter) && retryAfter > 0
            ? `Too many attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
            : 'Too many attempts. Please try again later.',
        );
        return;
      }

      const nextState = payloadState(payload);

      if (payload.code === 'cohort_not_open') {
        await checkStatus();
        return;
      }

      if (response.ok && !['not_open', 'closed', 'unavailable'].includes(nextState)) {
        setPassword('');
        onUnlocked?.();
        return;
      }

      if (nextState === 'closed') {
        setGateState('closed');
        return;
      }

      if (nextState === 'not_open') {
        setGateState('not_open');
        return;
      }

      if (response.status === 503) {
        setGateState('error');
        return;
      }

      if (nextState === 'unavailable') {
        setGateState('unavailable');
        return;
      }

      if (response.status === 401 || response.status === 403) {
        setPasswordError('That invitation code was not recognised. Check the invitation and try again.');
        return;
      }

      setPasswordError('Application access could not be unlocked. Please try again.');
    } catch (error) {
      if (error.name !== 'AbortError') {
        setPasswordError('We could not reach the application service. Check your connection and try again.');
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
      }
      setIsUnlocking(false);
    }
  };

  const showsLogin = ['locked', 'not_open', 'closed', 'unavailable', 'error'].includes(gateState);
  const accessMessage =
    gateState === 'error'
      ? {
          title: 'We could not check application access',
          copy: 'You can still try your invitation code, or check again shortly.',
        }
      : ['unavailable', 'not_open', 'closed'].includes(gateState)
        ? {
            title: 'Application access is temporarily unavailable',
            copy: 'You can try your invitation code, or check again shortly.',
          }
        : null;

  return (
    <main className="coach-recruitment-ui coach-gate-shell">
      <div className="coach-gate-brand-panel" aria-hidden="true">
        <img className="coach-gate-brand-logo" src="/patch-logo-white.png" alt="" />
        <div className="coach-gate-orbit coach-gate-orbit-one" />
        <div className="coach-gate-orbit coach-gate-orbit-two" />
        <div className="coach-gate-signal">
          {Array.from({ length: 18 }, (_, index) => <i key={index} />)}
        </div>
        <p>Find your voice.<br />Shape your future.</p>
      </div>

      <section className="coach-gate-form-panel" aria-labelledby="coach-gate-title">
        <a className="coach-gate-mobile-brand" href="/" aria-label="Patch homepage">
          <img src="/patch-logo-2.png" alt="" />
        </a>

        {gateState === 'checking' && (
          <div className="coach-gate-state coach-gate-loading" role="status" aria-live="polite">
            <span className="coach-loading-mark" aria-hidden="true" />
            <h1 id="coach-gate-title">Checking application access</h1>
            <p>This will only take a moment.</p>
          </div>
        )}

        {showsLogin && showRequest && <InvitationCodeRequest gateState={gateState} onBack={() => setShowRequest(false)} />}
        {showsLogin && !showRequest && (
          <form className="coach-gate-form" onSubmit={unlock} noValidate aria-busy={isUnlocking}>
            <span className="coach-gate-kicker">Legal Speaking Coach</span>
            <h1 id="coach-gate-title">Application login</h1>
            <p>
              Enter the code from your invitation.
            </p>

            {accessMessage && (
              <div className="coach-gate-access-note" role="status">
                <strong>{accessMessage.title}</strong>
                <span>{accessMessage.copy}</span>
              </div>
            )}

            <label className="coach-field coach-gate-password" htmlFor="coach-application-password">
              <span>Invitation Code</span>
              <input
                className="coach-field-input"
                id="coach-application-password"
                name="password"
                type="password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setPasswordError('');
                }}
                autoComplete="current-password"
                maxLength="200"
                disabled={isUnlocking}
                required
                aria-invalid={Boolean(passwordError)}
                aria-describedby={passwordError ? 'coach-password-error' : undefined}
              />
              {passwordError && (
                <small className="coach-field-error" id="coach-password-error" role="alert">
                  {passwordError}
                </small>
              )}
            </label>

            <p className="coach-invitation-prompt">Don’t have an invitation code?{' '}
              <button type="button" className="coach-invitation-link" disabled={isUnlocking} onClick={() => { setPassword(''); setShowRequest(true); }}>Request one here.</button>
            </p>

            <button
              className="coach-control coach-primary-button coach-gate-submit"
              type="submit"
              disabled={isUnlocking}
            >
              {isUnlocking ? 'Unlocking…' : 'Continue'}
              {!isUnlocking && <span aria-hidden="true">→</span>}
            </button>

            {gateState !== 'locked' && (
              <button
                className="coach-control coach-secondary-button coach-gate-refresh"
                type="button"
                onClick={checkStatus}
                disabled={isUnlocking}
              >
                Check again
              </button>
            )}

          </form>
        )}
      </section>
    </main>
  );
}
