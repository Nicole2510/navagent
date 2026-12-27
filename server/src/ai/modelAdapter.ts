// Model adapter: the ONLY file that talks to OpenAI. The rest of the app depends on the ChatModel interface,
// so tests can use a scripted fake model and another provider (Claude, Gemini) would be one new class.
import OpenAI from 'openai';

export const MODEL_TIMEOUT_MS = 10_000; // the assessment's target AI response timeout

export interface ToolCallRequest {
  id: string;
  name: string;
  argumentsJson: string; // raw text from the model; validated later by parseToolCall
}

export interface ModelTurn {
  toolCalls: ToolCallRequest[];
  text: string | null;
  usage: { inputTokens: number; outputTokens: number };
  latencyMs: number;
  // The model's own message, which must be sent back in the conversation before the tool results
  assistantMessage: unknown;
}

export interface ChatModel {
  readonly name: string;
  // timeoutMs: this call's limit (at most MODEL_TIMEOUT_MS; less when the request's total budget is nearly used up)
  complete(req: { messages: unknown[]; tools: unknown[]; timeoutMs?: number }): Promise<ModelTurn>;
}

export type ModelErrorCode = 'model_timeout' | 'model_unavailable' | 'model_bad_output';

// A model failure the orchestrator turns into the manual-entry fallback
export class ModelError extends Error {
  constructor(message: string, readonly code: ModelErrorCode) {
    super(message);
    this.name = 'ModelError';
  }
}

// Used when no API key is configured: fails immediately so the app falls back to manual entry
export class UnavailableModel implements ChatModel {
  readonly name = 'unavailable';

  // Always fails with model_unavailable
  async complete(): Promise<ModelTurn> {
    throw new ModelError('No AI model is configured (OPENAI_API_KEY is not set)', 'model_unavailable');
  }
}

// Demo-only model that never answers, so the timeout fallback can be shown on cue
export class SimulatedTimeoutModel implements ChatModel {
  readonly name = 'simulated-timeout';

  /**
   * Creates the simulated model.
   * @param delayMs - How long to "hang" before failing; tests use 0, demos use the real 10 s timeout.
   */
  constructor(private delayMs = MODEL_TIMEOUT_MS) {}

  // Waits, then fails exactly like a real timeout would
  async complete(): Promise<ModelTurn> {
    await new Promise((r) => setTimeout(r, this.delayMs));
    throw new ModelError(`The AI did not respond within ${MODEL_TIMEOUT_MS / 1000} seconds (simulated)`, 'model_timeout');
  }
}

export class OpenAIChatModel implements ChatModel {
  readonly name: string;
  private client: OpenAI;

  /**
   * Creates the OpenAI-backed model.
   * @param apiKey - The OpenAI key; read from the server environment, never sent to the browser.
   * @param model - Model id; OPENAI_MODEL in .env overrides the default.
   */
  constructor(apiKey = process.env.OPENAI_API_KEY, model = process.env.OPENAI_MODEL ?? 'gpt-4.1-mini') {
    if (!apiKey) throw new ModelError('OPENAI_API_KEY is not set', 'model_unavailable');
    // maxRetries: 0 -> the SDK must not retry on its own; we control retries and the time budget
    this.client = new OpenAI({ apiKey, maxRetries: 0, timeout: MODEL_TIMEOUT_MS });
    this.name = model;
  }

  /**
   * Sends the conversation to OpenAI and returns the tool calls the model asks for.
   * @param req - The conversation so far, the allowed tools (strict schemas) and this call's time limit.
   * @returns The requested tool calls, token usage and latency. Throws ModelError on timeout or failure.
   */
  async complete(req: { messages: unknown[]; tools: unknown[]; timeoutMs?: number }): Promise<ModelTurn> {
    const started = Date.now();
    const timeoutMs = req.timeoutMs ?? MODEL_TIMEOUT_MS;
    let res: OpenAI.Chat.Completions.ChatCompletion;
    try {
      res = await this.client.chat.completions.create(
        {
          model: this.name,
          messages: req.messages as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
          tools: req.tools as OpenAI.Chat.Completions.ChatCompletionTool[],
          tool_choice: 'required', // must act through tools, never answer from memory
          parallel_tool_calls: true, // e.g. search fuel and coffee in one turn
          temperature: 0, // same request -> (nearly) same plan
        },
        { signal: AbortSignal.timeout(timeoutMs), timeout: timeoutMs },
      );
    } catch (e) {
      const err = e as Error;
      if (e instanceof OpenAI.APIConnectionTimeoutError || e instanceof OpenAI.APIUserAbortError || err.name === 'TimeoutError' || err.name === 'AbortError') {
        throw new ModelError(`The AI did not respond within ${Math.round(timeoutMs / 100) / 10} seconds`, 'model_timeout');
      }
      throw new ModelError(`AI request failed: ${err.message}`, 'model_unavailable');
    }

    const msg = res.choices[0]?.message;
    if (!msg) throw new ModelError('The AI returned no message', 'model_bad_output');
    const toolCalls = (msg.tool_calls ?? [])
      .filter((tc) => tc.type === 'function')
      .map((tc) => ({ id: tc.id, name: tc.function.name, argumentsJson: tc.function.arguments }));

    return {
      toolCalls,
      text: msg.content ?? null,
      usage: { inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 },
      latencyMs: Date.now() - started,
      assistantMessage: { role: 'assistant', content: msg.content ?? null, tool_calls: msg.tool_calls },
    };
  }
}
