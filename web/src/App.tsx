// Layout: a full-screen map with a floating planning card on the left.
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import AgentTrace from './components/AgentTrace';
import ArrivalModal from './components/ArrivalModal';
import ClarifyOptions from './components/ClarifyOptions';
import ConflictCard from './components/ConflictCard';
import DrivePanel from './components/DrivePanel';
import SaveTripButton from './components/SaveTripButton';
import TripHistory from './components/TripHistory';
import { useSimulatedDrive } from './hooks/useSimulatedDrive';
import ManualEntry from './components/ManualEntry';
import MapIcon from './components/MapIcon';
import MapView from './components/MapView';
import RouteSummary from './components/RouteSummary';
import StartPointPicker from './components/StartPointPicker';
import StopEditor, { type StopChoice } from './components/StopEditor';
import StopList from './components/StopList';
import { useGeolocation } from './hooks/useGeolocation';
import { api, ApiError } from './lib/api';
import { browserTimeZone } from './lib/format';
import type { AppConfig, LatLng, PlaceCard, PlanResponse, StopCategory } from './lib/types';

// One shared empty list: a new [] each render would look "changed" to MapView and re-zoom the map
const NO_OPTIONS: PlaceCard[] = [];

// Provider name without its details, e.g. "OpenStreetMap" or "Simulated data"
const shortSource = (label: string) => label.split(/ \(| · /)[0];

// Readable names for the server's demo scenario IDs, with what each one shows
const SCENARIOS: Record<string, { label: string; hint: string }> = {
  none: { label: 'Normal (live map data)', hint: 'Real OpenStreetMap places and roads.' },
  tool_fail_once: { label: 'Map search fails once (auto-retry)', hint: 'Real map data; the first place search fails and is retried automatically.' },
  maps_down: { label: 'Map service down', hint: 'Every map call fails, so you get the manual fallback.' },
  model_timeout: { label: 'AI assistant times out', hint: 'The AI never answers within 10 s, so you get the manual fallback.' },
  mock_data: { label: 'Sample places (prompt-injection test)', hint: "Built-in sample places; one café's description contains injected instructions, which the AI must ignore." },
};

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
  const [history, setHistory] = useState<PlanResponse[]>([]); // earlier plans of this trip, newest last, for Undo
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [simulation, setSimulation] = useState('none');
  const [view, setView] = useState<'plan' | 'trips'>('plan');
  const [picking, setPicking] = useState(false); // next map click sets the starting point

  useEffect(() => {
    api.config().then(setConfig).catch(() => setConfig(null));
  }, []);

  // A manually chosen start wins; otherwise use GPS when allowed
  const start = manualStart ?? (geo.position ? { location: geo.position.location, label: 'Current location' } : null);
  const needsStart = !start || changingStart;

  // Runs one planner call (new request or follow-up) with shared loading and error handling
  // undoable: a stop edit, a pick, or an answer to the agent's question; Undo restores the screen before it.
  // A brand-new plan clears the history, so Undo never reaches into an earlier trip.
  async function send(request: () => Promise<PlanResponse>, undoable = false) {
    setLoading(true);
    setError(null);
    const before = response;
    try {
      const next = await request();
      setHistory((h) => (undoable && before ? [...h.slice(-19), before] : []));
      setResponse(next);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  }

  // Sends the typed request to the planner
  function plan(e?: FormEvent) {
    e?.preventDefault();
    planText(text);
  }

  // Plans the given request text from the current start (also used by "Try again" with the kept text)
  function planText(requestText: string) {
    if (!start || requestText.trim().length < 3) return;
    send(() => api.plan({
      text: requestText.trim(),
      origin: start.location,
      originLabel: start.label,
      timeZone: browserTimeZone(),
      ...(config?.demoMode && simulation !== 'none' ? { simulation } : {}),
    }));
  }

  // A saved trip, planned again: back to the planner with its original request, from the current start and time
  function planAgain(requestText: string) {
    drive.stop();
    setHistory([]);
    setResponse(null);
    setText(requestText);
    setView('plan');
    planText(requestText);
  }

  // Answers the agent's question; Undo brings the question back, and a new answer rewinds the AI to that point
  function choose(placeId: string) {
    if (response?.state !== 'clarify') return;
    send(() => api.reply(response.sessionId, { choicePlaceId: placeId, checkpointId: response.checkpointId }), true);
  }

  // Re-plans with the user's choice of stops (stop editor or a solver alternative), without the AI
  function editStops(stops: StopChoice[], dropDeadline = false) {
    if (response?.state === 'proposal') send(() => api.editPlan(response.sessionId, response.plan.id, stops, dropDeadline), true);
  }

  // Swaps the place for one stop (null = let the solver pick again); the other stops keep their current choices
  function changePlace(category: StopCategory, placeId: string | null) {
    if (response?.state !== 'proposal') return;
    editStops(response.plan.args.stops.map((s) => ({
      category: s.category,
      priority: s.priority,
      ...(s.category === category ? { placeId } : {}),
    })));
  }

  // Restores the plan from before the last change. Safe: the server keeps every plan of this trip, so editing again works
  function undo() {
    const previous = history.at(-1);
    if (!previous) return;
    drive.stop();
    setHistory((h) => h.slice(0, -1));
    setResponse(previous);
    setError(null);
  }

  // Clears the current result so a new trip can be planned
  function startOver() {
    drive.stop();
    setHistory([]);
    setResponse(null);
    setError(null);
  }

  // A clicked map point becomes the start. It goes to routing only, never to the AI
  const pickStart = useCallback((p: LatLng) => {
    setManualStart({ location: p, label: 'Dropped pin' });
    setChangingStart(false);
    setPicking(false);
  }, []);
  const cancelPick = useCallback(() => setPicking(false), []);

  const proposal = response?.state === 'proposal' ? response.plan : null;
  const infeasible = proposal?.status === 'infeasible';
  const drive = useSimulatedDrive(proposal && !infeasible ? proposal : null);

  // During a drive, the map shows the rerouted line instead of the original one
  const mapPlan = useMemo(
    () => (proposal?.route && drive.route ? { ...proposal, route: { ...proposal.route, polyline: drive.route } } : proposal),
    [proposal, drive.route],
  );

  // A result is on screen (clarify, plan or fallback): the search form gives way to the trip
  const planned = response !== null;

  return (
    <div className="app">
      <aside className="panel">
        <header className="brand">
          <span className="logo"><MapIcon size={20} /></span>
          <span>NavAgent</span>
          <button className="header-tab" onClick={() => setView(view === 'plan' ? 'trips' : 'plan')}>
            {view === 'plan' ? 'Your trips' : '← Plan a trip'}
          </button>
        </header>

        {view === 'trips' && (
          <div className="panel-body">
            <TripHistory storage={config?.storage} canPlan={Boolean(start)} onPlanAgain={planAgain} />
          </div>
        )}

        <div className="panel-body" hidden={view !== 'plan'}>
          <h1>{planned ? 'Your trip' : 'Plan your trip'}</h1>

          {/* Once a result is shown, the request is fixed: a new trip starts over instead of editing it in place */}
          {planned && (
            <div className="request-bar">
              <div className="request-text">
                {start && <div className="small muted">From {start.label}</div>}
                <div>“{text.trim()}”</div>
              </div>
              <div className="request-actions">
                {history.length > 0 && (
                  <button className="btn-secondary" onClick={undo} disabled={loading || drive.running} title="Go back to the plan before your last change">
                    ↶ Undo
                  </button>
                )}
                <button className="btn-secondary" onClick={startOver} disabled={loading}>+ New trip</button>
              </div>
            </div>
          )}

          {!planned && (<>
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
            <StartPointPicker onPick={(s) => { setManualStart(s); setChangingStart(false); }} onPickOnMap={() => setPicking(true)} />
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

          {/* Demo only: force an outage or retry scenario (the server ignores this unless DEMO_MODE=true) */}
          {config?.demoMode && (
            <div className="demo-select">
              <label className="small muted">
                Demo scenario{' '}
                <select value={simulation} onChange={(e) => setSimulation(e.target.value)}>
                  {config.simulations.map((s) => <option key={s} value={s}>{SCENARIOS[s]?.label ?? s}</option>)}
                </select>
              </label>
              {SCENARIOS[simulation] && <div className="small muted">{SCENARIOS[simulation].hint}</div>}
            </div>
          )}

          {!loading && (
            <div className="chips">
              {EXAMPLES.map((ex) => (
                <button key={ex.label} className={`chip${text === ex.text ? ' chip-active' : ''}`} title={ex.text} onClick={() => setText(ex.text)}>
                  {ex.label}
                </button>
              ))}
            </div>
          )}
          </>)}

          {loading && <p className="muted">{planned ? 'Updating your trip…' : 'Planning your trip… this can take a few seconds.'}</p>}
          {error && <p className="error">{error}</p>}

          {/* Recovery is otherwise invisible: surface it when any step needed a retry */}
          {response?.trace.some((t) => (t.attempts ?? 1) > 1) && (
            <p className="retry-note">↻ A map search failed and was retried automatically.</p>
          )}

          {response?.state === 'clarify' && (
            <ClarifyOptions question={response.question} options={response.options} busy={loading} onChoose={choose} />
          )}

          {/* Editing re-plans the route, so it is locked while the simulated drive runs */}
          {proposal && !drive.running && <StopEditor stops={proposal.args.stops} busy={loading} onChange={(stops) => editStops(stops)} />}

          {proposal && infeasible && <ConflictCard plan={proposal} busy={loading} onPick={editStops} />}

          {proposal && !infeasible && start && (
            <section className="results">
              <RouteSummary plan={proposal} />
              {response && proposal.itinerary && (
                <SaveTripButton key={proposal.id} sessionId={response.sessionId} planId={proposal.id} onSaved={() => {}} />
              )}
              {proposal.itinerary && (
                <StopList
                  plan={proposal}
                  originLabel={start.label}
                  visited={drive.visited}
                  busy={loading}
                  onChangePlace={drive.running ? undefined : changePlace}
                />
              )}
              {proposal.route && (
                <DrivePanel
                  running={drive.running}
                  pausedAt={drive.pausedAt}
                  rerouting={drive.rerouting}
                  log={drive.log}
                  voice={drive.voice}
                  voiceSupported={drive.voiceSupported}
                  onStart={drive.start}
                  onStop={drive.stop}
                  onResume={drive.resume}
                  onToggleVoice={drive.toggleVoice}
                />
              )}
              {proposal.explanation.length > 0 && (
                <details className="why" open>
                  <summary>Why this route</summary>
                  <ul>{proposal.explanation.map((line) => <li key={line}>{line}</li>)}</ul>
                </details>
              )}
            </section>
          )}

          {/* Maps down: nothing can be planned without map data, so offer a retry instead of a search that would fail */}
          {response?.state === 'fallback' && response.reason === 'maps_unavailable' && (
            <section className="fallback">
              <div className="fallback-head">{response.message}</div>
              <p className="small">
                Your request was kept: <em>“{response.preservedText}”</em>
              </p>
              <p className="small muted">Try again in a moment.</p>
              <button className="btn-primary" disabled={loading} onClick={() => planText(response.preservedText)}>
                {loading ? 'Trying…' : 'Try again'}
              </button>
            </section>
          )}

          {/* AI failed but maps work: plan directly without the assistant */}
          {response?.state === 'fallback' && response.reason !== 'maps_unavailable' && (
            <ManualEntry
              sessionId={response.sessionId}
              message={response.message}
              preservedText={response.preservedText}
              onPlanned={setResponse}
            />
          )}

          {response && <AgentTrace response={response} />}
        </div>

        <footer className="panel-footer muted small">
          {config
            ? `AI: ${config.model === 'unavailable' ? 'off (no API key)' : config.model} · ${shortSource(config.mapsProvider)} · no live traffic${config.demoMode ? ' · demo mode' : ''}`
            : 'Connecting…'}
        </footer>
      </aside>

      <MapView
        origin={start?.location ?? null}
        plan={mapPlan}
        options={response?.state === 'clarify' ? response.options : NO_OPTIONS}
        car={drive.car}
        dataSource={proposal?.dataSource ?? config?.mapsProvider}
        picking={picking}
        onPick={pickStart}
        onCancelPick={cancelPick}
      />

      {drive.arrival && <ArrivalModal summary={drive.arrival} onClose={drive.dismissArrival} />}
    </div>
  );
}
