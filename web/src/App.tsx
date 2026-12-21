// Layout: a full-screen map with a floating planning card on the left.
import { useEffect, useState, type FormEvent } from 'react';
import MapIcon from './components/MapIcon';
import MapView from './components/MapView';
import RouteSummary from './components/RouteSummary';
import StartPointPicker from './components/StartPointPicker';
import StopList from './components/StopList';
import { useGeolocation } from './hooks/useGeolocation';
import { api, ApiError } from './lib/api';
import { browserTimeZone } from './lib/format';
import type { AppConfig, LatLng, PlanResponse } from './lib/types';

// Example requests that exercise the demo scenarios (short chip label, full request text)
const EXAMPLES = [
  { label: '⛽ Mall + gas', text: 'Take me to Avalon Mall and stop for gas' },
  { label: '❓ "The mall"', text: 'Take me to the mall and stop for gas' },
  { label: '⏱ 3 stops in 20 min', text: 'Visit gas, pharmacy and coffee and get to Avalon Mall in 20 minutes' },
  { label: '♿ Accessible coffee by 4:30', text: 'Take me to Avalon Mall, stop for fuel and a wheelchair-accessible coffee shop, arrive before 4:30 pm' },
];

export default function App() {
  const geo = useGeolocation();
  const [manualStart, setManualStart] = useState<{ location: LatLng; label: string } | null>(null);
  const [changingStart, setChangingStart] = useState(false);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<PlanResponse | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);

  useEffect(() => {
    api.config().then(setConfig).catch(() => setConfig(null));
  }, []);

  // A manually chosen start wins; otherwise use GPS when allowed
  const start = manualStart ?? (geo.position ? { location: geo.position.location, label: 'Current location' } : null);
  const needsStart = !start || changingStart;

  // Sends the typed request to the planner
  async function plan(e?: FormEvent) {
    e?.preventDefault();
    if (!start || text.trim().length < 3) return;
    setLoading(true);
    setError(null);
    try {
      setResponse(await api.plan({ text: text.trim(), origin: start.location, originLabel: start.label, timeZone: browserTimeZone() }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  }

  const proposal = response?.state === 'proposal' ? response.plan : null;

  return (
    <div className="app">
      <aside className="panel">
        <header className="brand">
          <span className="logo"><MapIcon size={20} /></span>
          <span>NavAgent</span>
        </header>

        <div className="panel-body">
          <h1>Plan your trip</h1>

          {/* Starting point: GPS, or a place the user picks when location is off */}
          <div className="start-line">
            {geo.status === 'locating' && !manualStart && <span className="muted">Finding your location…</span>}
            {start && !changingStart && (
              <span>
                From <strong>{start.label}</strong>
                {!manualStart && geo.position && <span className="muted small"> (±{Math.round(geo.position.accuracyM)} m)</span>}
                <button className="link" onClick={() => setChangingStart(true)}>Change</button>
              </span>
            )}
          </div>
          {(geo.status === 'denied' || geo.status === 'unavailable') && !manualStart && (
            <p className="notice">
              {geo.status === 'denied' ? 'Location access is off.' : "Your location isn't available."} Choose a starting point to plan a trip.
            </p>
          )}
          {needsStart && geo.status !== 'locating' && (
            <StartPointPicker onPick={(s) => { setManualStart(s); setChangingStart(false); }} />
          )}

          <form onSubmit={plan} className="search">
            <div className="search-box">
              <svg className="search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
                <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
              </svg>
              <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) plan(e); }}
              placeholder="Where to? e.g. Avalon Mall, stop for gas"
              rows={2}
              maxLength={500}
              aria-label="Trip request"
              />
            </div>
            <button type="submit" className="btn-primary" disabled={loading || !start || text.trim().length < 3}>
              {loading ? 'Planning…' : 'Plan route'}
            </button>
          </form>

          {!response && !loading && (
            <div className="chips">
              {EXAMPLES.map((ex) => (
                <button key={ex.label} className={`chip${text === ex.text ? ' chip-active' : ''}`} title={ex.text} onClick={() => setText(ex.text)}>
                  {ex.label}
                </button>
              ))}
            </div>
          )}

          {loading && <p className="muted">Planning your trip… this can take a few seconds.</p>}
          {error && <p className="error">{error}</p>}

          {proposal && start && (
            <section className="results">
              <RouteSummary plan={proposal} />
              <StopList plan={proposal} originLabel={start.label} />
              {proposal.explanation.length > 0 && (
                <details className="why" open>
                  <summary>Why this route</summary>
                  <ul>{proposal.explanation.map((line) => <li key={line}>{line}</li>)}</ul>
                </details>
              )}
            </section>
          )}

          {response?.state === 'clarify' && (
            <p className="notice">{response.question} (choosing an option arrives in the next chunk)</p>
          )}
          {response?.state === 'fallback' && (
            <p className="notice">{response.message} Your request was kept: “{response.preservedText}”</p>
          )}
        </div>

        <footer className="panel-footer muted small">
          {config ? `AI: ${config.model} · Maps: ${config.mapsProvider}` : 'Connecting…'}
        </footer>
      </aside>

      <MapView
        origin={start?.location ?? null}
        plan={proposal}
        options={response?.state === 'clarify' ? response.options : []}
        dataSource={proposal?.dataSource ?? config?.mapsProvider}
      />
    </div>
  );
}
