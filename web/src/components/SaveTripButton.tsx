// "Confirm & save": the user's explicit confirmation. The AI can never save a trip on its own.
import { useState } from 'react';
import { api, ApiError } from '../lib/api';

interface Props {
  sessionId: string;
  planId: string;
  onSaved: () => void;
}

export default function SaveTripButton({ sessionId, planId, onSaved }: Props) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<string | null>(null);

  // Saves the server's copy of this plan; retrying is safe because the plan id is the Idempotency-Key
  async function save() {
    setState('saving');
    setError(null);
    try {
      await api.saveTrip(sessionId, planId);
      setState('saved');
      onSaved();
    } catch (err) {
      setState('idle');
      setError(err instanceof ApiError ? err.message : 'Could not save the trip.');
    }
  }

  return (
    <div className="save-trip">
      <button className="btn-primary" disabled={state !== 'idle'} onClick={save}>
        {state === 'saved' ? '✓ Trip saved' : state === 'saving' ? 'Saving…' : 'Confirm & save trip'}
      </button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
