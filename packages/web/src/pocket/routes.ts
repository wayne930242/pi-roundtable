import {
	COMPLETIONS,
	type Completions,
	type PluginContext,
	type TaskLedger,
	TaskLedgerError,
} from "pi-roundtable";
import { HttpError } from "../app/api-http.ts";
import type { Sockets } from "../app/sockets.ts";
import { invalid, missing, revision } from "../app/task-http.ts";
import { type HandoffHost, WorkHandoff } from "../app/work-handoff.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import { type PocketAccess, pocketAccess } from "./access.ts";
import { besideAction, Cowriting } from "./cowrite.ts";
import { errorKind } from "./error-kind.ts";
import {
	input,
	query,
	type Save,
	saveInput,
	taskInput,
	uuid,
} from "./input.ts";
import { type Paper, PocketStore } from "./store.ts";
import { PocketSync } from "./sync.ts";
import { PocketTasks } from "./tasks.ts";
import type { PocketPage } from "./types.ts";

/** What the app needs of the host to serve the notebook; nothing where it is off. */
export const pocketOptions = (
	{ pocket }: { pocket?: true },
	services: PluginContext["services"],
) => (pocket ? { pocket, completions: services.get(COMPLETIONS) } : {});

const unavailable = () => new HttpError(500, "The notebook is unavailable.");

export function hiddenPocket() {
	return json({ error: missing().message }, 404);
}

export class PocketApi {
	readonly sync: PocketSync;
	readonly #beside: Cowriting;
	constructor(
		private readonly app: HandoffHost,
		private readonly ledger: TaskLedger,
		completions: Completions,
		sockets: Sockets,
	) {
		this.sync = new PocketSync(app.host, sockets);
		this.#beside = new Cowriting(app, completions, sockets, (scope, ids) =>
			this.sync.changed(scope, ids),
		);
	}

	stop() {
		this.sync.stop();
		this.#beside.reader.stop();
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
				this.app.host.logger.warn(errorKind(error), "pocket request failed");
				const { message, status } = unavailable();
				return json({ error: message }, status);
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
			visitor: { speakerId, principal, tier },
		} = admission;
		// `pocketAccess` let nobody but the owner through.
		const book = this.ledger.forOwner({
			id: speakerId,
			principalId: access.scope.owner,
			name: principal.displayName,
			tier,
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
			this.#beside,
		);
		const { method } = request;
		const [key, ...rest] = parts;
		const [action, suggestion, decision] = rest;
		if (method === "GET" && !parts.length) {
			const { rows, next } = await store.page(query(request.url));
			return json({
				notes: await tasks.notes(rows),
				next,
			} satisfies PocketPage);
		}
		if (!key || (parts.length > 2 && action !== "suggestions")) throw missing();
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
		const answer = async (row: Paper, stale: boolean) => {
			const note = await tasks.note(row);
			return stale ? json({ current: note }, 409) : json(note);
		};
		const beside = besideAction(method, rest);
		if (beside) {
			const { stale } = await this.#beside.handle(
				beside,
				request,
				{ store, access, login: this.sync.login(request, admission) },
				id,
				suggestion,
			);
			return answer(await store.get(id), stale);
		}
		let command: Save | undefined;
		if (!action && (method === "PUT" || method === "PATCH"))
			command = await saveInput(request);
		else if (method !== "POST") throw missing();
		else if (action === "archive" || action === "restore")
			command = { kind: action };
		else if (action === "suggestions" && decision === "take") {
			const { version } = await input(request, "version");
			command = {
				kind: "take",
				version: revision(version),
				suggestion: uuid(suggestion),
			};
		}
		if (!command) throw missing();
		await access.recheck();
		const { row, changed, stale, reworded } = await store.save(id, command);
		const { reader } = this.#beside;
		if (command.kind === "archive") reader.shut(access.scope, id);
		else if (reworded) reader.reworded(access.scope, id);
		if (changed) this.sync.changed(access.scope, [id]);
		return answer(row, stale);
	}
}
