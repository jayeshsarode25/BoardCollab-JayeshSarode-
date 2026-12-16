import { Suspense, lazy, useEffect, useState } from 'react'
import './App.css'
import './Workspace.css'
import './RecentSessions.css'
const Board = lazy(() => import('./Board.jsx'))

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001'

function App() {
  const [mode, setMode] = useState('login')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [user, setUser] = useState(() => {
    if (!sessionStorage.getItem('boardcollab-token')) return null
    try { return JSON.parse(sessionStorage.getItem('boardcollab-user')) } catch { return null }
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [roomId, setRoomId] = useState(() => new URLSearchParams(location.search).get('room') || '')
  const [roomError, setRoomError] = useState('')
  const [activeRoom, setActiveRoom] = useState(null)
  const [recentSessions, setRecentSessions] = useState([])
  const [sessionsLoading, setSessionsLoading] = useState(true)
  const [sessionsError, setSessionsError] = useState('')
  const [sessionsReload, setSessionsReload] = useState(0)

  useEffect(() => {
    const token = sessionStorage.getItem('boardcollab-token')
    if (!token) { sessionStorage.removeItem('boardcollab-user'); return undefined }
    const controller = new AbortController()
    fetch(`${API_URL}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error('Session expired'); return response.json() })
      .then(data => { sessionStorage.setItem('boardcollab-user', JSON.stringify(data.user)); setUser(data.user) })
      .catch(() => { if (!controller.signal.aborted) { sessionStorage.removeItem('boardcollab-token'); sessionStorage.removeItem('boardcollab-user'); setUser(null) } })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!user) return undefined
    const controller = new AbortController()
    fetch(`${API_URL}/api/rooms`, {
      headers: { Authorization: `Bearer ${sessionStorage.getItem('boardcollab-token')}` },
      signal: controller.signal,
    })
      .then(async response => {
        const data = await response.json()
        if (!response.ok) throw new Error(data.message || 'Unable to load recent sessions')
        setRecentSessions(data.sessions ?? [])
      })
      .catch(err => {
        if (!controller.signal.aborted) setSessionsError(err.message === 'Failed to fetch' ? 'Cannot reach the server. Check your connection and try again.' : err.message)
      })
      .finally(() => { if (!controller.signal.aborted) setSessionsLoading(false) })
    return () => controller.abort()
  }, [user, sessionsReload])

  async function enterRoom(create) {
    setRoomError('')
    setBusy(true)
    try {
      const response = await fetch(`${API_URL}/api/rooms${create ? '' : `/${encodeURIComponent(roomId.trim())}/join`}`, {
        method: create ? 'POST' : 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionStorage.getItem('boardcollab-token')}` },
        body: create ? JSON.stringify({}) : undefined,
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message || 'Unable to open room')
      setActiveRoom(data.room)
      setRoomId(data.room.id)
    } catch (err) {
      setRoomError(err.message === 'Failed to fetch' ? 'Cannot reach the server. Make sure the API is running.' : err.message)
    } finally { setBusy(false) }
  }

  async function resumeRoom(id) {
    setRoomError('')
    setBusy(true)
    try {
      const response = await fetch(`${API_URL}/api/rooms/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${sessionStorage.getItem('boardcollab-token')}` },
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message || 'Unable to resume this room')
      setActiveRoom(data)
      setRoomId(data.id)
    } catch (err) {
      setRoomError(err.message === 'Failed to fetch' ? 'Cannot reach the server. Make sure the API is running.' : err.message)
    } finally { setBusy(false) }
  }

  function retrySessions() {
    setSessionsError('')
    setSessionsLoading(true)
    setSessionsReload(value => value + 1)
  }

  async function submit(event) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const response = await fetch(`${API_URL}/api/auth/${mode === 'register' ? 'register' : 'login'}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'register' ? { name, email, password } : { email, password }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.message || 'Authentication failed')
      sessionStorage.setItem('boardcollab-token', data.token)
      sessionStorage.setItem('boardcollab-user', JSON.stringify(data.user))
      setUser(data.user)
    } catch (err) {
      setError(err.message === 'Failed to fetch' ? 'Cannot reach the server. Make sure the API is running.' : err.message)
    } finally { setBusy(false) }
  }

  function signOut() {
    sessionStorage.removeItem('boardcollab-token')
    sessionStorage.removeItem('boardcollab-user')
    setUser(null)
  }

  if (user) return activeRoom ? <Suspense fallback={<main className="workspace"><p className="loading-board">Preparing your canvas…</p></main>}><Board room={activeRoom} user={user} token={sessionStorage.getItem('boardcollab-token')} onBack={() => setActiveRoom(null)} /></Suspense> : <main className="workspace"><header className="workspace-header"><div className="brand"><span className="brand-mark">B</span> BoardCollab</div><div className="account-chip"><span>{user.name?.slice(0, 1).toUpperCase()}</span><strong>{user.name}</strong><button onClick={signOut}>Sign out</button></div></header><section className="lobby"><div className="lobby-intro"><p className="eyebrow">A SPACE TO THINK TOGETHER</p><h1>Good ideas start<br/>on a shared canvas.</h1><p>Create a room for your team or jump into a room with an invite code.</p></div><div className="room-actions"><article className="action-card"><div className="action-icon">＋</div><h2>Start a new room</h2><p>Create a fresh canvas and invite your collaborators.</p><button className="primary" disabled={busy} onClick={() => enterRoom(true)}>{busy ? 'Please wait…' : 'Create room'} <span>↗</span></button></article><article className="action-card"><div className="action-icon join-icon">↗</div><h2>Join a room</h2><p>Enter the room code shared by your teammate.</p><form onSubmit={e => { e.preventDefault(); enterRoom(false) }}><input aria-label="Room code" value={roomId} onChange={e => setRoomId(e.target.value)} placeholder="Paste room code" required/><button className="primary" disabled={busy}>Join room <span>↗</span></button></form></article></div>{roomError && <p className="error-message lobby-error" role="alert">{roomError}</p>}<section className="recent-sessions" aria-labelledby="recent-title"><div className="recent-heading"><div><p className="eyebrow">PICK UP WHERE YOU LEFT OFF</p><h2 id="recent-title">Recent Sessions</h2></div><button className="refresh-sessions" onClick={retrySessions} disabled={sessionsLoading} aria-label="Refresh recent sessions">↻ Refresh</button></div>{sessionsLoading ? <div className="sessions-message" role="status"><span className="loading-spinner"/>Loading your sessions…</div> : sessionsError ? <div className="sessions-message sessions-error" role="alert"><span>{sessionsError}</span><button onClick={retrySessions}>Try again</button></div> : recentSessions.length === 0 ? <div className="sessions-message">No previous sessions yet. Create a room to get started.</div> : <div className="session-grid">{recentSessions.map(session => <article className="session-card" key={session.id}><div className="session-card-top"><span className="session-icon">▤</span><span className="session-count">{session.participantCount} participant{session.participantCount === 1 ? '' : 's'}</span></div><h3>{session.name || 'Untitled Whiteboard'}</h3><p className="session-code">Room code <strong>{session.id}</strong></p><p className="session-updated">Updated {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(session.lastUpdated))}</p><button className="resume-button" onClick={() => resumeRoom(session.id)} disabled={busy}>{busy ? 'Opening…' : 'Resume'} <span>↗</span></button></article>)}</div>}</section></section><footer className="workspace-footer">Made for teams that think together <span>·</span> BoardCollab</footer></main>

  return <main className="auth-shell">
    <aside className="story-panel"><header className="brand"><span className="brand-mark">B</span> BoardCollab</header><div className="story-content"><div className="eyebrow light">IDEAS, IN SYNC</div><h1>Think together.<br /><em>Build anything.</em></h1><p>A shared canvas for the moments when a blank page becomes something brilliant.</p><div className="canvas-preview" aria-hidden="true"><span className="preview-note note-one">Start with an idea</span><span className="preview-note note-two">→</span><span className="preview-note note-three">Make it together</span><span className="preview-dot" /></div></div><div className="story-foot">A little more room for big ideas.</div></aside>
    <section className="form-panel"><div className="mobile-brand"><span className="brand-mark">B</span> BoardCollab</div><div className="form-wrap"><div className="eyebrow">YOUR CREATIVE SPACE</div><h2>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h2><p className="form-intro">{mode === 'login' ? 'Pick up where your team left off.' : 'Bring your ideas together in one place.'}</p>
      <div className="mode-switch" role="tablist"><button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'selected' : ''} onClick={() => { setMode('login'); setError('') }}>Sign in</button><button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'selected' : ''} onClick={() => { setMode('register'); setError('') }}>Create account</button></div>
      <form onSubmit={submit}>
        {mode === 'register' && <label>Your name<input autoComplete="name" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Alex Morgan" required maxLength={80} /></label>}
        <label>Email address<input type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" required /></label>
        <label>Password<input type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} placeholder="At least 8 characters" required minLength={8} maxLength={128} /></label>
        {error && <p className="error-message" role="alert">{error}</p>}
        <button className="primary" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'} <span aria-hidden="true">↗</span></button>
      </form><p className="secure-note"><span>●</span> Your account details are encrypted and secure.</p></div><footer>Made for teams that think together <span>·</span> BoardCollab</footer></section>
  </main>
}

export default App
