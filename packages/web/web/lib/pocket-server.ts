import type { PocketNote, PocketPage } from "../../src/api-types.ts";
import { ApiFailure, taskRequest } from "./api.ts";
import type { Step } from "./pocket-held.ts";

/** A request that hangs on a bad line counts as lost. */
const PATIENCE = 20_000;

/** The server could not be asked, so nothing came of what was pressed. */
export class OutOfReach extends Error {}

/** What a proxy answers for a server that is away, and a server that will hear nothing for now. */
const AWAY = new Set([408, 429, 502, 503, 504]);
/** Whether the server itself answered: what else is asked of it can still succeed. */
export const answered = (failure: unknown): boolean =>
	failure instanceof ApiFailure &&
	failure.status !== undefined &&
	!AWAY.has(failure.status);

/** The note as the server has it now. */
export interface Answer {
	note: PocketNote;
	stale: boolean;
}

/** The notebook's requests, each in the name of the login the notebook belongs to. */
export class PocketServer {
	readonly #owner: string;
	constructor(owner: string) {
		this.#owner = owner;
	}

	read(query: URLSearchParams): Promise<PocketPage> {
		const search = query.toString();
		return this.ask<PocketPage>(`pocket${search ? `?${search}` : ""}`);
	}
	ask<T>(
		path: string,
		{ method = "GET", body }: { method?: string; body?: unknown } = {},
	): Promise<T> {
		const text = body === undefined ? undefined : JSON.stringify(body);
		return taskRequest<T>(this.#owner, path, {
			method,
			signal: AbortSignal.timeout(PATIENCE),
			...(text !== undefined && { body: text }),
			// A save outlives the page that is being left; a browser takes 64 KiB of these.
			...(method !== "GET" && { keepalive: (text?.length ?? 0) < 20_000 }),
		});
	}
	/** Takes the next step of a note; a note that changed there meanwhile is the answer too. */
	async send(id: string, step: Step): Promise<PocketNote> {
		const { note } = await this.change(
			`${id}${step.method === "POST" ? `/${step.action}` : ""}`,
			step.method,
			step.method === "POST" ? undefined : step.body,
		);
		return note;
	}
	/** Asks for a change of a note. `stale`: it was refused, for the note is another by now. */
	async change(path: string, method: string, body?: object): Promise<Answer> {
		try {
			const note = await this.ask<PocketNote>(`pocket/${path}`, {
				method,
				body,
			});
			return { note, stale: false };
		} catch (error) {
			const current =
				error instanceof ApiFailure && error.status === 409
					? (error.body as { current?: PocketNote }).current
					: undefined;
			if (current) return { note: current, stale: true };
			throw error instanceof ApiFailure ? error : new OutOfReach();
		}
	}
}
