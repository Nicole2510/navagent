// Short place ids for the model. Map ids like "osm:node/1234567890" cost about 9 tokens each, and the model writes
// many of them (every stop candidate in propose_plan). Output tokens are the slowest part of a model call, so the
// model sees "P1", "P2"… instead, and the server translates both ways at the boundary. Inside the server only real ids
// are used, so every guard (known places, ambiguity, save blocked) works exactly as before.
import type { PlanSession } from './session.js';

interface Aliases {
  toAlias: Map<string, string>; // real id -> "P1"
  toReal: Map<string, string>; // "P1" -> real id
}

// One table per planning session; dropped automatically when the session is
const tables = new WeakMap<PlanSession, Aliases>();

function table(session: PlanSession): Aliases {
  let t = tables.get(session);
  if (!t) {
    t = { toAlias: new Map(), toReal: new Map() };
    tables.set(session, t);
  }
  return t;
}

// Gives every known place a short alias, in the order the tools found them
function ensureAliases(session: PlanSession): Aliases {
  const t = table(session);
  for (const id of session.knownPlaces.keys()) {
    if (t.toAlias.has(id)) continue;
    const alias = `P${t.toAlias.size + 1}`;
    t.toAlias.set(id, alias);
    t.toReal.set(alias, id);
  }
  return t;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Replaces real place ids with short aliases in text going to the model (a tool result).
 * @param session - The planning session whose known places get aliases.
 * @param content - The tool result as JSON text.
 * @returns The same text with every known place id replaced by its alias.
 */
export function aliasForModel(session: PlanSession, content: string): string {
  const t = ensureAliases(session);
  if (t.toAlias.size === 0) return content;
  // Longest ids first, and only whole ids, so "osm:node/12" never matches inside "osm:node/123"
  const ids = [...t.toAlias.keys()].sort((a, b) => b.length - a.length).map(escape);
  const pattern = new RegExp(`(?<![\\w:/-])(?:${ids.join('|')})(?![\\w/-])`, 'g');
  return content.replace(pattern, (id) => t.toAlias.get(id) ?? id);
}

/**
 * Turns aliases in the model's tool arguments back into real place ids.
 * An alias the server never gave out stays as it is, so the known-place guard still rejects it.
 * @param session - The planning session.
 * @param argumentsJson - The tool call's arguments as the model sent them.
 * @returns The arguments with aliases replaced; unchanged if they aren't valid JSON (validation reports that).
 */
export function realFromModel(session: PlanSession, argumentsJson: string): string {
  const t = table(session);
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsJson);
  } catch {
    return argumentsJson;
  }
  const swap = (v: unknown): unknown =>
    typeof v === 'string' ? (t.toReal.get(v) ?? v)
      : Array.isArray(v) ? v.map(swap)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]))
      : v;
  return JSON.stringify(swap(parsed));
}
