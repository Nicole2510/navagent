// "How the AI planned this": every model call, tool call and guard decision from the server's trace.
import type { PlanResponse } from '../lib/types';

interface Props {
  response: PlanResponse;
}

const ICON = { model: '🧠', tool: '🔧', guard: '🛡' };

// Milliseconds as "850 ms" or "1.9 s"
function ms(n: number): string {
  return n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`;
}

export default function AgentTrace({ response }: Props) {
  const { trace, usage, model, promptVersion } = response;
  // A manual (no-AI) plan has no trace; say so rather than hiding the panel
  if (promptVersion === 'manual') {
    return <p className="small muted trace-note">Planned without the AI (manual fallback).</p>;
  }
  if (promptVersion === 'edit') {
    return <p className="small muted trace-note">Stops edited by you: re-planned by the solver, no AI used.</p>;
  }
  const totalMs = trace.reduce((sum, t) => sum + t.latencyMs, 0);
  return (
    <details className="trace">
      <summary>
        How the AI planned this <span className="small muted">· {trace.length} steps · {ms(totalMs)}</span>
      </summary>
      <div className="small muted trace-meta">
        {model} · prompt {promptVersion} · {usage.inputTokens.toLocaleString()} in / {usage.outputTokens.toLocaleString()} out tokens
      </div>
      <ol className="trace-list">
        {trace.map((t, i) => (
          <li key={i} className={t.ok ? '' : 'trace-fail'}>
            <span aria-hidden>{ICON[t.kind]}</span>
            <span className="trace-body">
              <strong>{t.kind === 'model' ? 'model' : t.name}</strong>
              {t.detail && <span className="muted"> {t.detail}</span>}
              <span className="small muted">
                {' '}· {t.ok ? '✓' : '✗'} {ms(t.latencyMs)}
                {t.attempts && t.attempts > 1 && ` · ${t.attempts} attempts`}
                {t.kind === 'model' && t.inputTokens !== undefined && ` · ${t.inputTokens}/${t.outputTokens ?? 0} tokens`}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}
