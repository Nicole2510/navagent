// Summary card for a planned route: total time, distance, arrival range and deadline status.
import { distance, duration, time } from '../lib/format';
import type { BuiltPlan } from '../lib/types';

// Hands the plan from the server to the summary card. 
interface Props {
  plan: BuiltPlan;
}

export default function RouteSummary({ plan }: Props) {
  
  if (!plan.itinerary) {
    return <div className="summary"><div className="summary-sub">No route fits all your requests. See the options below.</div></div>;
  }
  const totalTime = duration(plan.itinerary.driveSeconds + plan.itinerary.dwellSeconds);
  // 2. Distance: distance(plan.route.distanceMeters)
  const totalDistance = plan.route ? distance(plan.route.distanceMeters) : '';
  // 3. Arrival range: time(plan.etaRange.earliest) + '–' + time(plan.etaRange.latest)
  const arrivalRange = plan.etaRange ? time(plan.etaRange.earliest) + '–' + time(plan.etaRange.latest) : '';
  // 4. Deadline badge, from plan.itinerary.meetsDeadline:
  //      true  -> "On time" (green), plus "Meets your <time(plan.deadline)> deadline."
  //      false -> "Late by N min" (red), N = -plan.itinerary.slackMinutes
  //      null  -> no badge (the user gave no deadline)
  const deadlineBadge = plan.itinerary.meetsDeadline === true ? (
    <div className="summary-row">
        <span className="badge-ok">On time</span>
        {plan.deadline && <span className="small muted">Meets your {time(plan.deadline)} deadline.</span>}
      </div>
    ) : plan.itinerary.meetsDeadline === false ? (   
      <div className="summary-row">
        <span className="badge-late">Late by {Math.ceil(-(plan.itinerary.slackMinutes ?? 0))} min</span>
        {plan.deadline && <span className="small muted">Deadline: {time(plan.deadline)}</span>}
      </div>
  ) : null;

  /// 5. The honesty note in small grey text
  const etaNote = plan.etaRange ? plan.etaRange.method : '';

  return (
    <div className="summary">
      <div className="summary-big">{totalTime}</div>
      <div className="summary-sub">
        {totalDistance && `${totalDistance} · `}arrive {arrivalRange || time(plan.itinerary.arriveAt)}
      </div>
      {deadlineBadge}
      {etaNote && <div className="summary-note">{etaNote}</div>}
    </div>
  );
}
