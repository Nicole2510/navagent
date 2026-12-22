// Fallback when the AI or a provider fails: keeps the user's words and plans a direct route with no AI.
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import type { PlaceCard, PlanResponse } from '../lib/types';
import ArriveByPicker from './ArriveByPicker';

interface Props {
  sessionId: string;
  message: string;
  preservedText: string;
  onPlanned: (r: PlanResponse) => void;
}

export default function ManualEntry({ sessionId, message, preservedText, onPlanned }: Props) {
  const [q, setQ] = useState('');
  const [arriveBy, setArriveBy] = useState('');
  const [results, setResults] = useState<PlaceCard[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Runs a request and shows its error message, if any
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  // Searches places for the destination (maps only, no AI)
  function search(e: FormEvent) {
    e.preventDefault();
    if (q.trim().length < 2) return;
    run(async () => setResults((await api.searchInSession(sessionId, q.trim())).places));
  }

  return (
    <section className="fallback">
      <div className="fallback-head">{message}</div>
      <p className="small">
        Your request was kept: <em>“{preservedText}”</em>
      </p>
      <p className="small muted">Plan a direct route without the assistant:</p>
      <form className="row" onSubmit={search}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Destination, e.g. Avalon Mall" aria-label="Destination" />
        <button className="btn-secondary" disabled={busy || q.trim().length < 2}>Search</button>
      </form>
      <ArriveByPicker value={arriveBy} onChange={setArriveBy} />
      {error && <p className="error">{error}</p>}
      {results && results.length === 0 && <p className="small muted">No places found. Try another name.</p>}
      {results && results.length > 0 && (
        <ul className="option-list">
          {results.map((p) => (
            <li key={p.placeId}>
              <button
                className="option"
                disabled={busy}
                onClick={() => run(async () => onPlanned(await api.manualPlan(sessionId, p.placeId, arriveBy || null)))}
              >
                <strong>{p.name}</strong>
                <span className="small muted">{p.address}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
