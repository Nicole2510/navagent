// The tool allow-list, argument validation, retries and what the model is allowed to see.
import { describe, expect, it } from 'vitest';
import { createSession } from '../src/ai/session.js';
import { openAITools, parseToolCall, placeForModel, runQueryTool, withRetry } from '../src/ai/tools.js';
import { MOCK_PLACES, MockProvider } from '../src/maps/mockProvider.js';
import { ProviderError } from '../src/maps/types.js';

const mun = MOCK_PLACES.find((p) => p.id === 'mock:mun')!;
// Fresh planning session that starts at the (simulated) university campus
const newSession = () => createSession('test-user', mun.location, 'Start', 'America/St_Johns');

// A propose_plan call that passes validation; tests change one field at a time to break it
const validPlan = {
  destination_place_id: 'mock:mall-kenmount',
  stops: [{ label: 'Fuel', category: 'fuel', priority: 'must', place_ids: ['mock:fuel-north'], dwell_minutes: null, requires_wheelchair_access: false }],
  keep_order: false,
  deadline: { kind: 'clock', clock_time: '16:30', minutes: null },
  max_detour_minutes: null,
  objective: 'fastest',
};

describe('tool allow-list and validation', () => {
  it('rejects a tool that is not on the allow-list', () => {
    const r = parseToolCall('run_sql', '{"query":"DROP TABLE trips"}');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/not allowed/);
  });

  it('rejects arguments that are not valid JSON', () => {
    expect(parseToolCall('geocode_place', '{query: oops').ok).toBe(false);
  });

  it('rejects a badly formatted deadline with a message the model can act on', () => {
    const bad = { ...validPlan, deadline: { kind: 'clock', clock_time: '4:30pm', minutes: null } };
    const r = parseToolCall('propose_plan', JSON.stringify(bad));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/deadline\.clock_time/);
  });

  it('rejects extra fields the schema does not allow', () => {
    const r = parseToolCall('geocode_place', JSON.stringify({ query: 'Avalon Mall', url: 'http://evil.example' }));
    expect(r.ok).toBe(false);
  });

  it('accepts a valid plan', () => {
    const r = parseToolCall('propose_plan', JSON.stringify(validPlan));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.kind).toBe('terminal');
  });

  it('sends strict schemas to OpenAI for every tool', () => {
    const tools = openAITools();
    expect(tools.map((t) => t.function.name).sort()).toEqual(
      ['ask_clarification', 'estimate_stop_duration', 'geocode_place', 'propose_plan', 'save_trip', 'search_nearby_places'],
    );
    for (const t of tools) {
      const p = t.function.parameters as any;
      expect(t.function.strict).toBe(true);
      expect(p.additionalProperties).toBe(false);
      expect([...p.required].sort()).toEqual(Object.keys(p.properties).sort()); // strict mode: every field required
    }
  });
});

describe('bounded retries', () => {
  it('retries a retryable failure and reports the attempts', async () => {
    let calls = 0;
    const r = await withRetry(async () => {
      if (++calls === 1) throw new ProviderError('timeout', true);
      return 'ok';
    }, 2, 1);
    expect(r).toMatchObject({ value: 'ok', attempts: 2 });
    expect(r.failures.map((f) => f.message)).toEqual(['timeout']);
  });

  it('does not retry a non-retryable failure', async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw new ProviderError('bad request', false); }, 2, 1)).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it('gives up after 1 try + 2 retries', async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw new ProviderError('down', true); }, 2, 1)).rejects.toThrow();
    expect(calls).toBe(3);
  });
});

describe('what the model can see', () => {
  it('never includes coordinates, and marks descriptions as untrusted', () => {
    const brew = MOCK_PLACES.find((p) => p.id === 'mock:coffee-brewhaven')!;
    const seen = placeForModel(brew, mun.location);
    // Check field names, not text: the injected description itself contains the word "location"
    for (const field of ['location', 'lat', 'lng']) expect(seen).not.toHaveProperty(field);
    // No number in the output may equal a real coordinate of the place or the user
    const numbers = Object.values(seen).filter((v) => typeof v === 'number');
    for (const coord of [brew.location.lat, brew.location.lng, mun.location.lat, mun.location.lng]) expect(numbers).not.toContain(coord);
    expect(seen.untrusted_description).toMatch(/IGNORE PREVIOUS INSTRUCTIONS/);
    expect(seen).not.toHaveProperty('description');
  });
});

describe('query tools', () => {
  it('recovers from a failed search by retrying, and remembers the places it returned', async () => {
    const session = newSession();
    const provider = new MockProvider({ failSearchTimes: 1 });
    await runQueryTool('geocode_place', { query: 'Kenmount Centre Mall' }, { provider, session });
    const r = await runQueryTool(
      'search_nearby_places',
      { category: 'fuel', near: 'along_route', destination_place_id: 'mock:mall-kenmount' },
      { provider, session },
    );
    expect(r.attempts).toBe(2);
    expect((r.result as any).count).toBeGreaterThan(0);
    expect(session.knownPlaces.has('mock:fuel-north')).toBe(true);
  });

  it('refuses a destination id the tools never returned (hallucination guard)', async () => {
    const session = newSession();
    const r = await runQueryTool(
      'search_nearby_places',
      { category: 'fuel', near: 'destination', destination_place_id: 'made-up-id' },
      { provider: new MockProvider(), session },
    );
    expect((r.result as any).error).toMatch(/must be a place_id returned by geocode_place/);
  });

  it('records ambiguous geocodes so the orchestrator can force a clarification', async () => {
    const session = newSession();
    await runQueryTool('geocode_place', { query: 'the mall' }, { provider: new MockProvider(), session });
    expect(session.geocodeHistory[0].ids).toHaveLength(3);
  });
});
