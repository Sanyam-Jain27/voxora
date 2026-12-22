// A temporary problem: trying again later may work.
export class TransientError extends Error {}
// A problem that will never fix itself: do not retry.
export class PermanentError extends Error {}
