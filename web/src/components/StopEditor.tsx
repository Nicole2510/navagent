// "Your stops": the stops you asked for, as chips. ✕ removes one, the Required/Optional part switches it,
// and "+ Add a stop" adds a type. Every change re-plans on the server without the AI.
import { useState } from 'react';
import type { RequestedStop, StopCategory } from '../lib/types';

// placeId: a specific place for the stop; null lets the solver choose; left out keeps the current choice
export type StopChoice = { category: StopCategory; priority: 'must' | 'prefer'; placeId?: string | null };

interface Props {
  stops: RequestedStop[];
  busy: boolean;
  onChange: (stops: StopChoice[]) => void;
}

const MAX_STOPS = 4; // same limit as the server

export const STOP_TYPES: { category: StopCategory; label: string; icon: string }[] = [
  { category: 'fuel', label: 'Fuel', icon: '⛽' },
  { category: 'coffee', label: 'Coffee', icon: '☕' },
  { category: 'pharmacy', label: 'Pharmacy', icon: '💊' },
  { category: 'grocery', label: 'Grocery', icon: '🛒' },
  { category: 'atm', label: 'ATM', icon: '🏧' },
  { category: 'ev_charging', label: 'EV charging', icon: '🔌' },
  { category: 'restaurant', label: 'Restaurant', icon: '🍽' },
  { category: 'mall', label: 'Mall', icon: '🛍' },
];
const ICON = Object.fromEntries(STOP_TYPES.map((t) => [t.category, t.icon])) as Record<StopCategory, string>;

export default function StopEditor({ stops, busy, onChange }: Props) {
  const [adding, setAdding] = useState(false);
  const current: StopChoice[] = stops.map((s) => ({ category: s.category, priority: s.priority }));
  const available = STOP_TYPES.filter((t) => !current.some((s) => s.category === t.category));

  // Sends the full new list of stops
  const update = (next: StopChoice[]) => {
    setAdding(false);
    onChange(next);
  };

  return (
    <section className="stop-editor">
      <div className="stop-editor-head">
        <strong>Your stops</strong>
      </div>
      <div className="chips chips-row">
        {stops.map((s) => (
          <span key={s.category} className="stop-chip">
            <span>{ICON[s.category]} {s.label}</span>
            <button
              className={`priority ${s.priority === 'must' ? 'priority-must' : 'priority-prefer'}`}
              disabled={busy}
              title="Switch between required and optional"
              onClick={() => update(current.map((c) => (c.category === s.category ? { ...c, priority: c.priority === 'must' ? 'prefer' : 'must' } : c)))}
            >
              {s.priority === 'must' ? 'Required' : 'Optional'}
            </button>
            <button
              className="chip-x"
              disabled={busy}
              aria-label={`Remove ${s.label}`}
              onClick={() => update(current.filter((c) => c.category !== s.category))}
            >
              ✕
            </button>
          </span>
        ))}
        {current.length < MAX_STOPS && !adding && (
          <button className="chip chip-add" disabled={busy} onClick={() => setAdding(true)}>+ Add a stop</button>
        )}
      </div>
      {adding && (
        <div className="add-stop">
          <span className="small muted">Stop for:</span>
          <div className="chips chips-row">
            {available.map((t) => (
              <button key={t.category} className="chip" disabled={busy} onClick={() => update([...current, { category: t.category, priority: 'must' }])}>
                {t.icon} {t.label}
              </button>
            ))}
            <button className="link" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}
