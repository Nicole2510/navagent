// Controls and live log for the simulated drive.
import type { DriveEvent } from '../hooks/useSimulatedDrive';

interface Props {
  running: boolean;
  pausedAt: string | null;
  rerouting: boolean;
  log: DriveEvent[];
  voice: boolean;
  voiceSupported: boolean;
  onStart: () => void;
  onStop: () => void;
  onResume: () => void;
  onToggleVoice: () => void;
}

export default function DrivePanel({ running, pausedAt, rerouting, log, voice, voiceSupported, onStart, onStop, onResume, onToggleVoice }: Props) {
  return (
    <section className="drive">
      <div className="drive-head">
        <div>
          <strong>Live rerouting</strong>
          <div className="small muted">Simulated GPS: drives the route, stops at each stop, takes one wrong turn, then reroutes.</div>
        </div>
        <div className="drive-actions">
          {voiceSupported && (
            <button
              className="voice-toggle"
              onClick={onToggleVoice}
              aria-pressed={voice}
              aria-label={voice ? 'Voice on: turn off spoken directions' : 'Voice off: turn on spoken directions'}
              title={voice ? 'Voice on' : 'Voice off'}
            >
              {voice ? '🔊' : '🔇'}
            </button>
          )}
          {running
            ? <button className="btn-secondary" onClick={onStop}>Stop</button>
            : <button className="btn-secondary" onClick={onStart}>{log.length ? 'Drive again' : 'Simulate drive'}</button>}
        </div>
      </div>
      {rerouting && (
        <div className="drive-rerouting" role="status">
          <span className="spinner" aria-hidden />
          <span><strong>Rerouting…</strong> finding a new route from here</span>
        </div>
      )}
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
