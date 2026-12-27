import { bad, HttpError } from "../app/api-http.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { missing } from "../app/task-http.ts";
import { json } from "../http.ts";
import { type PocketAccess, teamOf } from "../pocket/access.ts";
import { uuid } from "../pocket/input.ts";
import type { PocketStore } from "../pocket/store.ts";
import type { PocketSync } from "../pocket/sync.ts";
import type { PocketTasks } from "../pocket/tasks.ts";
import { vaultCustody } from "./custody.ts";
import { VaultDesk } from "./desk.ts";
import { vaultInput } from "./input.ts";
import { eraseRevoked, VaultStore } from "./store.ts";
import { VaultError } from "./types.ts";

export class VaultRoutes {
	readonly custody;
	readonly consoleHost: string;
	readonly desk: VaultDesk;
	constructor(
		private readonly host: OwnerAppOptions,
		private readonly sync: PocketSync,
	) {
		this.custody = host.vault ?? vaultCustody();
		this.consoleHost = new URL(host.origin).hostname;
		this.desk = new VaultDesk(host, sync, this.custody, this.consoleHost);
	}

	async recover() {
		const state = this.custody.state();
		if (!state.ready && state.reason !== "not-set-up")
			this.host.logger.warn({ reason: state.reason }, "vault key unavailable");
		const team = teamOf(this.host);
		if (team) await this.#erase(team);
		await this.desk.recover();
	}

	async #erase(team: string, note?: { owner: string; id: string }) {
		try {
			await eraseRevoked(this.host.database, team, note);
		} catch {
			this.host.logger.warn("vault erasure pending");
		}
	}

	async handle(
		request: Request,
		parts: readonly string[],
		access: PocketAccess,
		store: PocketStore,
		tasks: PocketTasks,
	) {
		if (!request.headers.has("x-task-principal")) throw missing();
		const id = uuid(parts[0]);
		if (
			request.method === "POST"
				? parts.length !== 3 || parts[2] !== "open"
				: parts.length !== 2 ||
					!["PUT", "PATCH", "DELETE"].includes(request.method)
		)
			throw missing();
		const { scope } = access;
		const state = this.custody.state();
		if (!state.ready && request.method === "PUT")
			return json({ error: "Vault unavailable.", reason: state.reason }, 503);
		try {
			const change = await vaultInput(request, this.consoleHost);
			await access.recheck();
			const vault = new VaultStore(this.host.database, this.custody, scope);
			const { content, stale, changed } = await vault.apply(
				id,
				change,
				access.check,
			);
			if (content !== undefined) return json({ content });
			if (changed && change.kind !== "create")
				this.desk.invalidate(
					scope,
					id,
					change.kind === "revoke" ? "revoked" : "changed",
				);
			if (change.kind === "revoke")
				await this.#erase(scope.team, { owner: scope.owner, id });
			if (changed || change.kind === "revoke") this.sync.changed(scope, [id]);
			const note = await tasks.note(await store.get(id));
			return stale ? json({ current: note }, 409) : json(note);
		} catch (error) {
			if (!(error instanceof VaultError)) throw error;
			if (error.message === "locked")
				throw new HttpError(423, "The vault note is locked.");
			throw bad("Invalid vault content.");
		}
	}
}
