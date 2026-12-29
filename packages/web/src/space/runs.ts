import type { SQL, TransactionSQL } from "bun";
import {
	type LedgerTask,
	TaskLedgerError,
	type TaskLedgerView,
	type TaskStatusCard,
} from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { errorKind } from "../pocket/error-kind.ts";
import type { Scope } from "../pocket/store.ts";
import type { SpaceAccess } from "./access.ts";
import type { SpaceRun } from "./api-types.ts";
import { type Caller, callKnight, neverHad, onTheWay } from "./call-knight.ts";
import { whenOf } from "./clock.ts";
import type { Id } from "./types.ts";

/** How much of a knight's report a part shows. */
const PROGRESS = 600;
/** Hints of the ledger that come together are one look at the task. */
const LOOK_MS = 300;

/** The one who is there: his tasks, and a watch of his login for work that outlasts his request. */
export interface Pressing extends Caller {
	login(): SpaceAccess;
}
interface RunRow {
	el: Id;
	task: string;
	at: Date;
}
/** Which element started which task. */
export interface Started {
	space: string;
	el: Id;
	task: string;
}
/** A run and the task behind it. */
export interface Followed {
	run: SpaceRun;
	task: LedgerTask;
	/** Nobody came for it, and nobody is on the way: its knight can be called. */
	untouched: boolean;
}

const STATES: Record<TaskStatusCard["status"], SpaceRun["state"]> = {
	running: "running",
	"using-tool": "running",
	writing: "running",
	waiting: "waiting",
	blocked: "stopped",
	stopped: "stopped",
	reassigned: "stopped",
	idle: "done",
	done: "done",
	archived: "done",
};

/** Includes old presses and retries: the receipt was written in the transaction that created the task. */
export async function buttonTask(
	tx: TransactionSQL,
	{ team, owner, taskId }: Scope & { taskId: string },
) {
	const [press] =
		await tx`SELECT 1 FROM web_space_runs WHERE team_id=${team} AND owner_id=${owner} AND task_id=${taskId} LIMIT 1`;
	return !!press;
}

/** The tasks that buttons started, and how each goes. */
export class SpaceRuns {
	/** Tasks whose knight is being called by this process. */
	readonly #starting = new Set<string>();
	constructor(
		private readonly host: Pick<
			OwnerAppOptions,
			"database" | "logger" | "timeZone" | "agents"
		>,
		/** A run began or ended. */
		private readonly told: (owner: string, space: string) => void,
	) {}

	/** The last task of each element that started one, unless its owner put that task away. */
	async follow(
		{ team, owner }: Scope,
		space: string,
		book: TaskLedgerView,
	): Promise<Map<Id, Followed>> {
		const rows: RunRow[] = await this.host
			.database`SELECT DISTINCT ON (el) el, task_id AS task, at FROM web_space_runs
			WHERE team_id = ${team} AND owner_id = ${owner} AND space_id = ${space}
			ORDER BY el, at DESC, task_id DESC`;
		if (!rows.length) return new Map();
		const cards = await book.statusCards();
		const found = await Promise.all(
			rows.map(async (row) => {
				const task = await taskOf(book, row.task);
				if (!task || task.status === "archived") return [];
				const run = this.#told(row, task, cards);
				const untouched = this.#untouched(task, cards);
				return [[row.el, { task, run, untouched }] as const];
			}),
		);
		return new Map(found.flat());
	}

