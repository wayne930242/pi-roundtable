import {
	COMPLETIONS,
	type Completions,
	type PluginContext,
	SCHEDULE_RUNS,
	type TaskLedger,
	TaskLedgerError,
} from "pi-roundtable";
import { HttpError } from "../app/api-http.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { ownerBook } from "../app/owner-task.ts";
import type { Sockets } from "../app/sockets.ts";
import { invalid, missing, revision } from "../app/task-http.ts";
import { type HandoffHost, WorkHandoff } from "../app/work-handoff.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import type { ResolvedOptions } from "../options.ts";
import { vaultCustody } from "../vault/custody.ts";
import { VaultRoutes } from "../vault/routes.ts";
import { vaultTool } from "../vault/tools.ts";
import { vaultUseRoutes } from "../vault/use-routes.ts";
import { type PocketAccess, pocketAccess } from "./access.ts";
import { ActStore } from "./acts.ts";
import { besideAction, Cowriting } from "./cowrite.ts";
import { errorKind } from "./error-kind.ts";
import {
	actsQuery,
	input,
	query,
	type Save,
	saveInput,
	settleInput,
	taskInput,
	uuid,
} from "./input.ts";
import { Notebook } from "./notebook.ts";
import { type Paper, PocketStore } from "./store.ts";
import { PocketSync } from "./sync.ts";
import { PocketTasks } from "./tasks.ts";
import { notebookTools } from "./tools.ts";
import { TurnBook } from "./turn-book.ts";
import type { PocketPage, PocketSettled } from "./types.ts";

/** What the app needs of the host to serve the notebook and the Spaces; nothing of one that is off. */
export const ownOptions = (
	{
		pocket,
		spaces,
		vault,
	}: Pick<ResolvedOptions, "pocket" | "spaces" | "vault">,
	services: PluginContext["services"],
): Pick<
	OwnerAppOptions,
	"pocket" | "completions" | "spaces" | "scheduleRuns" | "vault"
> => {
	const runs = spaces && services.find(SCHEDULE_RUNS);
	return {
		...(pocket && { pocket, vault: vaultCustody(vault?.keyFile) }),
		...(spaces && { spaces }),
		...((pocket || spaces) && { completions: services.get(COMPLETIONS) }),
		...(runs && { scheduleRuns: runs }),
	};
};

const unavailable = () => new HttpError(500, "The notebook is unavailable.");

export function hiddenPocket() {
	return json({ error: missing().message }, 404);
}

export class PocketApi {
	readonly sync: PocketSync;
	readonly notebook: Notebook;
	readonly #beside: Cowriting;
	readonly #vault: VaultRoutes;
	constructor(
		private readonly app: HandoffHost,
		private readonly ledger: TaskLedger,
		completions: Completions,
		sockets: Sockets,
	) {
		this.sync = new PocketSync(app.host, sockets);
		this.#vault = new VaultRoutes(app.host, this.sync);
		this.#beside = new Cowriting(app, completions, sockets, (scope, ids) =>
			this.sync.changed(scope, ids),
		);
		this.notebook = new Notebook(
			app.host.database,
			this.#beside.reader,
			this.sync,
			this.#vault.custody.hasKey,
		);
	}

	recover() {
		return this.#vault.recover();
	}

	observe(context: PluginContext) {
		this.#vault.desk.observe(context);
	}

	/** What knights work in the notebooks with. */
	tools() {
		const { host } = this.app;
		const pages = `${host.origin}${host.mount}/${host.extras.routing === "path" ? "" : "#/"}pocket/`;
		const tools = notebookTools({
			notebook: this.notebook,
			turns: new TurnBook(host, this.notebook),
			linkOf: (id) => pages + id,
			logger: host.logger,
		});
		if (this.#vault.custody.state().ready)
			tools.push(vaultTool(this.#vault.desk));
		return tools;
	}

	stop() {
		this.#vault.desk.stop();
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

	/** What knights did with this person's notes. */
	async #acts(
		request: Request,
		[id, ...rest]: readonly string[],
		{ scope, check, recheck }: PocketAccess,
	) {
		const store = new ActStore(this.app.host.database, scope, check);
		if (rest.length) throw missing();
		if (request.method === "GET")
			return json(
				id === undefined
					? await store.page(actsQuery(request.url))
					: await store.get(uuid(id)),
			);
		if (request.method !== "POST" || id !== "settle") throw missing();
		const asked = await settleInput(request);
		await recheck();
		const { acts, notes } = await store.settle(asked);
		if (notes.length) this.sync.changed(scope, notes, true);
		return json({ acts } satisfies PocketSettled);
	}

	async #route(
		request: Request,
		parts: readonly string[],
		admission: Authenticated,
		access: PocketAccess,
	) {
		// `pocketAccess` let nobody but the owner through.
		const book = ownerBook(this.ledger, admission);
		const store = new PocketStore(
			this.app.host.database,
			access.scope,
			access.check,
			this.#vault.custody.hasKey,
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
				...(book.reviewsNewTasks && { checks: true as const }),
			} satisfies PocketPage);
		}
		if (key === "acts") return this.#acts(request, rest, access);
		if (key === "uses")
			return vaultUseRoutes(
				this.#vault.desk,
				request,
				rest,
				access,
				this.sync.login(request, admission),
			);
		if (action === "vault")
			return this.#vault.handle(request, parts, access, store, tasks);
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
		const { row, stale } = await this.notebook.save(
			access.scope,
			access.check,
			id,
			command,
			null,
		);
		if (command.kind === "archive" && row.kind === "vault")
			this.#vault.desk.invalidate(access.scope, id, "archived");
		return answer(row, stale);
	}
}
