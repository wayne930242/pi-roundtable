import type { SQL, TransactionSQL } from "bun";
import { TaskLedgerError } from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { missing } from "../app/task-http.ts";
import { createOnce } from "../app/task-requests.ts";
import { type ConsolePresentation, message } from "../features.ts";
import type { Scope } from "../pocket/store.ts";
import type { OpenSpace, SpaceAccess } from "./access.ts";
import { answerHead } from "./answers.ts";
import type { ScheduleAct, SpacePress, SpacePressed } from "./api-types.ts";
import type { Definitions, Live } from "./definitions.ts";
import { isPart } from "./parts.ts";
import { leaveReceipt, markOf, receiptOf } from "./receipts.ts";
import { badRequest, SpaceError } from "./refusal.ts";
import type { Pressing, SpaceRuns } from "./runs.ts";
import type { SpaceSchedules } from "./schedules.ts";
import type { Lease, SpaceSources } from "./sources.ts";
import type { Id, Press, SourceInfo, SpaceDef } from "./types.ts";

type TaskPress = Extract<Press, { do: "task" }>;
/** What an element does when it is pressed, as the live definition has it. */
type Effect =
	| { do: "refresh"; source: Id }
	| { do: "task"; press: TaskPress; page: string }
	| { do: ScheduleAct; schedule: string };

/** What a press finds: its first answer, or what is to be done now. */
type Found =
	| { before: SpacePressed; space: OpenSpace }
	| { before?: undefined; space: OpenSpace; live: Live; effect: Effect };

/** Undoes the making of a task for a request that was answered meanwhile. */
class Answered extends Error {
	constructor(readonly pressed: SpacePressed) {
		super("answered before");
	}
}

/** What the presses work with. */
export interface PressDesk {
	sql: SQL;
	definitions: Definitions;
	sources: SpaceSources;
	runs: SpaceRuns;
	schedules: SpaceSchedules;
	/** What the host's sources are called. */
	named: Readonly<Record<Id, SourceInfo>>;
	presentation: ConsolePresentation | undefined;
	agents: OwnerAppOptions["agents"];
}

/**
 * One person's presses. A press names an element and the version it stood in; what it does is read
 * from the live definition here, and only the owner of a Space gets this far. Its receipt is kept
 * together with what it did, or, where another store did it, after an act that comes to the same
 * when it is done again under the same id.
 */
export class Presses {
	readonly #whose: Scope;
	constructor(
		private readonly desk: PressDesk,
		private readonly access: SpaceAccess,
		private readonly pressing: Pressing,
	) {
		this.#whose = { team: access.team, owner: access.me };
	}

	async press(id: string, ask: SpacePress): Promise<SpacePressed> {
		const { requestId, version, el, act = null } = ask;
		const asked = markOf(id, "press", version, el, act);
		let lease: Lease | undefined;
		const found = await this.desk.sql.begin(async (tx) => {
			const found = await this.#find(tx, id, ask, asked);
			if (!found.before && found.effect.do === "refresh") {
				lease = await this.#lease(tx, found.effect.source);
				await leaveReceipt(tx, this.access, requestId, asked, {});
			}
			await this.access.check(tx);
			return found;
		});
		if (lease) this.desk.sources.fetch(lease);
		if (found.before) {
			// It may be that only the making of its task was kept, or that its knight never came.
			if (found.before.task) await this.#call(id, el, found.before.task);
			return found.before;
		}
		const { effect, space, live } = found;
		if (effect.do === "refresh") return {};
		await this.access.recheck();
		if (effect.do === "task")
			return this.#task(space, live.def, effect, ask, asked);
		const schedule = await this.desk.schedules.act(
			this.access.me,
			effect.schedule,
			effect.do,
			requestId,
		);
		await this.desk.sql.begin(async (tx) => {
			await this.access.lock(tx, id);
			if (effect.do === "run")
				await this.desk.schedules.remember(
					tx,
					this.#whose,
					schedule,
					requestId,
				);
			// The very same request at the same time did the same, and may have been first.
			if (!(await receiptOf(tx, this.access, requestId, asked)))
				await leaveReceipt(tx, this.access, requestId, asked, {});
			await this.access.check(tx);
		});
		return {};
	}

