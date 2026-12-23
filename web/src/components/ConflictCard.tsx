// Shown when no plan meets every request: the solver's reasons, then its alternatives to pick from.
// Picking one applies it directly (no AI): its stops are kept, and "arrive late" drops the deadline.
import type { BuiltPlan } from '../lib/types';
import type { StopChoice } from './StopEditor';

interface Props {
  plan: BuiltPlan;
  busy: boolean;
  onPick: (stops: StopChoice[], dropDeadline: boolean) => void;
}

type Alternative = BuiltPlan['alternatives'][number];

// The stops of an alternative, and whether choosing it means accepting a late arrival
function choiceOf(alt: Alternative): [StopChoice[], boolean] {
  return [alt.itinerary.stops.map((s) => ({ category: s.category as StopChoice['category'], priority: s.priority })), alt.itinerary.meetsDeadline === false];
}

export default function ConflictCard({ plan, busy, onPick }: Props) {
  return (
    <section className="conflict">
      <div className="conflict-head">Can't fit everything you asked for</div>
      <ul className="conflict-reasons">
        {plan.explanation.map((line) => <li key={line}>{line}</li>)}
        {plan.dropped.map((d) => <li key={d.label}>{d.label}: {d.reason}</li>)}
      </ul>
      {plan.alternatives.length > 0 && (
        <>
          <div className="small muted">Choose one instead:</div>
          <ul className="option-list">
            {plan.alternatives.map((alt) => (
              <li key={alt.label}>
                <button className="option" disabled={busy} onClick={() => onPick(...choiceOf(alt))}>
                  <strong>{alt.label}</strong>
                  <span className="small muted">
                    {alt.itinerary.stops.length === 0 ? 'No stops' : alt.itinerary.stops.map((s) => s.place.name).join(' → ')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
