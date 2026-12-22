import { type TaskLedger, TaskLedgerError } from "pi-roundtable";
import { HttpError } from "../app/api-http.ts";
import type { Sockets } from "../app/sockets.ts";
import { invalid, missing } from "../app/task-http.ts";
import { type HandoffHost, WorkHandoff } from "../app/work-handoff.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { type PocketAccess, pocketAccess } from "./access.ts";
import { input, query, saveInput, taskInput, uuid } from "./input.ts";
import { PocketStore } from "./store.ts";
import { PocketSync } from "./sync.ts";
import { PocketTasks } from "./tasks.ts";
import type { PocketPage } from "./types.ts";

export function hiddenPocket() {
	return json({ error: missing().message }, 404);
}

export class PocketApi {
	readonly sync: PocketSync;
	constructor(
		private readonly app: HandoffHost,
		private readonly ledger: TaskLedger,
		sockets: Sockets,
	) {
		this.sync = new PocketSync(app.host, sockets);
	}

	async handle(
		request: Request,
		parts: readonly string[],
		admission: Authenticated,
	) {
		let access: PocketAccess | undefined;
		try {
			access = pocketAccess(this.app.host, admission, request);
			await access.recheck();
			const result = await this.#route(request, parts, admission, access);
			await access.recheck();
			if (access.veto()) throw missing();
			return result;
		} catch (error) {
			if (!access || access.veto()) return hiddenPocket();
			try {
				await access.recheck();
			} catch {
				return hiddenPocket();
			}
			if (error instanceof TaskLedgerError && error.code === "invalid")
				return json({ error: invalid().message }, 400);
			if (error instanceof HttpError && error.status !== 404)
				return json({ error: error.message }, error.status);
			if (!(error instanceof HttpError || error instanceof TaskLedgerError)) {
				this.app.host.logger.warn("pocket request failed");
				return json({ error: "The notebook is unavailable." }, 500);
			}
			return hiddenPocket();
		} finally {
			access?.close();
		}
	}

	async #route(
		request: Request,
		parts: readonly string[],
		admission: Authenticated,
		access: PocketAccess,
	) {
		const {
			actor,
			visitor: { speakerId, principal },
		} = admission;
		const book = this.ledger.forOwner({
			id: speakerId,
			principalId: access.scope.owner,
			name: principal.displayName,
			tier: "owner",
			...(actor && {
				identity: { provider: actor.provider, subject: actor.subject },
			}),
		});
		const store = new PocketStore(
			this.app.host.database,
			access.scope,
			access.check,
		);
		const tasks = new PocketTasks(
			store,
			book,
			new WorkHandoff(this.app, request, admission, book, true, "optional"),
			access,
		);
		const { method } = request;
		const [key, action] = parts;
		if (method === "GET" && !parts.length) {
			const { rows, next } = await store.page(query(request.url));
			return json({
				notes: await tasks.notes(rows),
				next,
			} satisfies PocketPage);
		}
		if (!key || parts.length > 2) throw missing();
		if (method === "POST" && key === "from-task" && !action) {
			const body = await input(request, "requestId", "taskId");
			await access.recheck();
			const note = await tasks.fromTask({
				requestId: uuid(body.requestId),
				taskId: uuid(body.taskId),
			});
			this.sync.changed(access.scope, [note.id]);
			return json(note);
		}
		const id = uuid(key);
		if (method === "POST" && action === "task") {
			const fields = await taskInput(request);
			await access.recheck();
			const receipt = await tasks.create(id, fields);
			this.sync.changed(access.scope, [id]);
			return json(receipt);
		}
		const command =
			!action && (method === "PUT" || method === "PATCH")
				? await saveInput(request)
				: method === "POST" && (action === "archive" || action === "restore")
					? ({ kind: action } as const)
					: undefined;
		if (!command) throw missing();
		await access.recheck();
		const { row, changed, stale } = await store.save(id, command);
		if (changed) this.sync.changed(access.scope, [id]);
		const note = await tasks.note(row);
		return stale ? json({ current: note }, 409) : json(note);
	}
}
