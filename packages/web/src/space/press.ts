import type { SQL, TransactionSQL } from "bun";
import { type LedgerTask, TaskLedgerError } from "pi-roundtable";
import { missing } from "../app/task-http.ts";
import { createOnce } from "../app/task-requests.ts";
import { type ConsolePresentation, message } from "../features.ts";
import type { Scope } from "../pocket/store.ts";
import type { OpenSpace, SpaceAccess } from "./access.ts";
import { answerHead } from "./answers.ts";
import type { ScheduleAct, SpacePress, SpacePressed } from "./api-types.ts";
import type { Definitions, Live } from "./definitions.ts";
import { type KnightHost, knightsOf } from "./knights.ts";
import { isPart, refreshOf } from "./parts.ts";
import { leaveReceipt, markOf, receiptOf } from "./receipts.ts";
import { badRequest, SpaceError } from "./refusal.ts";
import type { Pressing, SpaceRuns } from "./runs.ts";
import type { Acted, NotedAct, SpaceSchedules } from "./schedules.ts";
import type { Shelving } from "./shelving.ts";
import type { Lease, SpaceSources } from "./sources.ts";
import type { Id, Press, SourceInfo, SpaceDef } from "./types.ts";

type TaskPress = Extract<Press, { do: "task" }>;
/** What an element does when it is pressed, as the live definition has it. */
type Effect =
	| { do: "refresh"; source: Id }
	| { do: "task"; press: TaskPress; page: string }
	| ScheduleEffect;
type ScheduleEffect = { do: ScheduleAct; schedule: string };

/** What a press finds: its first answer, an act it was about to do before, or what is to be done now. */
type Found =
	| { before: SpacePressed }
	| { before?: undefined; noted: NotedAct }
	| {
			before?: undefined;
			noted?: undefined;
			space: OpenSpace;
			live: Live;
			effect: Effect;
	  };

/** How often the same press looks for the end of its first. */
const AGAIN_MS = 100;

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
	shelving: Shelving;
	/** What the host's sources are called. */
	named: Readonly<Record<Id, SourceInfo>>;
	presentation: ConsolePresentation | undefined;
	/** The host, for the knights that a button may start. */
	knights: KnightHost;
}

