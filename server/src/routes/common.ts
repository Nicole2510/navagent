// Small helpers shared by all routes: typed HTTP errors and request validation.
import type { Response } from 'express';
import type { z } from 'zod';

// An error with an HTTP status and a stable code the frontend can rely on
export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message?: string, readonly details?: unknown) {
    super(message ?? code);
  }
}

/**
 * Validates untrusted input (a request body or query) against a schema.
 * @param schema - The zod schema the input must match.
 * @param input - The raw input from the request.
 * @returns The validated, typed data. Throws a 400 HttpError listing every problem.
 */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) {
    const details = r.error.issues.map((i) => ({ field: i.path.join('.') || '(body)', problem: i.message }));
    throw new HttpError(400, 'invalid_request', 'The request is invalid.', details);
  }
  return r.data;
}

// The user id set by the auth middleware
export function userId(res: Response): string {
  return res.locals.userId as string;
}
