// Arrive-by time in the app's style: quick chips, or a custom time in a pill field. Value is "HH:MM" or "" (none).
import { useState } from 'react';

interface Props {
  value: string;
  onChange: (hhmm: string) => void;
}

// "HH:MM" for a time some minutes from now (browser's local time, which is the time zone sent with the plan)
function inMinutes(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60_000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// "17:30" -> "5:30 PM"
function label(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

const QUICK = [
  { label: 'In 30 min', minutes: 30 },
  { label: 'In 1 hr', minutes: 60 },
  { label: 'In 2 hr', minutes: 120 },
];

export default function ArriveByPicker({ value, onChange }: Props) {
  const [custom, setCustom] = useState(false);
  return (
    <div className="arrive-by">
      <div className="small muted">Arrive by (optional)</div>
      <div className="chips chips-row">
        <button type="button" className={`chip${value === '' ? ' chip-active' : ''}`} onClick={() => { onChange(''); setCustom(false); }}>
          Any time
        </button>
        {QUICK.map((q) => (
          <button type="button" key={q.label} className="chip" onClick={() => { onChange(inMinutes(q.minutes)); setCustom(false); }}>
            {q.label}
          </button>
        ))}
        <button type="button" className={`chip${custom ? ' chip-active' : ''}`} onClick={() => setCustom(true)}>
          Custom…
        </button>
      </div>
      {custom && (
        <input className="time-pill" type="time" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Arrive by time" />
      )}
      {value && <div className="arrive-chosen">Arrive by <strong>{label(value)}</strong></div>}
    </div>
  );
}
