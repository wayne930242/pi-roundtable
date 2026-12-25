import type { SQL } from "bun";
import type { Completions } from "pi-roundtable";
import { HttpError } from "../../app/api-http.ts";
import type { OwnerAppOptions } from "../../app/app-options.ts";
import { teamOf } from "../../pocket/access.ts";
import { errorKind } from "../../pocket/error-kind.ts";
import type { SpaceAccess } from "../access.ts";
import type { PlanFault } from "../api-types.ts";
import type { Definitions } from "../definitions.ts";
import { SpaceStore } from "../store.ts";
import type { SpaceSync } from "../sync.ts";
import { faultOf, fitting, runQueries } from "./fitness.ts";
import { BUILDER } from "./limits.ts";
import { reopened } from "./login.ts";
import { PlanError, RowGone, STEPS, type Step, type TurnRow } from "./plan.ts";
import { askedOf, type Base, baseOf, think } from "./think.ts";
import { HeldTurn, lockTalk, replaceOthers, takeCut } from "./turns.ts";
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
	access: SpaceAccess;
	signal: AbortSignal;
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
	#stopped = false;
	constructor(private readonly host: BuilderHost) {}

	get #sql(): SQL {
		return this.host.app.database;
	}

	/** Takes up what an earlier process left, and from then on what another one leaves. */
	start(): void {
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
		clearInterval(this.#sweeper);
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
		const { taken, failed } = await takeCut(this.#sql, team);
		for (const { owner, space, id } of failed) {
			this.host.app.logger.warn({ plan: id }, "a plan was cut off twice");
			this.host.sync.talked(owner, space);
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
		});
		this.#runs.set(turn.id, { turn, stop, done });
	}

	/** He stopped it: what still runs for the row here ends at once. Elsewhere it finds out by itself. */
	halt(id: string): void {
		this.#runs.get(id)?.stop.abort(new RowGone("it was stopped"));
	}

	async #work(turn: HeldTurn, stop: AbortController): Promise<void> {
		const began = performance.now();
		const beat = setInterval(() => {
			turn.beat(this.#sql).catch((error: unknown) => {
				// The database being away for a moment ends nothing: the lease is longer than a beat.
				if (error instanceof RowGone) stop.abort(error);
			});
		}, BUILDER.beatMs);
		const limit = setTimeout(
			() => stop.abort(new PlanError("too_slow")),
			BUILDER.runMs,
		);
		let space: string | null = null;
		let made: string | undefined;
		let access: SpaceAccess | undefined;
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
			space = row.space;
			access = await reopened(this.host.app, turn.scope, row.body.login);
			await access.recheck();
			const work = { turn, row, access, signal: stop.signal };
			if (row.state === "thinking") log(await this.#think(work));
			else {
				made = await this.#build(work);
				log("live");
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

	async #think({ turn, row, access, signal }: Work): Promise<"open" | "say"> {
		const { app, options, completions, definitions } = this.host;
		const talk = { ...turn.scope, space: row.space };
		const base = await baseOf(this.#sql, access, definitions, row.space);
		const world = await worldOf(app, turn.scope.owner);
		const asked = await askedOf(this.#sql, talk, turn.id, base, world);
		const thought = await think(asked, base, {
			sql: this.#sql,
			completions,
			model: options.builder?.model ?? this.#model(),
			presentation: app.presentation,
			signal,
			failed: (kind) =>
				app.logger.warn(
					{ ...kind, plan: turn.id },
					"the Builder's model gave no answer",
				),
		});
		await access.recheck();
		await this.#sql.begin(async (tx) => {
			await lockTalk(tx, access, row.space);
			if ("say" in thought) await turn.say(tx, thought.say);
			else {
				await turn.reach(tx, "open", thought, base?.cur ?? null);
				await replaceOthers(tx, talk, turn.id);
			}
			await access.check(tx);
			signal.throwIfAborted();
		});
		return "say" in thought ? "say" : "open";
	}
	#model(): string {
		const { team } = this.host.app.agents;
		const name = team.coordinator();
		if (name === undefined) throw new PlanError("no_model");
		return team.modelOf(name).model;
	}

	/** The id of the Space that has it now. */
	async #build(work: Work): Promise<string> {
		const { turn, row, access, signal } = work;
		let made = "";
		const take: Record<Step, () => Promise<void>> = {
			join: () => this.#join(work),
			swap: async () => {
				await access.recheck();
				const store = new SpaceStore(this.#sql, access, this.host.definitions);
				const live = await store.save(row.space, { do: "swap", turn });
				made = live.space;
			},
		};
		// One that was cut off begins at its first step again, whichever it had come to.
		let { step: told } = row;
		for (const step of STEPS) {
			signal.throwIfAborted();
			if (step !== told) {
				await turn.step(this.#sql, step);
				told = step;
				this.host.sync.talked(turn.scope.owner, row.space);
			}
			await take[step]();
		}
		return made;
	}

	/** Layer A once more, on the host as it is now. */
	async #join({ turn, row, access, signal }: Work): Promise<void> {
		const { plan } = row.body;
		if (!plan) throw new Error("there is no plan to build");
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
		access: SpaceAccess,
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