	#told(
		{ at }: RunRow,
		task: LedgerTask,
		cards: readonly TaskStatusCard[],
	): SpaceRun {
		const iso = at.toISOString();
		return {
			task: task.id,
			state: this.#stateOf(task, cards),
			at: iso,
			when: whenOf(iso, this.host.timeZone ?? "UTC"),
			...(task.progress && { progress: task.progress.slice(0, PROGRESS) }),
		};
	}

	#stateOf(
		{ id, status, sessions, work, check }: LedgerTask,
		cards: readonly TaskStatusCard[],
	): SpaceRun["state"] {
		if (status === "completed") return "done";
		if (check?.fresh)
			return check.state === "checking" ? "checking" : "waiting";
		const last = sessions.at(-1);
		const own = cards
			.filter(({ taskId }) => taskId === id)
			.map((card) => ({ card, state: STATES[card.status] }));
		// He may have opened another conversation of it while a knight is at work in one.
		const told =
			own.find(({ state }) => state === "running") ??
			own.find(({ card }) => card.conversationId === last?.conversationId);
		if (told) return told.state;
		if (this.#starting.has(id)) return "starting";
		if (!last && !work?.initial) return "unstarted";
		if (own.some(({ state }) => state === "waiting")) return "waiting";
		return onTheWay({ sessions }) ? "starting" : "stopped";
	}

	#untouched(task: LedgerTask, cards: readonly TaskStatusCard[]): boolean {
		const state = this.#stateOf(task, cards);
		return (
			state === "unstarted" || (state === "stopped" && neverHad(task, cards))
		);
	}

	/**
	 * Whether the knight of a task can be called: nobody came for it, nobody is on the way, and it is
	 * still the last one of its element, in a Space that is not archived.
	 */
	async waits(
		whose: Scope,
		{ space, el, task: id }: Started,
		book: TaskLedgerView,
	): Promise<boolean> {
		const { database } = this.host;
		const [live] = await database`SELECT 1 FROM web_spaces
			WHERE team_id = ${whose.team} AND owner_id = ${whose.owner} AND id = ${space}
			AND archived_at IS NULL`;
		if (!live || (await lastOf(database, whose, space, el)) !== id)
			return false;
		const task = await book.get(id);
		return !!task && this.#untouched(task, await book.statusCards());
	}

	/** The last task an element started, whatever became of it, and how it goes if it still stands. */
	async last(
		whose: Scope,
		space: string,
		el: Id,
		book: TaskLedgerView,
	): Promise<{ id: string | undefined; followed: Followed | undefined }> {
		const id = await lastOf(this.host.database, whose, space, el);
		const all = id && (await this.follow(whose, space, book));
		return { id, followed: all ? all.get(el) : undefined };
	}

	/** Keeps which task an element started, with the Space's row locked; false when another press came first. */
	async keep(
		tx: TransactionSQL,
		{ team, owner }: Scope,
		{ space, el, task }: Started,
		after: string | undefined,
	): Promise<boolean> {
		if ((await lastOf(tx, { team, owner }, space, el)) !== after) return false;
		await tx`INSERT INTO web_space_runs (team_id, owner_id, space_id, el, task_id)
			VALUES (${team}, ${owner}, ${space}, ${el}, ${task})`;
		return true;
	}

	/**
	 * Calls the knight of a task that nobody was called for yet. Its turn takes minutes, so nobody
	 * waits for it: a watch of his login goes on without the request, and the Space is told of the end.
	 */
	start(
		whose: Scope,
		{ space, el, task: id }: Started,
		{ book, speaker, login }: Pressing,
	): void {
		if (this.#starting.has(id)) return;
		const access = login();
		this.#starting.add(id);
		const watch = this.#watch(whose, space, el, book);
		void callKnight(id, { book, speaker }, access, this.host.agents.team)
			.catch((error: unknown) =>
				this.host.logger.warn(
					{
						...errorKind(error),
						...(error instanceof TaskLedgerError && { why: error.code }),
						space,
						task: id,
					},
					"a task of a Space did not start, or its login ended meanwhile",
				),
			)
			.finally(() => {
				watch.stop();
				access.close();
				this.#starting.delete(id);
				this.told(whose.owner, space);
			});
	}

	/** Tells the Space each time its part would say something else, for as long as the turn takes. */
	#watch({ team, owner }: Scope, space: string, el: Id, book: TaskLedgerView) {
		let off: (() => void) | undefined;
		let stopped = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let shown = "";
		const look = async () => {
			// A hint that comes from here on is about what this look may not see any more.
			timer = undefined;
			const runs = await this.follow({ team, owner }, space, book);
			const now = JSON.stringify(runs.get(el)?.run);
			if (stopped || now === shown) return;
			shown = now;
			this.told(owner, space);
		};
		const failed = (error: unknown) =>
			this.host.logger.warn(
				{ ...errorKind(error), space },
				"a task of a Space was not followed",
			);
		book
			.onStatusChange(() => {
				if (!stopped)
					timer ??= setTimeout(() => void look().catch(failed), LOOK_MS);
			})
			.then((ended) => {
				if (stopped) ended();
				else off = ended;
			})
			.catch(failed);
		return {
			stop() {
				stopped = true;
				clearTimeout(timer);
				off?.();
			},
		};
	}
}

async function lastOf(
	sql: SQL | TransactionSQL,
	{ team, owner }: Scope,
	space: string,
	el: Id,
): Promise<string | undefined> {
	const [row]: { task: string }[] =
		await sql`SELECT task_id AS task FROM web_space_runs
		WHERE team_id = ${team} AND owner_id = ${owner} AND space_id = ${space} AND el = ${el}
		ORDER BY at DESC, task_id DESC LIMIT 1`;
	return row?.task;
}

async function taskOf(
	book: TaskLedgerView,
	id: string,
): Promise<LedgerTask | undefined> {
	try {
		return await book.get(id);
	} catch (error) {
		if (
			error instanceof TaskLedgerError &&
			(error.code === "denied" || error.code === "not-found")
		)
			return undefined;
		throw error;
	}
}
