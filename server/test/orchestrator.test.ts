// The agent loop, driven by a scripted fake model so every test controls exactly what "the AI" does.
import { describe, expect, it } from 'vitest';
import { ModelError, SimulatedTimeoutModel, type ChatModel, type ModelTurn } from '../src/ai/modelAdapter.js';
import { continuePlanning, startPlanning, type PlannerDeps } from '../src/ai/orchestrator.js';
import { createSession } from '../src/ai/session.js';
import { MOCK_PLACES, MockProvider } from '../src/maps/mockProvider.js';

type ScriptedCall = { name: string; args: unknown };

// Plays back a fixed list of turns; each turn is the tool calls "the AI" makes
class ScriptedModel implements ChatModel {
  readonly name = 'scripted';
  private turn = 0;
  private callCount = 0;
  constructor(private turns: ScriptedCall[][]) {}

  // Returns the next scripted turn in the same shape the OpenAI adapter would
  async complete(): Promise<ModelTurn> {
    const calls = this.turns[this.turn++];
    if (!calls) throw new ModelError('script ran out of turns', 'model_bad_output');
    const toolCalls = calls.map((c) => ({ id: `call_${++this.callCount}`, name: c.name, argumentsJson: JSON.stringify(c.args) }));
    return {
      toolCalls,
      text: null,
      usage: { inputTokens: 100, outputTokens: 10 },
      latencyMs: 1,
      assistantMessage: {
        role: 'assistant',
        content: null,
        tool_calls: toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.argumentsJson } })),
      },
    };
  }
}

const now = new Date('2026-12-20T18:45:00Z'); // Sunday 3:15 PM in St. John's
const mun = MOCK_PLACES.find((p) => p.id === 'mock:mun')!;
const newSession = () => createSession('test-user', mun.location, 'Current location', 'America/St_Johns');
const deps = (model: ChatModel, provider = new MockProvider()): PlannerDeps => ({ model, provider, now: () => now });

// Reusable scripted calls
const geocodeKenmount = { name: 'geocode_place', args: { query: 'Kenmount Centre Mall' } };
const searchFuel = { name: 'search_nearby_places', args: { category: 'fuel', near: 'along_route', destination_place_id: 'mock:mall-kenmount' } };

// A propose_plan call to `destination` with an optional fuel stop; `clock` is the deadline time
function propose(destination = 'mock:mall-kenmount', withFuel = true, clock: string | null = '16:30'): ScriptedCall {
  return {
    name: 'propose_plan',
    args: {
      destination_place_id: destination,
      stops: withFuel
        ? [{ label: 'Fuel', category: 'fuel', priority: 'must', place_ids: ['mock:fuel-north', 'mock:fuel-kenmount'], dwell_minutes: null, requires_wheelchair_access: false }]
        : [],
      keep_order: false,
      deadline: clock ? { kind: 'clock', clock_time: clock, minutes: null } : { kind: 'none', clock_time: null, minutes: null },
      max_detour_minutes: null,
      objective: 'fastest',
    },
  };
}

const request = 'Take me to Kenmount Centre Mall, stop for gas, arrive before 4:30 pm';

