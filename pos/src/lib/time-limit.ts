/** A read that takes longer counts as failed. */
export const READ_LIMIT_MS = 20_000;
/** As the captain app: the server waits up to 15 s for its lock, so this must stay well above that. */
export const SEND_LIMIT_MS = 45_000;

/** The server did not say what became of a request. */
export class NoAnswerError extends Error {}

/** Rejects with `NoAnswerError` after `ms`. The request goes on; what it answers later is ignored. */
export const withTimeLimit = <T,>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new NoAnswerError(`No answer after ${ms} ms`)), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
