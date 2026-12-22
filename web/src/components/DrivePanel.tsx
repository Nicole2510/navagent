// Controls and live log for the simulated drive.
import type { DriveEvent } from '../hooks/useSimulatedDrive';

interface Props {
  running: boolean;
  pausedAt: string | null;
  log: DriveEvent[];
  onStart: () => void;
  onStop: () => void;
  onResume: () => void;
}

export default function DrivePanel({ running, pausedAt, log, onStart, onStop, onResume }: Props) {
  return (
    <section className="drive">
      <div className="drive-head">
        <div>
          <strong>Live rerouting</strong>
          <div className="small muted">Simulated GPS: drives the route, stops at each stop, takes one wrong turn, then reroutes.</div>
        </div>
        {running
          ? <button className="btn-secondary" onClick={onStop}>Stop</button>
          : <button className="btn-secondary" onClick={onStart}>{log.length ? 'Drive again' : 'Simulate drive'}</button>}
      </div>
      {pausedAt && (
        <div className="drive-paused">
          <span>Stopped at <strong>{pausedAt}</strong></span>
          <button className="btn-primary" onClick={onResume}>Continue driving</button>
        </div>
      )}
      {log.length > 0 && (
        <ol className="drive-log">
          {log.map((e, i) => <li key={i} className={`tone-${e.tone}`}>{e.text}</li>)}
        </ol>
      )}
    </section>
  );
}
