import { AsyncLocalStorage } from "node:async_hooks";
import type { ApprovedBy } from "../../interactions/prompts.ts";

/** What a tool's `run` is told about the approval that released its call. */
export interface Grant {
	/** Who approved it, when a surface or a confirming message said who. */
	by?: ApprovedBy;
	/** The id of the card that approved it; absent when no card did. */
	prompt?: string;
}

/** The approvals of the calls that are running, by tool call id, until each result is back. */
export class Grants {
	readonly #grants = new Map<string, Grant>();

	readonly #scope = new AsyncLocalStorage<Map<string, Grant>>();

	/** An exact grant is visible only inside this invocation, not to another call reusing its id. */
	async within<T>(id: string, grant: Grant, run: () => Promise<T>): Promise<T> {
		const scope = new Map([[id, grant]]);
		try {
			return await this.#scope.run(scope, run);
		} finally {
			scope.clear();
		}
	}

	exact(toolCallId: string) {
		return this.#scope.getStore()?.has(toolCallId) === true;
	}

	get(toolCallId: string): Grant | undefined {
		return (
			this.#scope.getStore()?.get(toolCallId) ?? this.#grants.get(toolCallId)
		);
	}

	set(toolCallId: string, grant: Grant): void {
		this.#grants.set(toolCallId, grant);
	}

	delete(toolCallId: string): void {
		this.#grants.delete(toolCallId);
	}

	clear(): void {
		this.#grants.clear();
	}
}
