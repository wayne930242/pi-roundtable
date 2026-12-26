import type { SQL } from "bun";
import type { Completions } from "pi-roundtable";
import { HttpError } from "../../app/api-http.ts";
import type { OwnerAppOptions } from "../../app/app-options.ts";
import { teamOf } from "../../pocket/access.ts";
import { errorKind } from "../../pocket/error-kind.ts";
import type { BuildStep, PlanFault } from "../api-types.ts";
import { cleanChecks } from "../check/sweep.ts";
import type { Definitions } from "../definitions.ts";
import { SpaceStore } from "../store.ts";
import type { SpaceSync } from "../sync.ts";
import { withAudience } from "./audience.ts";
import { CustomBuild } from "./custom-build.ts";
import { idsIn } from "./draw-seen.ts";
import { faultOf, fitting, runQueries } from "./fitness.ts";
import { knightWay, type OwnerWay } from "./knight-way.ts";
import { BUILDER } from "./limits.ts";
import { reopened } from "./login.ts";
import {
	PlanError,
	type Planned,
	RowGone,
	stepsOf,
	type TurnRow,
} from "./plan.ts";
import { askedOf, type Base, baseOf, think } from "./think.ts";
import {
	HeldTurn,
	lockTalk,
	replaceOthers,
	takeCut,
	talkName,
	wordsBefore,
} from "./turns.ts";
import { waitsFor } from "./unseen.ts";
import { untried } from "./untried.ts";
import { worldOf } from "./world.ts";

export interface BuilderHost {
	app: OwnerAppOptions;
	options: NonNullable<OwnerAppOptions["spaces"]>;
	completions: Completions;
	definitions: Definitions;
	sync: SpaceSync;
}

interface Run {
	turn: HeldTurn;
	stop: AbortController;
	done: Promise<void>;
}

/** What a step or a call of one run works with. */
interface Work {
	turn: HeldTurn;
	row: TurnRow;
	access: OwnerWay;
	signal: AbortSignal;
	onQueue(waiting: boolean): void;
}

/**
 * Does what the rows of `web_space_turns` say is to be done. A row belongs to one run at a time,
 * in whichever host process, for as long as that run gives signs of life; what is cut off is begun
 * anew, once. Nothing outside the row changes before the swap, so a run may end anywhere.
 */
export class BuilderRuns {
	readonly #runs = new Map<string, Run>();
	#sweeper: ReturnType<typeof setInterval> | undefined;
	#sweeping: Promise<void> | undefined;
	#stopCleaning: (() => Promise<void>) | undefined;
	#stopped = false;
	readonly #events = new EventTarget();
	get stopped() {
		return this.#stopped;
	}
	/** Also woken on shutdown so no job keeps polling from a closed host. */
	listen(id: string, wake: () => void) {
		this.#events.addEventListener(id, wake);
		this.#events.addEventListener("stop", wake);
		return () => {
			this.#events.removeEventListener(id, wake);
			this.#events.removeEventListener("stop", wake);
		};
	}
	constructor(private readonly host: BuilderHost) {}

