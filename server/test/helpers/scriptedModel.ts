// Fake model for tests: plays back a fixed list of turns, so each test controls exactly what "the AI" does.
import { ModelError, type ChatModel, type ModelTurn } from '../../src/ai/modelAdapter.js';

export type ScriptedCall = { name: string; args: unknown };

export class ScriptedModel implements ChatModel {
  readonly name = 'scripted';
  private turn = 0;
  private callCount = 0;

  // Each inner array is one model turn: the tool calls "the AI" makes in that turn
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