describe('agent loop', () => {
  it('multi-step plan: geocode -> search fuel -> propose -> proposal', async () => {
    const model = new ScriptedModel([[geocodeKenmount], [searchFuel], [propose()]]);
    const r = await startPlanning(newSession(), request, deps(model));
    expect(r.state).toBe('proposal');
    if (r.state === 'proposal') expect(r.plan.status).toBe('ok');
    const tools = r.trace.filter((t) => t.kind === 'tool').map((t) => t.name);
    expect(tools).toEqual(['geocode_place', 'search_nearby_places', 'propose_plan']);
    expect(r.usage.inputTokens).toBe(300);
  });

  it('failed-tool recovery: the search fails once, the retry succeeds, and the trace shows it', async () => {
    const model = new ScriptedModel([[geocodeKenmount], [searchFuel], [propose()]]);
    const r = await startPlanning(newSession(), request, deps(model, new MockProvider({ failSearchTimes: 1 })));
    expect(r.state).toBe('proposal');
    expect(r.trace.find((t) => t.name === 'search_nearby_places')?.attempts).toBe(2);
  });

  it('bad arguments ("4:30pm") go back to the model, which fixes them next turn', async () => {
    const bad = propose('mock:mall-kenmount', false, null);
    (bad.args as any).deadline = { kind: 'clock', clock_time: '4:30pm', minutes: null };
    const model = new ScriptedModel([[geocodeKenmount], [bad], [propose('mock:mall-kenmount', false)]]);
    const r = await startPlanning(newSession(), request, deps(model));
    expect(r.state).toBe('proposal');
    expect(r.trace.some((t) => t.kind === 'guard' && !t.ok && /clock_time/.test(t.detail ?? ''))).toBe(true);
  });

  it('a made-up place_id is rejected, and the model corrects it', async () => {
    const model = new ScriptedModel([[geocodeKenmount], [propose('osm:node/999', false)], [propose('mock:mall-kenmount', false)]]);
    const r = await startPlanning(newSession(), request, deps(model));
    expect(r.state).toBe('proposal');
    expect(r.trace.some((t) => !t.ok && /Unknown place_id.*osm:node\/999/.test(t.detail ?? ''))).toBe(true);
  });

  it('"the mall": the guard forces a question; picking one resumes and finishes the plan', async () => {
    const session = newSession();
    const model = new ScriptedModel([
      [{ name: 'geocode_place', args: { query: 'the mall' } }],
      [propose('mock:mall-kenmount', false, null)], // the model guesses; the guard stops it
      [propose('mock:mall-harbour', false, null)], // after the user picks Harbourside
    ]);
    const first = await startPlanning(session, 'Take me to the mall', deps(model));
    expect(first.state).toBe('clarify');
    if (first.state === 'clarify') expect(first.options.map((o) => o.placeId)).toContain('mock:mall-harbour');
    expect(first.trace.some((t) => t.name === 'ambiguity_guard')).toBe(true);

    const second = await continuePlanning(session, { choicePlaceId: 'mock:mall-harbour' }, deps(model));
    expect(second.state).toBe('proposal');
    if (second.state === 'proposal') expect(second.plan.destination.id).toBe('mock:mall-harbour');
  });

  it('model timeout -> fallback that keeps the user\'s text', async () => {
    const r = await startPlanning(newSession(), request, deps(new SimulatedTimeoutModel(0)));
    expect(r.state).toBe('fallback');
    if (r.state === 'fallback') {
      expect(r.reason).toBe('model_timeout');
      expect(r.preservedText).toBe(request);
    }
  });

  it('maps provider down -> fallback maps_unavailable', async () => {
    const model = new ScriptedModel([[geocodeKenmount]]);
    const r = await startPlanning(newSession(), request, deps(model, new MockProvider({ down: true })));
    expect(r.state).toBe('fallback');
    if (r.state === 'fallback') expect(r.reason).toBe('maps_unavailable');
  });

  it('repeated calls to a forbidden tool ("run_sql") end in fallback model_invalid_output', async () => {
    const sql = { name: 'run_sql', args: { query: 'SELECT * FROM trips' } };
    const model = new ScriptedModel([[sql], [sql], [sql], [sql]]);
    const r = await startPlanning(newSession(), request, deps(model));
    expect(r.state).toBe('fallback');
    if (r.state === 'fallback') expect(r.reason).toBe('model_invalid_output');
    expect(r.trace.filter((t) => t.kind === 'guard' && t.name === 'run_sql')).toHaveLength(4);
  });

  it('save_trip from the model is blocked: only the user can confirm', async () => {
    const model = new ScriptedModel([[geocodeKenmount], [{ name: 'save_trip', args: { reason: 'done' } }], [propose('mock:mall-kenmount', false)]]);
    const session = newSession();
    const r = await startPlanning(session, request, deps(model));
    expect(r.state).toBe('proposal');
    expect(r.trace.some((t) => t.name === 'save_trip' && /needs user confirmation/.test(t.detail ?? ''))).toBe(true);
  });

  it('every tool call in the conversation gets a reply (OpenAI requires it)', async () => {
    const session = newSession();
    // Turn 2 asks for a plan AND another search; the search must still get a "skipped" reply
    const model = new ScriptedModel([
      [geocodeKenmount, { name: 'estimate_stop_duration', args: { category: 'fuel' } }],
      [searchFuel],
      [propose(), searchFuel],
    ]);
    await startPlanning(session, request, deps(model));
    const msgs = session.messages as any[];
    const askedIds = msgs.filter((m) => m.role === 'assistant').flatMap((m) => m.tool_calls.map((c: any) => c.id));
    const repliedIds = msgs.filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
    expect(repliedIds.sort()).toEqual(askedIds.sort());
  });
});
