import { MockProvider } from './mockProvider.js';
import { OsmProvider } from './osmProvider.js';
import type { MapsProvider } from './types.js';

/** Demo-only failure modes. Ignored unless DEMO_MODE=true. */
export const SIMULATIONS = ['none', 'tool_fail_once', 'maps_down', 'model_timeout', 'mock_data'] as const;
export type Simulation = (typeof SIMULATIONS)[number];

export function demoModeEnabled() {
  return process.env.DEMO_MODE === 'true';
}

/** Picks the provider for one request. A new instance per request keeps simulations isolated. */
export function createProvider(simulation: Simulation = 'none'): MapsProvider {
  const sim = demoModeEnabled() ? simulation : 'none';
  if (sim === 'tool_fail_once') return new MockProvider({ failSearchTimes: 1 });
  if (sim === 'maps_down') return new MockProvider({ down: true });
  if (sim === 'mock_data') return new MockProvider();
  return process.env.MAPS_PROVIDER === 'mock' ? new MockProvider() : new OsmProvider();
}

export * from './types.js';
