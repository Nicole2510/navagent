// Google Maps-style timeline: start, numbered stops with arrival times, destination.
import { duration, time } from '../lib/format';
import type { BuiltPlan } from '../lib/types';

interface Props {
  plan: BuiltPlan;
  originLabel: string;
  visited?: string[]; // place ids of stops already made during the simulated drive
}

export default function StopList({ plan, originLabel, visited = [] }: Props) {
  const it = plan.itinerary;
  if (!it) return null;
  const legs = it.legSeconds;

  return (
    <ol className="timeline">
      <li className="tl-item">
        <span className="tl-dot tl-origin" />
        <div>
          <strong>{originLabel}</strong>
          <div className="muted small">{duration(legs[0])} drive</div>
        </div>
      </li>
      {it.stops.map((s, i) => (
        <li className="tl-item" key={s.key}>
          {visited.includes(s.place.id)
            ? <span className="tl-dot tl-done" aria-label="Stopped here">✓</span>
            : <span className="tl-dot tl-stop">{i + 1}</span>}
          <div>
            <strong>{s.place.name}</strong>
            <span className="tag">{s.label}</span>
            {s.priority === 'prefer' && <span className="tag tag-soft">optional</span>}
            <div className="muted small">
              Arrive {time(s.arriveAt)} · stop {s.dwellMinutes} min
              {s.openStatus === 'unknown' && ' · hours not listed'}
            </div>
            <div className="muted small">{duration(legs[i + 1])} drive</div>
          </div>
        </li>
      ))}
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
