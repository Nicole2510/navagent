// The user's saved trips, newest first: plan one again, delete one, or clear all.
import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { distance, duration, time } from '../lib/format';
import type { SavedTrip } from '../lib/types';

interface Props {
  storage: string | undefined;
  canPlan: boolean; // false until there is a starting point
  // Re-plans the saved request from where you are now: fresh times and places, never the stale saved route
  onPlanAgain: (requestText: string) => void;
}

export default function TripHistory({ storage, canPlan, onPlanAgain }: Props) {
  const [trips, setTrips] = useState<SavedTrip[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Runs a request and shows its error message, if any
  async function run(task: () => Promise<void>) {
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    }
  }

  useEffect(() => {
    run(async () => setTrips((await api.listTrips()).trips));
  }, []);

  // Deletes one trip, then removes it from the list
  function remove(id: string) {
    run(async () => {
      await api.deleteTrip(id);
      setTrips((prev) => prev?.filter((t) => t.id !== id) ?? null);
    });
  }

  // Deletes every trip after the user confirms
  function clearAll() {
    if (!window.confirm('Delete all saved trips? This cannot be undone.')) return;
    run(async () => {
      await api.clearTrips();
      setTrips([]);
    });
  }

  return (
    <section className="history">
      <div className="history-head">
        <h1>Your trips</h1>
        {trips && trips.length > 0 && <button className="link danger" onClick={clearAll}>Clear all</button>}
      </div>
      <p className="small muted">
        Saved trips are kept for 30 days. Your starting coordinates are never stored.
        {storage && storage !== 'postgres' && ' (Storage: memory, so trips are lost when the server restarts.)'}
      </p>
      {error && <p className="error">{error}</p>}
      {trips === null && !error && <p className="muted">Loading…</p>}
      {trips?.length === 0 && <p className="muted">No saved trips yet. Plan a trip and press “Confirm & save trip”.</p>}
      <ul className="history-list">
        {trips?.map((t) => (
          <li key={t.id} className="history-item">
            <div className="history-main">
              <strong>{t.destination.name}</strong>
              <span className="small muted">
                {t.stops.length > 0 ? `via ${t.stops.map((s) => s.name).join(', ')} · ` : ''}
                {duration(t.driveSeconds + t.dwellSeconds)}
                {t.distanceMeters !== null && ` · ${distance(t.distanceMeters)}`}
                {` · arrive ${time(t.arriveAt)}`}
              </span>
              <span className="small muted">“{t.requestText}” · saved {new Date(t.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
            </div>
            <div className="history-actions">
              <button
                className="btn-secondary"
                onClick={() => onPlanAgain(t.requestText)}
                disabled={!canPlan}
                title={canPlan ? 'Plan this trip again from where you are now' : 'Choose a starting point first'}
              >
                Plan again
              </button>
              <button className="icon-btn" aria-label={`Delete trip to ${t.destination.name}`} onClick={() => remove(t.id)}>✕</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
