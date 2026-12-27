// Short place ids for the model (fewer output tokens) and the hard per-request time budget.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_TIMEOUT_MS, type ChatModel, type ModelTurn } from '../src/ai/modelAdapter.js';
import { startPlanning, TOTAL_BUDGET_MS } from '../src/ai/orchestrator.js';
import { aliasForModel, realFromModel } from '../src/ai/placeAliases.js';
import { createSession } from '../src/ai/session.js';
import { MOCK_PLACES, MockProvider } from '../src/maps/mockProvider.js';

const now = new Date('2026-12-20T18:45:00Z');
const mun = MOCK_PLACES.find((p) => p.id === 'mock:mun')!;
const newSession = () => createSession('test-user', mun.location, 'Current location', 'America/St_Johns');

// One model turn with the given tool calls
function turn(calls: { name: string; args: unknown }[], n: number): ModelTurn {
  const toolCalls = calls.map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, argumentsJson: JSON.stringify(c.args) }));
  return {
    toolCalls, text: null, usage: { inputTokens: 100, outputTokens: 10 }, latencyMs: 1,
    assistantMessage: { role: 'assistant', content: null, tool_calls: toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.argumentsJson } })) },
  };
}

// The newest tool result the model was sent
const lastToolResult = (messages: unknown[]) => JSON.parse((messages.filter((m: any) => m.role === 'tool').at(-1) as any).content);

afterEach(() => vi.useRealTimers());

describe('short place ids for the model', () => {
  it('replaces whole known ids only, and turns aliases back into real ids', () => {
    const s = newSession();
    for (const id of ['osm:node/12', 'osm:node/123']) s.knownPlaces.set(id, { ...mun, id });
    const out = aliasForModel(s, JSON.stringify({ a: 'osm:node/12', b: ['osm:node/123'], c: 'osm:node/1234' }));
    expect(JSON.parse(out)).toEqual({ a: 'P1', b: ['P2'], c: 'osm:node/1234' }); // an unknown longer id is left alone
    expect(JSON.parse(realFromModel(s, JSON.stringify({ ids: ['P2', 'P1'], x: 'P99' })))).toEqual({ ids: ['osm:node/123', 'osm:node/12'], x: 'P99' });
    expect(realFromModel(s, 'not json')).toBe('not json'); // validation reports bad JSON, as before
  });

  it('the model only ever sees aliases, and a plan made from aliases uses the real places', async () => {
    const seen: string[] = [];
    let n = 0;
    // A model that can only work with what it was shown
    const model: ChatModel = {
      name: 'alias-reader',
      async complete({ messages }) {
        seen.push(...messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content));
        n++;
        if (n === 1) return turn([{ name: 'geocode_place', args: { query: 'Kenmount Centre Mall' } }], n);
        if (n === 2) {
          const dest = lastToolResult(messages).matches[0].place_id;
          return turn([{ name: 'search_nearby_places', args: { category: 'fuel', near: 'along_route', destination_place_id: dest } }], n);
        }
        const dest = JSON.parse(seen[0]).matches[0].place_id;
        const fuel = lastToolResult(messages).places.map((p: any) => p.place_id);
        return turn([{
          name: 'propose_plan',
          args: {
            destination_place_id: dest,
            stops: [{ label: 'Fuel', category: 'fuel', priority: 'must', place_ids: fuel, dwell_minutes: null, requires_wheelchair_access: false }],
            keep_order: false, deadline: { kind: 'none', clock_time: null, minutes: null }, max_detour_minutes: null, objective: 'fastest',
          },
        }], n);
      },
    };
    const r = await startPlanning(newSession(), 'Kenmount Centre Mall, stop for gas', { model, provider: new MockProvider(), now: () => now });
    expect(r.state).toBe('proposal');
    expect(seen.join(' ')).not.toMatch(/mock:/); // no real id reached the model
    expect(seen.join(' ')).toMatch(/"P\d+"/);
    if (r.state === 'proposal') {
      expect(r.plan.destination.id).toBe('mock:mall-kenmount'); // the server works with real ids
      expect(r.plan.itinerary?.stops[0].place.id).toMatch(/^mock:fuel-/);
    }
  });
});

describe('time budget', () => {
  it('a model call only gets the time left in the budget, and the request stops before running over', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const timeouts: number[] = [];
    let n = 0;
    // Each call "takes" 20 s of the 25 s budget
    const slow: ChatModel = {
      name: 'slow',
      async complete({ timeoutMs }) {
        timeouts.push(timeoutMs ?? -1);
        vi.setSystemTime(Date.now() + 20_000);
        return turn([{ name: 'geocode_place', args: { query: 'Kenmount Centre Mall' } }], ++n);
      },
    };
    const r = await startPlanning(newSession(), 'Kenmount Centre Mall', { model: slow, provider: new MockProvider(), now: () => now });
    expect(timeouts[0]).toBe(MODEL_TIMEOUT_MS); // a full 10 s at the start
    expect(timeouts[1]).toBeLessThanOrEqual(TOTAL_BUDGET_MS - 20_000); // only what's left after that
    expect(r.state).toBe('fallback');
    if (r.state === 'fallback') expect(r.reason).toBe('time_budget_exceeded');
  });
});
