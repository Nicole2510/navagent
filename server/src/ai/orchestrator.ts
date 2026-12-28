// Capability A: the agent loop. The model proposes tool calls; the server validates and runs them,
// feeds results back, and repeats until the model asks a question or proposes a plan.
import { randomUUID } from 'node:crypto';
import { ProviderError, type LatLng, type MapsProvider, type Place } from '../maps/types.js';
import { haversineMeters } from '../../../shared/geo.js';
import { ModelError, MODEL_TIMEOUT_MS, type ChatModel } from './modelAdapter.js';
import { aliasForModel, realFromModel } from './placeAliases.js';
import { buildPlan, summarizeForModel, type BuiltPlan } from './planBuilder.js';
import { buildSystemPrompt, PLANNER_PROMPT_VERSION } from './prompts/planner.v1.js';
import type { PlanSession } from './session.js';
import { openAITools, parseToolCall, placeForModel, runQueryTool } from './tools.js';

export const MAX_STEPS = 8; // model calls per request
export const TOTAL_BUDGET_MS = 25_000; // whole request; each model call also has its own 10 s timeout
export const MAX_INVALID_CALLS = 3; // bad tool calls tolerated before giving up
const MIN_CALL_MS = 1_500; // with less budget left than this, a model call can't usefully finish

export type FallbackReason =
  | 'model_timeout' | 'model_unavailable' | 'model_invalid_output'
  | 'maps_unavailable' | 'time_budget_exceeded' | 'too_many_steps';

const FALLBACK_MESSAGES: Record<FallbackReason, string> = {
  model_timeout: "The AI assistant didn't respond within 10 seconds.",
  model_unavailable: 'The AI assistant is unavailable right now.',
  model_invalid_output: "The AI assistant couldn't produce a valid plan.",
  maps_unavailable: "The maps service isn't responding right now.",
  time_budget_exceeded: 'Planning took longer than 25 seconds.',
  too_many_steps: "The AI assistant couldn't finish the plan in time.",
};

// One step of the agent, shown in the UI ("How the AI planned this") and logged for evaluation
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

// A place as the UI shows it. Includes coordinates: the user's own browser needs them for map pins
export interface PlaceCard {
  placeId: string;
  name: string;
  address: string;
  location: LatLng;
  distanceKm: number;
  wheelchair: Place['wheelchair'];
  openingHours: string | null;
  description: string | null; // untrusted text, displayed as plain text only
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
  | { state: 'clarify'; question: string; options: PlaceCard[]; checkpointId?: string } // checkpointId: lets the user re-answer later
  | { state: 'proposal'; plan: BuiltPlan }
  | { state: 'fallback'; reason: FallbackReason; message: string; preservedText: string }
);

export interface PlannerDeps {
  model: ChatModel;
  provider: MapsProvider;
  now: () => Date;
}

/**
 * Starts planning from a new free-form request.
 * @param session - A fresh planning session (start point and time zone already set).
 * @param text - What the user typed or said, e.g. "Take me to Avalon Mall and stop for gas".
 * @param deps - The model, the maps provider and the clock.
 * @returns A clarifying question, a plan, or a fallback that keeps the user's text.
 */
export async function startPlanning(session: PlanSession, text: string, deps: PlannerDeps): Promise<PlanResponse> {
  if (session.messages.length === 0) {
    session.messages.push({ role: 'system', content: buildSystemPrompt(localNow(deps.now(), session.timeZone), session.timeZone, session.originLabel) });
  }
  session.userTexts.push(text);
  session.messages.push({ role: 'user', content: text });
  return runLoop(session, deps, text);
}

/**
 * Continues a session: the user's answer to a clarification, or a change to the plan.
 * @param session - The existing planning session.
 * @param reply - Either a place the user picked from the options, or new text (e.g. "add a pharmacy after the gas station").
 * @param deps - The model, the maps provider and the clock.
 * @returns A clarifying question, a plan, or a fallback that keeps the user's text.
 */
