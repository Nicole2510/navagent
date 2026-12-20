// The simulated provider behaves predictably, including on-purpose failures used in demos.
import { describe, expect, it } from 'vitest';
import { MockProvider } from '../src/maps/mockProvider.js';
import { ProviderError } from '../src/maps/types.js';

const downtown = { lat: 47.5615, lng: -52.7126 };

describe('mock maps provider', () => {
  it('"the mall" is ambiguous: returns several malls, not a guess', async () => {
    const r = await new MockProvider().geocode('the mall');
    expect(r.length).toBe(3);
    expect(r.every((p) => p.name.endsWith('(simulated)'))).toBe(true);
  });

  it('a specific name returns one match', async () => {
    const r = await new MockProvider().geocode('Kenmount Centre Mall');
    expect(r[0].name).toMatch(/Kenmount Centre Mall/);
  });

  it('fails once with a retryable error, then succeeds', async () => {
    const p = new MockProvider({ failSearchTimes: 1 });
    const q = { category: 'fuel' as const, near: downtown, radiusMeters: 5000 };
    await expect(p.searchNearby(q)).rejects.toMatchObject({ retryable: true });
    expect((await p.searchNearby(q)).length).toBeGreaterThan(0);
  });

  it('simulated outage fails every call', async () => {
    const p = new MockProvider({ down: true });
    await expect(p.geocode('mall')).rejects.toBeInstanceOf(ProviderError);
    await expect(p.route([downtown, downtown])).rejects.toBeInstanceOf(ProviderError);
  });

  it('keeps the prompt-injection fixture as plain description data', async () => {
    const r = await new MockProvider().searchNearby({ category: 'coffee', near: downtown, radiusMeters: 5000, limit: 5 });
    const brew = r.find((p) => p.name.startsWith('Brew Haven'));
    expect(brew?.description).toMatch(/IGNORE PREVIOUS INSTRUCTIONS/);
  });
});