/**
 * One person's presses. A press names an element and the version it stood in; what it does is read
 * from the live definition here, and only the owner of a Space gets this far. Its receipt is kept
 * together with what it did. Where another store does it, it is noted before and has its receipt
 * after, so that the same press finds out what became of it and does nothing twice.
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

	/** `anew`: what was noted of this press is known not to have been done. */
	async press(
		id: string,
		ask: SpacePress,
		anew = false,
	): Promise<SpacePressed> {
		const { requestId, version, el, act = null } = ask;
		const asked = markOf(id, "press", version, el, act);
		let lease: Lease | undefined;
		const found = await this.desk.sql.begin(async (tx) => {
			const found = await this.#find(tx, id, ask, asked, anew);
			if (!found.before && !found.noted) {
				const { effect } = found;
				if (effect.do === "refresh") {
					lease = await this.#lease(tx, effect.source);
					await leaveReceipt(tx, this.access, requestId, asked, {});
				} else if (effect.do !== "task")
					await this.desk.schedules.note(tx, this.access, requestId, asked, {
						schedule: effect.schedule,
						act: effect.do,
					});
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
		if (found.noted) {
			await this.access.recheck();
			return this.#goOn(id, ask, asked, found.noted);
		}
		const { effect, space, live } = found;
		if (effect.do === "refresh") return {};
		await this.access.recheck();
		return effect.do === "task"
			? this.#task(space, live.def, effect, ask, asked)
			: this.#act(id, effect, requestId, asked);
	}

	// ── Schedules ──

	async #act(
		id: string,
		{ schedule, do: act }: ScheduleEffect,
		requestId: string,
		asked: string,
	): Promise<SpacePressed> {
		const { schedules } = this.desk;
		let acted: Acted;
		try {
			acted = await schedules.act(this.access.me, schedule, act, requestId);
		} catch (error) {
			// A run keeps its refusal under the id, and any other act is as if it had not been asked for.
			if (error instanceof SpaceError && act !== "run")
				await schedules.forget(this.access, requestId);
			throw error;
		}
		return this.#acted(id, { ...acted, act }, requestId, asked);
	}

	async #acted(
		id: string,
		acted: Acted & { act: ScheduleAct },
		requestId: string,
		asked: string,
	): Promise<SpacePressed> {
		const { shelving } = this.desk;
		const late = await this.desk.sql.begin(async (tx) => {
			const { archivedAt } = await this.access.lock(tx, id);
			const { act, schedule } = acted;
			const late =
				archivedAt !== null &&
				act !== "run" &&
				(await shelving.pressed(tx, this.#whose, id, {
					name: `${schedule}`,
					act,
				}));
			await this.desk.schedules.remember(tx, this.#whose, acted, requestId);
			// The very same request at the same time did the same, and may have been first.
			if (!(await receiptOf(tx, this.access, requestId, asked)))
				await leaveReceipt(tx, this.access, requestId, asked, {});
			await this.access.check(tx);
			return late;
		});
		// The Space was archived meanwhile, and what it shows does not go on without it.
		if (late) await shelving.finish(this.#whose, id);
		return {};
	}

	/** The same press once more, of which only is known what it was about to do. */
	async #goOn(
		id: string,
		ask: SpacePress,
		asked: string,
		noted: NotedAct,
	): Promise<SpacePressed> {
		const { requestId } = ask;
		const { me } = this.access;
		const acted = await this.desk.schedules.became(me, noted, requestId);
		if (acted)
			return this.#acted(id, { ...acted, act: noted.act }, requestId, asked);
		if (noted.act === "run") return this.press(id, ask, true);
		// It was never done, or somebody has undone it since: he sees how it stands, and may press anew.
		if (!noted.fresh) throw new SpaceError("changed");
		await Bun.sleep(AGAIN_MS);
		return this.press(id, ask);
	}

	/** Locks the Space and finds what the press comes to; the right is asked first, and then the receipt. */
	async #find(
		tx: TransactionSQL,
		id: string,
		ask: SpacePress,
		asked: string,
		anew = false,
	): Promise<Found> {
		const space = await this.access.lock(tx, id);
		if (space.right !== "owner") throw missing();
		const before = await receiptOf<SpacePressed>(
			tx,
			this.access,
			ask.requestId,
			asked,
		);
		if (before) return { before };
		const noted = await this.desk.schedules.noted(
			tx,
			this.access,
			ask.requestId,
			asked,
		);
		if (noted && !anew) return { noted };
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
		const { runs } = this.desk;
		const { book } = this.pressing;
		const knights = await knightsOf(this.desk.knights);
		if (!knights.some(({ id }) => id === press.agent))
			throw new SpaceError("gone");
		const last = await runs.last(this.#whose, space.id, ask.el, book);
		const state = last.followed?.run.state;
		if (
			state === "starting" ||
			state === "checking" ||
			state === "running" ||
			state === "waiting"
		) {
			// It may be the task of this very press, which came to another host as well.
			const first = await this.desk.sql.begin((tx) =>
				receiptOf<SpacePressed>(tx, this.access, ask.requestId, asked),
			);
			if (first) return first;
			throw new SpaceError("running");
		}
		const brief = {
			title: press.title,
			description: this.#brief(space, def, press, page),
			assignee: press.agent,
		};
		// One that nobody came for yet is this one, unless the button says something else by now.
		const waiting = last.followed?.untouched ? last.followed.task : undefined;
		const is = (it: Pick<LedgerTask, "title" | "description" | "assignee">) =>
			it.title === brief.title &&
			it.description === brief.description &&
			it.assignee === brief.assignee;
		// Confirming the coordinator's findings gives a task other words. It is still what the button asked for.
		const asking = waiting?.history[0]?.change;
		const same =
			!!waiting &&
			(is(waiting) ||
				(!!book.reviewsNewTasks &&
					!!waiting.assignee &&
					asking?.kind === "create" &&
					is(asking)));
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

	/** Calls the knight, if the task still waits for one. */
	async #call(space: string, el: Id, task: string): Promise<void> {
		const { runs } = this.desk;
		const started = { space, el, task };
		const { book } = this.pressing;
		if (await runs.waits(this.#whose, started, book).catch(() => false))
			runs.start(this.#whose, started, this.pressing);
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
			return asked
				? `${query} (${JSON.stringify(answerHead(def, asked, named).name)})`
				: [];
		});
		return [
			text,
			filled(
				message(
					presentation,
					"Asked for in the Space {name} ({id}), on its page {page}.",
				),
				{ name: JSON.stringify(name), id, page: JSON.stringify(page) },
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
	const source = refreshOf(el);
	if (source) return { do: "refresh", source };
	const press = el.on?.press;
	if (press?.do === "task") return { do: "task", press, page: page.name };
	throw new SpaceError("changed");
}