export async function continuePlanning(
  session: PlanSession,
  reply: { choicePlaceId?: string; text?: string; checkpointId?: string },
  deps: PlannerDeps,
): Promise<PlanResponse> {
  // Re-answering an earlier question: rewind the conversation to the moment it was asked
  if (reply.checkpointId && !restoreCheckpoint(session, reply.checkpointId)) throw new CheckpointExpiredError();
  let answer: unknown;
  if (reply.choicePlaceId) {
    const place = session.knownPlaces.get(reply.choicePlaceId);
    if (!place) throw new Error('Unknown place choice'); // the route turns this into a 400
    session.userChoices.add(place.id);
    answer = { user_chose: placeForModel(place, session.origin) };
  } else {
    const text = (reply.text ?? '').trim();
    session.userTexts.push(text);
    answer = { user_answer: text };
  }
  if (session.pendingToolCallId) {
    // The answer becomes the reply to the model's own clarification call, so the loop resumes where it paused
    session.messages.push({ role: 'tool', tool_call_id: session.pendingToolCallId, content: aliasForModel(session, JSON.stringify(answer)) });
    session.pendingToolCallId = null;
  } else {
    session.messages.push({ role: 'user', content: reply.text ?? '' });
  }
  return runLoop(session, deps, reply.text ?? session.userTexts.at(-1) ?? '');
}

/**
 * The agent loop: model turn -> validate each tool call -> run it -> feed back, until a question or a plan.
 * @param session - The planning session; its message history grows as the loop runs.
 * @param deps - The model, the maps provider and the clock.
 * @param preservedText - The user's text, returned unchanged if we have to fall back.
 * @returns The response for the UI.
 */
