/** A read that takes longer counts as failed, so no page waits for it without end. */
export const READ_LIMIT_MS = 20_000
/** A send or a cancel that takes longer counts as unclear. The server itself waits up to 15 s for its lock. */
export const SEND_LIMIT_MS = 45_000

/** `work` may still have been done: the request was sent, but its answer did not come in time. */
export class NoAnswerError extends Error {}

/** Rejects when `work` has not answered within `ms`. The request itself is not stopped. */
export function withTimeLimit<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new NoAnswerError(`No answer after ${ms} ms`)), ms)
    work.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}
