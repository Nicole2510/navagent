// Demo failures run on the real provider: the wrapper only injects the chosen fault and passes everything else through.
import { afterEach, describe, expect, it } from 'vitest';
import { FaultInjectingProvider } from '../src/maps/faultInjection.js';
import { createProvider } from '../src/maps/index.js';
import { MOCK_PLACES, MockProvider } from '../src/maps/mockProvider.js';
import { ProviderError } from '../src/maps/types.js';

const near = MOCK_PLACES[0].location;
const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
});

describe('fault injection around a real provider', () => {
  it('fails the first search once (retryable), then returns the real provider\'s results', async () => {
    const inner = new MockProvider(); // stands in for the real provider: no network in tests
    const p = new FaultInjectingProvider(inner, { failSearchTimes: 1 });
    const q = { category: 'fuel' as const, near, radiusMeters: 8000, limit: 5 };
    await expect(p.searchNearby(q)).rejects.toMatchObject({ retryable: true });
    expect(await p.searchNearby(q)).toEqual(await inner.searchNearby(q));
    expect(p.label).toBe(inner.label); // the UI shows the real data source
  });

  it('an outage fails every call without contacting the real provider', async () => {
    const p = new FaultInjectingProvider(new MockProvider(), { down: true });
    await expect(p.geocode('mall', null)).rejects.toBeInstanceOf(ProviderError);
    await expect(p.matrix([near, near])).rejects.toBeInstanceOf(ProviderError);
    await expect(p.route([near, near])).rejects.toBeInstanceOf(ProviderError);
  });

  it('in demo mode, the failure scenarios wrap the configured real provider (OpenStreetMap), not sample data', () => {
    process.env.DEMO_MODE = 'true';
    delete process.env.MAPS_PROVIDER;
    expect(createProvider('tool_fail_once').label).toMatch(/OpenStreetMap/);
    expect(createProvider('maps_down').label).toMatch(/OpenStreetMap/);
    expect(createProvider('mock_data').label).toMatch(/Simulated/); // the injection demo needs its planted place
  });
});
