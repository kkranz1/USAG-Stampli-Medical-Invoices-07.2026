import React, { useState } from 'react';

export default function Login({ onLogin }) {
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setChecking(true); setError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-app-token': token },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        localStorage.setItem('appToken', token);
        onLogin(token);
      } else {
        setError('Invalid access token.');
      }
    } catch {
      setError('Could not reach the server. Is it running?');
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="login-screen">
      <form className="login-card" onSubmit={submit}>
        <div className="login-logo">R→I</div>
        <h1 className="login-title">Receipt Invoice</h1>
        <p className="login-sub">Enter your team access token to continue.</p>
        <input
          type="password"
          value={token}
          onChange={e => setToken(e.target.value)}
          placeholder="Access token"
          autoFocus
        />
        {error && <div className="login-error">{error}</div>}
        <button type="submit" className="btn-primary btn-full" disabled={checking || !token}>
          {checking ? 'Checking…' : 'Continue'}
        </button>
      </form>
    </div>
  );
}