	get #sql(): SQL {
		return this.host.app.database;
	}

	/** Takes up what an earlier process left, and from then on what another one leaves. */
	start(): void {
		this.#stopCleaning = cleanChecks((error) =>
			this.host.app.logger.warn(
				errorKind(error),
				"could not remove a stale check folder",
			),
		);
		const sweep = () => {
			this.#sweeping ??= this.#takeUp()
				.catch((error: unknown) => {
					this.host.app.logger.warn(
						errorKind(error),
						"the Builder's unfinished work was not looked for",
					);
				})
				.finally(() => {
					this.#sweeping = undefined;
				});
		};
		sweep();
		this.#sweeper = setInterval(sweep, BUILDER.sweepMs);
	}

	/** Ends every run of this process and lets go of its row, for the next one to go on with. */
	async stop(): Promise<void> {
		this.#stopped = true;
		this.#events.dispatchEvent(new Event("stop"));
		clearInterval(this.#sweeper);
		await this.#stopCleaning?.();
		await this.#sweeping;
		const runs = [...this.#runs.values()];
		for (const { stop } of runs) stop.abort(new RowGone("the host stops"));
		await Promise.allSettled(
			runs.map(async ({ turn, done }) => {
				await done;
				await turn.release(this.#sql);
			}),
		);
	}

	async #takeUp(): Promise<void> {
		const team = teamOf(this.host.app);
		if (!team) return;
		const { taken, failed, stopped } = await takeCut(this.#sql, team);
		for (const { id } of failed)
			this.host.app.logger.warn({ plan: id }, "a plan was cut off twice");
		for (const row of [...failed, ...stopped]) {
			this.host.sync.talked(row.owner, talkName(row));
			this.#events.dispatchEvent(new Event(row.id));
		}
		for (const { team, owner, id, by } of taken)
			this.begin(new HeldTurn({ team, owner }, id, by));
	}

	/** Works on a row that is this run's by now. */
	begin(turn: HeldTurn): void {
		if (this.#stopped) return;
		const stop = new AbortController();
		const done = this.#work(turn, stop).finally(() => {
			if (this.#runs.get(turn.id)?.turn === turn) this.#runs.delete(turn.id);
			this.#events.dispatchEvent(new Event(turn.id));
		});
		this.#runs.set(turn.id, { turn, stop, done });
	}

	/** He stopped it: what still runs for the row here ends at once. Elsewhere it finds out by itself. */
	halt(id: string): void {
		this.#runs.get(id)?.stop.abort(new RowGone("it was stopped"));
		this.#events.dispatchEvent(new Event(id));
	}

	async #work(turn: HeldTurn, stop: AbortController): Promise<void> {
		const began = performance.now();
		const beat = setInterval(() => {
			turn.beat(this.#sql).catch((error: unknown) => {
				// The database being away for a moment ends nothing: the lease is longer than a beat.
				if (error instanceof RowGone) stop.abort(error);
			});
		}, BUILDER.beatMs);
		const wall = setTimeout(
			() => stop.abort(new PlanError("queue_timeout")),
			BUILDER.wallMs,
		);
		let left = BUILDER.runMs;
		let since = began;
		const arm = () =>
			setTimeout(() => stop.abort(new PlanError("too_slow")), left);
		let limit: ReturnType<typeof setTimeout> | undefined = arm();
		const onQueue = (waiting: boolean) => {
			if (stop.signal.aborted) return;
			if (waiting && limit !== undefined) {
				clearTimeout(limit);
				limit = undefined;
				left -= performance.now() - since;
				if (left <= 0) stop.abort(new PlanError("too_slow"));
			} else if (!waiting && limit === undefined) {
				since = performance.now();
				limit = arm();
			}
		};
		let space: string | null = null;
		let made: string | undefined;
		let access: OwnerWay | undefined;
		const log = (state: string, more: object = {}) =>
			this.host.app.logger.info(
				{
					plan: turn.id,
					state,
					ms: Math.round(performance.now() - began),
					...more,
				},
				"a run of the Builder ended",
			);
		try {
			const row = await turn.read(this.#sql);
			space = talkName(row);
			const { grant, asked, login } = row.body;
			if (grant && (!asked || !grant.generation || login))
				throw new PlanError("signed_out");
			access =
				grant && asked
					? knightWay(this.host.app, turn.scope, asked.knight, grant.generation)
					: await reopened(this.host.app, turn.scope, login);
			await access.recheck();
			const work = { turn, row, access, signal: stop.signal, onQueue };
			const next =
				row.state === "thinking" ? await this.#think(work) : "building";
			if (next !== "building") log(next);
			else {
				if (row.state === "thinking") {
					work.row = await turn.read(this.#sql);
					this.host.sync.talked(turn.scope.owner, space);
				}
				made = await this.#build(work);
				log(made ? "live" : "open");
			}
		} catch (error) {
			const reason: unknown = stop.signal.aborted ? stop.signal.reason : error;
			if (reason instanceof RowGone) return log("gone");
			const why = this.#whyOf(reason, turn);
			log("failed", { why });
			const own = await turn.fail(this.#sql, why).catch((error: unknown) => {
				this.host.app.logger.warn(
					{ ...errorKind(error), plan: turn.id },
					"the end of a plan was not kept",
				);
				return false;
			});
			if (!own) return;
		} finally {
			clearInterval(beat);
			clearTimeout(wall);
			clearTimeout(limit);
			access?.close();
		}
		this.host.sync.talked(turn.scope.owner, space, made);
	}

	#whyOf(error: unknown, { id }: HeldTurn): PlanFault {
		if (error instanceof PlanError) return error.why;
		// Every refusal of a login, and nothing else here, is a 404.
		if (error instanceof HttpError && error.status === 404) return "signed_out";
		this.host.app.logger.warn(
			{ ...errorKind(error), plan: id },
			"a run of the Builder failed",
		);
		return "unavailable";
	}

	async #think({
		turn,
		row,
		access,
		signal,
	}: Work): Promise<"open" | "say" | "building"> {
		const { app, options, completions, definitions } = this.host;
		const talk = { ...turn.scope, space: row.space, draft: row.draft };
		const base = await baseOf(this.#sql, access, definitions, row.space);
		const world = await worldOf(app, turn.scope.owner);
		const asked = await askedOf(
			this.#sql,
			talk,
			turn.id,
			base,
			world,
			!!row.body.asked,
		);
		const thought = await think(asked, base, {
			sql: this.#sql,
			completions,
			model: options.builder?.model ?? this.#model(),
			calls: 0,
			presentation: app.presentation,
			signal,
			failed: (kind) => this.#noAnswer(kind, turn),
		});
		await access.recheck();
		return withAudience(
			app,
			access,
			row.body.grant ? row.space : null,
			async (tx, check) => {
				const space = await lockTalk(tx, access, row.space);
				let next: "say" | "open" | "building" = "say";
				if ("say" in thought) await turn.say(tx, thought.say);
				else {
					if (row.body.grant && space?.archivedAt)
						throw new PlanError("archived");
					if (row.body.grant && space?.cur !== base?.cur)
						throw new PlanError("moved");
					const waiting = row.body.grant
						? waitsFor(thought.plan, space, base?.def, await check())
						: undefined;
					if (row.body.grant && !waiting) {
						await turn.build(
							tx,
							thought.plan,
							base?.cur ?? null,
							stepsOf(thought.plan, !!options.check),
						);
						next = "building";
					} else {
						await turn.reach(tx, "open", thought, base?.cur ?? null, waiting);
						await replaceOthers(tx, talk, turn.id, !!row.body.grant);
						next = "open";
					}
				}
				await access.check(tx);
				signal.throwIfAborted();
				return next;
			},
		);
	}
	#model(): string {
		const { team } = this.host.app.agents;
		const name = team.coordinator();
		if (name === undefined) throw new PlanError("no_model");
		return team.modelOf(name).model;
	}

	/** The id of the Space that has it now; absent if the owner must press again. */
	async #build(work: Work): Promise<string | undefined> {
		const { turn, row, access, signal } = work;
		const { plan, steps } = row.body;
		if (!plan) throw new Error("there is no plan to build");
		// One that was cut off begins at its first step again, whichever it had come to.
		let { step: told } = row;
		const at = async (step: BuildStep) => {
			signal.throwIfAborted();
			if (step === told) return;
			if (row.body.grant)
				await this.#sql.begin(async (tx) => {
					await turn.step(tx, step);
					await access.check(tx);
				});
			else await turn.step(this.#sql, step);
			told = step;
			this.host.sync.talked(turn.scope.owner, talkName(row));
		};
		const custom = row.body.ready
			? undefined
			: await this.#custom(work, plan, at);
		let made: string | undefined;
		const take: Record<BuildStep, () => Promise<void>> = {
			write: async () => custom?.write(),
			join: () => this.#join(work, plan),
			try: async () => custom?.try(),
			swap: async () => {
				await access.recheck();
				const store = new SpaceStore(
					this.host.app,
					access,
					this.host.definitions,
				);
				const tried = custom?.tried ?? [];
				const live = await store.save(row.space, { do: "swap", turn, tried });
				made = live?.space;
			},
		};
		for (const step of steps ?? stepsOf(plan, !!custom)) {
			await at(step);
			await take[step]();
		}
		return made;
	}
	/** Undefined where the host has no browser to try a plan in. */
	async #custom(
		{ turn, row, access, signal, onQueue }: Work,
		plan: Planned,
		at: (step: BuildStep) => Promise<void>,
	): Promise<CustomBuild | undefined> {
		const { app, definitions, completions, options } = this.host;
		const { check, builder } = options;
		if (!check) return undefined;
		const base = await this.#drawnOn(access, definitions, row, plan.from);
		const words = await wordsBefore(
			this.#sql,
			{ ...turn.scope, space: row.space, draft: row.draft },
			turn.id,
		);
		const world = await worldOf(app, turn.scope.owner);
		return new CustomBuild(plan, base?.def, world, words.text, {
			sql: this.#sql,
			scope: turn.scope,
			completions,
			model: builder?.model ?? this.#model(),
			calls: 0,
			picture: (result) =>
				app.logger.info(
					{ plan: turn.id, result },
					"the Builder asked with a picture",
				),
			signal,
			onQueue,
			check,
			locale: app.presentation?.locale,
			at,
			failed: (kind) => this.#noAnswer(kind, turn),
			told: (id, { parts = [], ...of }) => {
				const page = plan.def.pages.findIndex((one) => one.id === id);
				const on = plan.def.pages[page];
				const ids = on ? idsIn(on, [...on.main, ...on.side]) : [];
				app.logger[of.broken || of.skipped ? "warn" : "info"](
					{
						plan: turn.id,
						page: page + 1,
						parts: parts.map((part) => ids.indexOf(part) + 1),
						...of,
					},
					of.skipped
						? "the check of a ready page ran out of time and was skipped"
						: of.broken
							? "the check of a page could not run"
							: "a page was tried in the sealed browser",
				);
			},
		});
	}
	#noAnswer(kind: object, { id }: HeldTurn): void {
		this.host.app.logger.warn(
			{ ...kind, plan: id },
			"the Builder's model gave no answer",
		);
	}

	/** Layer A once more, on the host as it is now. */
	async #join(
		{ turn, row, access, signal }: Work,
		plan: Planned,
	): Promise<void> {
		const { app, definitions } = this.host;
		const world = await worldOf(app, turn.scope.owner);
		const base = await this.#drawnOn(access, definitions, row, plan.from);
		if (!world.checker && untried(plan.def, base?.def).length)
			throw new PlanError("no_tester");
		const checked = fitting(plan.def, {
			...(base && { base: base.def }),
			past: base?.past ?? [],
			world,
		});
		if (!checked.ok) throw new PlanError(faultOf(checked.faults));
		await runQueries(this.#sql, checked.def, {
			sources: world.sources,
			ms: BUILDER.queryMs,
			signal,
		});
	}
	/** The version it was drawn on, though another may be live by now: the swap has a word for that. */
	async #drawnOn(
		access: OwnerWay,
		definitions: Definitions,
		{ space }: TurnRow,
		from: number | null,
	): Promise<Pick<Base, "def" | "past"> | undefined> {
		const base = await baseOf(this.#sql, access, definitions, space);
		if (!base || space === null || from === null || from === base.from)
			return base;
		const { owner } = access.scope;
		const def = await definitions.at(this.#sql, { id: space, owner }, from);
		if (!def) throw new PlanError("moved");
		return { def, past: [base.def, ...base.past] };
	}
}