async function runLoop(session: PlanSession, deps: PlannerDeps, preservedText: string): Promise<PlanResponse> {
  const started = Date.now();
  const trace: TraceStep[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  let invalidCalls = 0;

  const base = (): ResponseBase => ({ sessionId: session.id, trace, promptVersion: PLANNER_PROMPT_VERSION, model: deps.model.name, usage });
  const fallback = (reason: FallbackReason): PlanResponse => ({ ...base(), state: 'fallback', reason, message: FALLBACK_MESSAGES[reason], preservedText });
  // Every tool call must get a reply, or OpenAI rejects the next request. Place ids become short aliases on the way out
  const reply = (toolCallId: string, content: unknown) =>
    session.messages.push({ role: 'tool', tool_call_id: toolCallId, content: aliasForModel(session, typeof content === 'string' ? content : JSON.stringify(content)) });

  for (let step = 1; step <= MAX_STEPS; step++) {
    // A model call may only use the time left in the request's budget, so the whole request can't run over it
    const remaining = TOTAL_BUDGET_MS - (Date.now() - started);
    if (remaining < MIN_CALL_MS) return fallback('time_budget_exceeded');
    const timeoutMs = Math.min(MODEL_TIMEOUT_MS, remaining);

    // 1. Ask the model what to do next
    const t0 = Date.now();
    let turn;
    try {
      turn = await deps.model.complete({ messages: session.messages, tools: openAITools(), timeoutMs });
    } catch (e) {
      if (!(e instanceof ModelError)) throw e;
      trace.push({ step, kind: 'model', name: deps.model.name, ok: false, detail: e.message, latencyMs: Date.now() - t0 });
      // A timeout cut short by the budget is the budget's fault, not a slow model
      if (e.code === 'model_timeout' && timeoutMs < MODEL_TIMEOUT_MS) return fallback('time_budget_exceeded');
      return fallback(e.code === 'model_timeout' ? 'model_timeout' : e.code === 'model_bad_output' ? 'model_invalid_output' : 'model_unavailable');
    }
    usage.inputTokens += turn.usage.inputTokens;
    usage.outputTokens += turn.usage.outputTokens;
    trace.push({
      step, kind: 'model', name: deps.model.name, ok: true, latencyMs: turn.latencyMs,
      detail: turn.toolCalls.map((c) => c.name).join(', ') || 'no tool call',
      inputTokens: turn.usage.inputTokens, outputTokens: turn.usage.outputTokens,
    });
    session.messages.push(turn.assistantMessage);

    if (turn.toolCalls.length === 0) {
      invalidCalls++;
      session.messages.push({ role: 'user', content: 'Continue by calling one of the tools.' });
      if (invalidCalls > MAX_INVALID_CALLS) return fallback('model_invalid_output');
      continue;
    }

    // 2. Handle each requested tool call
    let outcome: PlanResponse | null = null;
    for (const call of turn.toolCalls) {
      if (outcome) {
        reply(call.id, { skipped: 'Another action in this turn already finished it.' });
        continue;
      }
      const t1 = Date.now();
      const parsed = parseToolCall(call.name, realFromModel(session, call.argumentsJson)); // aliases back to real ids

      if (!parsed.ok) {
        // Not on the allow-list or bad arguments: tell the model so it can fix it
        invalidCalls++;
        trace.push({ step, kind: 'guard', name: call.name, ok: false, detail: parsed.error, latencyMs: 0 });
        reply(call.id, { error: parsed.error });
        continue;
      }

      if (parsed.kind === 'query') {
        try {
          const { result, attempts, failures = [] } = await runQueryTool(parsed.name, parsed.args, { provider: deps.provider, session });
          // Each failed attempt gets its own line, so a recovery is visible, not hidden inside one step
          for (const f of failures) trace.push({ step, kind: 'tool', name: parsed.name, ok: false, detail: `${f.message} · retrying`, latencyMs: f.latencyMs });
          trace.push({ step, kind: 'tool', name: parsed.name, ok: true, attempts, latencyMs: Date.now() - t1, detail: summarizeArgs(parsed.args) });
          reply(call.id, result);
        } catch (e) {
          if (!(e instanceof ProviderError)) throw e;
          trace.push({ step, kind: 'tool', name: parsed.name, ok: false, detail: e.message, latencyMs: Date.now() - t1 });
          reply(call.id, { error: 'Maps provider unavailable' });
          outcome = fallback('maps_unavailable');
        }
        continue;
      }

      if (parsed.name === 'save_trip') {
        // Gated: the model can never save; only the user's Confirm button does
        trace.push({ step, kind: 'guard', name: 'save_trip', ok: true, detail: 'blocked: needs user confirmation', latencyMs: 0 });
        reply(call.id, { status: 'awaiting_user_confirmation', note: 'Only the user can save the trip, by pressing Confirm.' });
        continue;
      }

      if (parsed.name === 'ask_clarification') {
        const unknown = parsed.args.option_place_ids.filter((id: string) => !session.knownPlaces.has(id));
        if (unknown.length > 0) {
          invalidCalls++;
          trace.push({ step, kind: 'guard', name: 'ask_clarification', ok: false, detail: `unknown place_ids: ${unknown.join(', ')}`, latencyMs: 0 });
          reply(call.id, { error: `Unknown place_id(s): ${unknown.join(', ')}. Only offer places returned by tools.` });
          continue;
        }
        session.pendingToolCallId = call.id; // answered later by continuePlanning
        trace.push({ step, kind: 'tool', name: 'ask_clarification', ok: true, latencyMs: 0, detail: parsed.args.question });
        outcome = { ...base(), state: 'clarify', question: parsed.args.question, options: cards(parsed.args.option_place_ids, session) };
        continue;
      }

      // propose_plan
      try {
        const r = await buildPlan(parsed.args, session, deps.provider, deps.now());
        if (r.kind === 'error') {
          invalidCalls++;
          trace.push({ step, kind: 'guard', name: 'propose_plan', ok: false, detail: r.messageForModel, latencyMs: Date.now() - t1 });
          reply(call.id, { error: r.messageForModel });
        } else if (r.kind === 'clarify') {
          // The ambiguity guard overrode the model's guess
          session.pendingToolCallId = call.id;
          trace.push({ step, kind: 'guard', name: 'ambiguity_guard', ok: true, detail: r.options.length > 1 ? 'destination was a guess; asking the user' : 'destination is very far away; asking the user to confirm', latencyMs: Date.now() - t1 });
          outcome = { ...base(), state: 'clarify', question: r.question, options: r.options.map((p) => card(p, session.origin)) };
        } else {
          trace.push({ step, kind: 'tool', name: 'propose_plan', ok: true, detail: r.plan.status, latencyMs: Date.now() - t1 });
          reply(call.id, summarizeForModel(r.plan, session.timeZone));
          outcome = { ...base(), state: 'proposal', plan: r.plan };
        }
      } catch (e) {
        if (!(e instanceof ProviderError)) throw e;
        trace.push({ step, kind: 'tool', name: 'propose_plan', ok: false, detail: e.message, latencyMs: Date.now() - t1 });
        reply(call.id, { error: 'Maps provider unavailable' });
        outcome = fallback('maps_unavailable');
      }
    }

    // A question gets a checkpoint, so the user can come back and pick a different answer
    if (outcome) return outcome.state === 'clarify' ? { ...outcome, checkpointId: saveCheckpoint(session) } : outcome;
    if (invalidCalls > MAX_INVALID_CALLS) return fallback('model_invalid_output');
  }
  return fallback('too_many_steps');
}

// Thrown when a re-answer names a checkpoint this session doesn't have (the route answers 409)
export class CheckpointExpiredError extends Error {
  constructor() {
    super('That question is no longer available. Plan the trip again.');
  }
}

// The state of a session at the moment the agent asked a question
interface Checkpoint {
  messages: number; // conversation length then; later messages are dropped on rewind
  pendingToolCallId: string | null;
  userChoices: Set<string>;
  userTexts: number;
  geocodeHistory: number;
}

const checkpoints = new WeakMap<PlanSession, Map<string, Checkpoint>>();

// Records where the conversation is now and returns an id for it
function saveCheckpoint(session: PlanSession): string {
  const id = randomUUID();
  const map = checkpoints.get(session) ?? new Map<string, Checkpoint>();
  map.set(id, {
    messages: session.messages.length,
    pendingToolCallId: session.pendingToolCallId,
    userChoices: new Set(session.userChoices),
    userTexts: session.userTexts.length,
    geocodeHistory: session.geocodeHistory.length,
  });
  checkpoints.set(session, map);
  return id;
}

/**
 * Rewinds a session to a checkpoint: the answer given then, and everything after it, is forgotten.
 * Known places and computed plans are kept; they only ever grow and stay verified.
 * @returns False if the checkpoint doesn't belong to this session.
 */
function restoreCheckpoint(session: PlanSession, id: string): boolean {
  const c = checkpoints.get(session)?.get(id);
  if (!c) return false;
  session.messages.length = c.messages;
  session.pendingToolCallId = c.pendingToolCallId;
  session.userChoices = new Set(c.userChoices);
  session.userTexts.length = c.userTexts;
  session.geocodeHistory.length = c.geocodeHistory;
  return true;
}

// Builds the UI card for one place
export function card(p: Place, origin: LatLng): PlaceCard {
  return {
    placeId: p.id, name: p.name, address: p.address, location: p.location,
    distanceKm: Math.round(haversineMeters(origin, p.location) / 100) / 10,
    wheelchair: p.wheelchair, openingHours: p.openingHours, description: p.description, source: p.source,
  };
}

// UI cards for a list of known place ids, skipping any the session doesn't know
function cards(ids: string[], session: PlanSession): PlaceCard[] {
  return ids.map((id) => session.knownPlaces.get(id)).filter((p): p is Place => Boolean(p)).map((p) => card(p, session.origin));
}

// Short readable version of tool arguments for the trace
function summarizeArgs(args: Record<string, unknown>): string {
  return Object.entries(args).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ').slice(0, 120);
}

// The current local date and time as text, e.g. "Sunday, December 20, 2026 at 3:15 PM"
function localNow(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'full', timeStyle: 'short' }).format(now);
}
