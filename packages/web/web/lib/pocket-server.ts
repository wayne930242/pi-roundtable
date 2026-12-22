import type { PocketNote, PocketPage } from "../../src/api-types.ts";
import { ApiFailure, taskRequest } from "./api.ts";
import type { Step } from "./pocket-held.ts";

/** A request that hangs on a bad line counts as lost. */
const PATIENCE = 20_000;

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
		try {
			return await this.ask<PocketNote>(
				`pocket/${id}${step.method === "POST" ? `/${step.action}` : ""}`,
				{
					method: step.method,
					...(step.method !== "POST" && { body: step.body }),
				},
			);
		} catch (error) {
			const current =
				error instanceof ApiFailure && error.status === 409
					? (error.body as { current?: PocketNote }).current
					: undefined;
			if (current) return current;
			throw error;
		}
	}
}
