// Google Maps-style timeline: start, numbered stops with arrival times, destination.
// "Change" on a stop lists the other verified places for it; picking one re-plans without the AI.
import { useState } from 'react';
import { duration, time } from '../lib/format';
import type { BuiltPlan, StopCategory } from '../lib/types';

interface Props {
  plan: BuiltPlan;
  originLabel: string;
  visited?: string[]; // place ids of stops already made during the simulated drive
  busy?: boolean;
  onChangePlace?: (category: StopCategory, placeId: string | null) => void; // left out while driving
}

export default function StopList({ plan, originLabel, visited = [], busy = false, onChangePlace }: Props) {
  const [open, setOpen] = useState<StopCategory | null>(null); // the stop whose options are showing
  const it = plan.itinerary;
  if (!it) return null;
  const legs = it.legSeconds;

  // Picks a place (or null for "best fit") and closes the list
  const choose = (category: StopCategory, placeId: string | null) => {
    setOpen(null);
    onChangePlace?.(category, placeId);
  };

  return (
    <ol className="timeline">
      <li className="tl-item">
        <span className="tl-dot tl-origin" />
        <div>
          <strong>{originLabel}</strong>
          <div className="muted small">{duration(legs[0])} drive</div>
        </div>
      </li>
      {it.stops.map((s, i) => {
        const category = s.category as StopCategory;
        const options = plan.stopOptions?.[category] ?? [];
        const pinned = plan.args.stops.find((r) => r.category === category)?.place_ids.length === 1 && options.length > 1;
        const canChange = Boolean(onChangePlace) && options.length > 1;
        return (
          <li className="tl-item" key={s.key}>
            {visited.includes(s.place.id)
              ? <span className="tl-dot tl-done" aria-label="Stopped here">✓</span>
              : <span className="tl-dot tl-stop">{i + 1}</span>}
            <div className="tl-body">
              <strong>{s.place.name}</strong>
              <span className="tag">{s.label}</span>
              {s.priority === 'prefer' && <span className="tag tag-soft">optional</span>}
              {pinned && <span className="tag tag-soft">your pick</span>}
              {canChange && (
                <button className="link small" onClick={() => setOpen(open === category ? null : category)} disabled={busy} aria-expanded={open === category}>
                  {open === category ? 'Close' : 'Change'}
                </button>
              )}
              <div className="muted small">
                Arrive {time(s.arriveAt)} · stop {s.dwellMinutes} min
                {s.openStatus === 'unknown' && ' · hours not listed'}
              </div>
              {open === category && (
                <ul className="place-options" aria-label={`${s.label} options`}>
                  {pinned && (
                    <li>
                      <button className="place-option" onClick={() => choose(category, null)} disabled={busy}>
                        <strong>Best fit</strong>
                        <span className="muted small">Let NavAgent pick the fastest option</span>
                      </button>
                    </li>
                  )}
                  {options.map((o) => (
                    <li key={o.placeId}>
                      <button
                        className={`place-option${o.placeId === s.place.id ? ' place-option-current' : ''}`}
                        onClick={() => choose(category, o.placeId)}
                        disabled={busy || o.placeId === s.place.id}
                      >
                        <strong>{o.name}{o.placeId === s.place.id && ' ✓'}</strong>
                        {o.address && <span className="muted small">{o.address}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="muted small">{duration(legs[i + 1])} drive</div>
            </div>
          </li>
        );
      })}
      <li className="tl-item">
        <span className="tl-dot tl-dest" />
        <div>
          <strong>{plan.destination.name}</strong>
          <div className="muted small">Arrive {time(it.arriveAt)}</div>
        </div>
      </li>
    </ol>
  );
}
