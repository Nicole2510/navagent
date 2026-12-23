// "You've arrived" pop-up at the end of the simulated drive: a trip summary with a short burst of sparkles.
// Accessible: it is a labelled dialog, focus moves to "Done", Esc closes it, and the sparkles are skipped
// when the system asks for reduced motion (see styles.css).
import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import type { ArrivalSummary } from '../hooks/useSimulatedDrive';

interface Props {
  summary: ArrivalSummary;
  onClose: () => void;
}

const COLORS = ['#2b3a9f', '#4f5fd6', '#f2b705', '#e8453c', '#34a853', '#ffffff'];
const PIECES = 40;

export default function ArrivalModal({ summary, onClose }: Props) {
  const done = useRef<HTMLButtonElement>(null);

  // Random start position, colour, timing and spin for each sparkle; made once so they don't jump on re-render
  const sparkles = useMemo(
    () => Array.from({ length: PIECES }, (_, i) => ({
      left: `${Math.random() * 100}%`,
      background: COLORS[i % COLORS.length],
      animationDelay: `${Math.random() * 0.6}s`,
      animationDuration: `${1.8 + Math.random() * 1.4}s`,
      '--drift': `${(Math.random() - 0.5) * 160}px`,
      '--spin': `${(Math.random() > 0.5 ? 1 : -1) * (360 + Math.random() * 360)}deg`,
    }) as CSSProperties),
    [],
  );

  // Focus "Done" when the pop-up opens; Esc closes it
  useEffect(() => {
    done.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="arrival-backdrop" onClick={onClose}>
      <div className="sparkles" aria-hidden>
        {sparkles.map((style, i) => <span key={i} className="sparkle" style={style} />)}
      </div>
      <div
        className="arrival-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="arrival-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="arrival-icon" aria-hidden>🏁</div>
        <h2 id="arrival-title">You've arrived!</h2>
        <p className="arrival-dest">{summary.destination}</p>
        <ul className="arrival-facts">
          <li><span>Drive time</span><strong>{summary.driveMinutes} min</strong></li>
          <li>
            <span>Stops made</span>
            <strong>{summary.stopsMade.length ? summary.stopsMade.map((s) => `✓ ${s}`).join(', ') : 'None'}</strong>
          </li>
          <li>
            <span>Rerouted</span>
            <strong>{summary.reroutes === 0 ? 'No' : `${summary.reroutes}× after going off route`}</strong>
          </li>
        </ul>
        <p className="small muted">Simulated drive: no real GPS or traffic was used.</p>
        <button ref={done} className="btn-primary" onClick={onClose}>Done</button>
      </div>
    </div>
  );
}