	/** Locks the Space and finds what the press comes to; the right is asked first, and then the receipt. */
	async #find(
		tx: TransactionSQL,
		id: string,
		ask: SpacePress,
		asked: string,
	): Promise<Found> {
		const space = await this.access.lock(tx, id);
		if (space.right !== "owner") throw missing();
		const before = await receiptOf<SpacePressed>(
			tx,
			this.access,
			ask.requestId,
			asked,
		);
		if (before) return { before, space };
		if (space.archivedAt) throw new SpaceError("archived");
		const live = await this.desk.definitions.live(tx, space);
		if (live.version !== ask.version) throw new SpaceError("changed");
		return { space, live, effect: effectOf(live.def, ask) };
	}

	async #lease(tx: TransactionSQL, source: Id): Promise<Lease | undefined> {
		const { named, sources } = this.desk;
		if (!Object.hasOwn(named, source)) throw new SpaceError("gone");
		const lease = await sources.lease(tx, this.#whose, source, "now");
		if (lease === "busy") throw new SpaceError("running");
		return lease;
	}

	// ── Tasks ──

	async #task(
		space: OpenSpace,
		def: SpaceDef,
		{ press, page }: Extract<Effect, { do: "task" }>,
		ask: SpacePress,
		asked: string,
	): Promise<SpacePressed> {
		const { runs, agents } = this.desk;
		const { book } = this.pressing;
		// One that only takes people in is no choice for a task on the board either, and never starts it.
		if (agents.directory.isFixedEntry?.(press.agent))
			throw new SpaceError("gone");
		const last = await runs.last(this.#whose, space.id, ask.el, book);
		const state = last.followed?.run.state;
		if (state === "starting" || state === "running" || state === "waiting")
			throw new SpaceError("running");
		const brief = {
			title: press.title,
			description: this.#brief(space, def, press, page),
			assignee: press.agent,
		};
		// One that nobody came for yet is this one, unless the button says something else by now.
		const waiting = last.followed?.untouched ? last.followed.task : undefined;
		const same =
			waiting?.title === brief.title &&
			waiting.description === brief.description &&
			waiting.assignee === brief.assignee;
		const pressed =
			waiting && same
				? await this.#again(space.id, ask, asked, waiting.id)
				: await this.#make(space.id, ask, asked, brief, last.id);
		if (pressed.task) await this.#call(space.id, ask.el, pressed.task);
		return pressed;
	}

	/** A receipt for a task that is there already. */
	#again(
		space: string,
		ask: SpacePress,
		asked: string,
		task: string,
	): Promise<SpacePressed> {
		return this.desk.sql.begin(async (tx) => {
			const { before } = await this.#find(tx, space, ask, asked);
			if (!before)
				await leaveReceipt(tx, this.access, ask.requestId, asked, { task });
			await this.access.check(tx);
			return before ?? { task };
		});
	}

	/** Makes the task together with its receipt and the note of which element started it, or none of them. */
	async #make(
		space: string,
		ask: SpacePress,
		asked: string,
		brief: { title: string; description: string; assignee: string },
		after: string | undefined,
	): Promise<SpacePressed> {
		const { me } = this.access;
		let made: string | undefined;
		const create = createOnce(this.pressing.book, me, ask.requestId);
		try {
			const { id } = await create({ ...brief, work: {} }, async (tx, task) => {
				if (!task) return false;
				const { before } = await this.#find(tx, space, ask, asked);
				if (before) throw new Answered(before);
				const place = { space, el: ask.el, task };
				if (!(await this.desk.runs.keep(tx, this.#whose, place, after)))
					throw new SpaceError("running");
				await leaveReceipt(tx, this.access, ask.requestId, asked, { task });
				await this.access.check(tx);
				made = task;
				return true;
			});
			// The id made another task before, on the board and not here.
			if (id !== made) throw new SpaceError("reused");
			return { task: id };
		} catch (error) {
			if (error instanceof Answered) return error.pressed;
			if (!(error instanceof TaskLedgerError)) throw error;
			// The ledger takes no task for a knight that is not there.
			if (error.code === "invalid") throw new SpaceError("gone");
			throw missing();
		}
	}

	/** Calls the knight, if nobody came for the task and nobody is on the way. */
	async #call(space: string, el: Id, task: string): Promise<void> {
		const { runs } = this.desk;
		if (await runs.waits(task, this.pressing.book).catch(() => false))
			runs.start(this.#whose, { space, el, task }, this.pressing);
	}

	/** What the knight is told: names, and the way to the numbers, but none of them. */
	#brief(
		{ id, name }: OpenSpace,
		def: SpaceDef,
		{ text, reads }: TaskPress,
		page: string,
	): string {
		const { presentation, named } = this.desk;
		const queries = reads.flatMap((query) => {
			const asked = def.queries[query];
			return asked ? `${query} (${answerHead(def, asked, named).name})` : [];
		});
		return [
			text,
			filled(
				message(
					presentation,
					"Asked for in the Space “{name}” ({id}), on its page “{page}”.",
				),
				{ name, id, page },
			),
			...(queries.length
				? [
						filled(
							message(
								presentation,
								"Read its numbers with space_read. Its queries: {queries}.",
							),
							{ queries: queries.join(", ") },
						),
					]
				: []),
		].join("\n\n");
	}
}

/** Puts the words in their places, each as it is. */
const filled = (text: string, words: Readonly<Record<string, string>>) =>
	text.replace(/\{(\w+)\}/g, (whole, word: string) => words[word] ?? whole);

/** What the element does; the page has no say in it but for which control of a schedule he pressed. */
function effectOf(def: SpaceDef, { el: id, act }: SpacePress): Effect {
	const page = def.pages.find(({ els }) => Object.hasOwn(els, id));
	const el = page?.els[id];
	if (!page || !el) throw new SpaceError("changed");
	if (isPart("Schedule")(el)) {
		if (!act) throw badRequest();
		return { do: act, schedule: el.props.schedule };
	}
	if (act) throw badRequest();
	if (isPart("Numbers")(el) && el.props.refresh)
		return { do: "refresh", source: el.props.refresh };
	const press = el.on?.press;
	if (press?.do === "refresh") return { do: "refresh", source: press.source };
	if (press?.do === "task") return { do: "task", press, page: page.name };
	throw new SpaceError("changed");
}
