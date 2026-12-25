import { ApiFailure } from "./api-failure.ts";

/** What a proxy answers for a server that is away, and a server that will hear nothing for now. */
const AWAY = new Set([408, 429, 502, 503, 504]);
/** Whether the server itself answered: what else is asked of it can still succeed. */
export const answered = (failure: unknown): boolean =>
	failure instanceof ApiFailure &&
	failure.status !== undefined &&
	!AWAY.has(failure.status);
