// Shapes of the API's JSON responses. Dates arrive as ISO strings.
export type LatLng = { lat: number; lng: number };

export interface Place {
  id: string;
  name: string;
  address: string;
  location: LatLng;
  categories: string[];
  wheelchair: 'yes' | 'limited' | 'no' | 'unknown';
  openingHours: string | null;
  description: string | null; // untrusted provider text: only ever rendered as plain text
  source: 'osm' | 'mock' | 'google';
}

export interface PlannedStop {
  key: string;
  label: string;
  category: string;
  priority: 'must' | 'prefer';
  place: Place;
  arriveAt: string;
  departAt: string;
  dwellMinutes: number;
  detourMinutes: number;
  openStatus: 'open' | 'closed' | 'unknown';
}

export interface Itinerary {
  stops: PlannedStop[];
  arriveAt: string;
  driveSeconds: number;
  dwellSeconds: number;
  legSeconds: number[];
  meetsDeadline: boolean | null; // null = no deadline
  slackMinutes: number | null; // minutes to spare; negative = late
  warnings: string[];
}

export interface RouteResult {
  distanceMeters: number;
  durationSeconds: number;
  legs: { distanceMeters: number; durationSeconds: number }[];
  polyline: LatLng[];
  trafficAware: boolean;
  source: 'osm' | 'mock' | 'google';
}

export interface BuiltPlan {
  id: string;
  status: 'ok' | 'ok_dropped_preferences' | 'infeasible';
  destination: Place;
  itinerary: Itinerary | null;
  route: RouteResult | null;
  etaRange: { earliest: string; latest: string; method: string } | null;
  deadline: string | null;
  explanation: string[];
  dropped: { label: string; reason: string }[];
  alternatives: { label: string; itinerary: Itinerary }[];
  dataSource: string;
  args: { stops: RequestedStop[] }; // the stops that were asked for (the solver may drop optional ones)
  stopOptions: Partial<Record<StopCategory, StopOption[]>>; // every verified place per stop type, to pick from
}

// A verified place the user can pick for a stop
export interface StopOption {
  placeId: string;
  name: string;
  address: string;
}

export type StopCategory = 'fuel' | 'ev_charging' | 'coffee' | 'pharmacy' | 'grocery' | 'restaurant' | 'atm' | 'mall';

// A stop as requested, before the solver picks a place for it
export interface RequestedStop {
  label: string;
  category: StopCategory;
  priority: 'must' | 'prefer';
  place_ids: string[]; // one id means the user picked that exact place
}

export interface TraceStep {
  step: number;
  kind: 'model' | 'tool' | 'guard';
  name: string;
  ok: boolean;
  detail?: string;
  attempts?: number;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface PlaceCard {
  placeId: string;
  name: string;
  address: string;
  location: LatLng;
  distanceKm: number | null;
  wheelchair?: Place['wheelchair'];
  openingHours?: string | null;
  description?: string | null;
  source: Place['source'];
}

interface ResponseBase {
  sessionId: string;
  trace: TraceStep[];
  promptVersion: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
}

export type PlanResponse = ResponseBase & (
  | { state: 'clarify'; question: string; options: PlaceCard[]; checkpointId?: string }
  | { state: 'proposal'; plan: BuiltPlan }
  | { state: 'fallback'; reason: string; message: string; preservedText: string }
);

export interface AppConfig {
  mapsProvider: string;
  model: string;
  demoMode: boolean;
  storage: string;
  simulations: string[];
}

// A trip the user confirmed and saved (from Postgres). The start's coordinates are never stored
export interface SavedTrip {
  id: string;
  planId: string;
  requestText: string;
  originLabel: string;
  status: 'ok' | 'ok_dropped_preferences';
  destination: { placeId: string; name: string; address: string; location: LatLng };
  arriveAt: string;
  deadline: string | null;
  driveSeconds: number;
  dwellSeconds: number;
  distanceMeters: number | null;
  dataSource: string;
  createdAt: string;
  stops: { seq: number; placeId: string; name: string; category: string; priority: 'must' | 'prefer'; location: LatLng; arriveAt: string; dwellMinutes: number }[];
}
