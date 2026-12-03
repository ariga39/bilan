import type { z } from "zod";

export class PullError extends Error {
  override readonly name = "PullError";
}

function wasTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

export async function requestJson<T>(
  url: string,
  apiKey: string,
  providerLabel: string,
  schema: z.ZodType<T>,
  invalidMessage: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  let response: Response;

  try {
    response = await fetchImpl(url, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      // Workerd rejects redirect "error". "manual" keeps the Authorization
      // header from being forwarded; the response.ok guard below rejects 3xx.
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    if (wasTimeout(error)) {
      throw new PullError(`${providerLabel} request timed out`);
    }
    throw new PullError(`${providerLabel} request failed`);
  }

  if (!response.ok) {
    throw new PullError(`${providerLabel} request failed (HTTP ${response.status})`);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new PullError(`${providerLabel} response was not valid JSON`);
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new PullError(invalidMessage);
  }
  return parsed.data;
}
