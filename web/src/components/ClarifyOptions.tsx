// The agent's clarifying question with one card per verified place. The user picks by place ID, never by free text.
import type { PlaceCard } from '../lib/types';

interface Props {
  question: string;
  options: PlaceCard[];
  busy: boolean;
  onChoose: (placeId: string) => void;
}

const WHEELCHAIR_LABEL = { yes: '♿ Accessible', limited: '♿ Limited access', no: 'Not wheelchair accessible', unknown: null };

export default function ClarifyOptions({ question, options, busy, onChoose }: Props) {
  return (
    <section className="card-block">
      <p className="question">{question}</p>
      <ul className="option-list">
        {options.map((o, i) => (
          <li key={o.placeId}>
            <button className="option option-lettered" disabled={busy} onClick={() => onChoose(o.placeId)}>
              {/* Same letter as the red pin on the map */}
              <span className="option-letter">{String.fromCharCode(65 + i)}</span>
              <span className="option-text">
                <strong>{o.name}</strong>
                <span className="small muted">{o.address}</span>
                <span className="small muted">
                  {o.distanceKm !== null && `${o.distanceKm.toFixed(1)} km away`}
                  {o.wheelchair && WHEELCHAIR_LABEL[o.wheelchair] && ` · ${WHEELCHAIR_LABEL[o.wheelchair]}`}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
