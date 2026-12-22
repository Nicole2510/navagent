// Shown when location permission is denied or unavailable (or "Change" is pressed): pick a start by name or on the map.
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import type { LatLng, PlaceCard } from '../lib/types';

interface Props {
  onPick: (start: { location: LatLng; label: string }) => void;
  onPickOnMap: () => void;
}

export default function StartPointPicker({ onPick, onPickOnMap }: Props) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<PlaceCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Searches verified places matching the typed name or address
  async function search(e: FormEvent) {
    e.preventDefault();
    if (q.trim().length < 2) return;
    setBusy(true);
    setError(null);
    try {
      setResults((await api.searchStart(q.trim())).places);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Search failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="start-picker">
      <form onSubmit={search} className="row">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Starting point, e.g. Memorial University" aria-label="Starting point" />
        <button type="submit" className="btn-secondary" disabled={busy}>{busy ? '…' : 'Search'}</button>
      </form>
      <button type="button" className="link pick-on-map" onClick={onPickOnMap}>📍 Or pick a point on the map</button>
      {error && <p className="error">{error}</p>}
      {results && results.length === 0 && <p className="muted">No verified places found. Try a fuller name or address.</p>}
      {results && results.length > 0 && (
        <ul className="option-list">
          {results.map((p) => (
            <li key={p.placeId}>
              <button className="option" onClick={() => onPick({ location: p.location, label: p.name })}>
                <strong>{p.name}</strong>
                <span className="muted">{p.address}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
