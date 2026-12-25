import type { SQL } from "bun";
import type { Logger } from "pi-roundtable";
import { errorKind } from "../pocket/error-kind.ts";
import type { Scope } from "../pocket/store.ts";
import { type ChosenRange, neededDays, shownDays } from "./source-days.ts";
import type { Id } from "./types.ts";

const PAUSE_MS = 30_000;
export interface SourceClock {
	now(): number;
	later(ms: number, tick: () => Promise<void>): () => void;
}
export const systemClock: SourceClock = {
	now: () => Date.now(),
	later(ms, tick) {
		const timer = setTimeout(tick, ms);
		return () => clearTimeout(timer);
	},
};

interface Pending {
	chosen: Map<string, number>;
	cancel?: () => void;
	after?: string;
}
const keyOf = ({ team, owner }: Scope, id: Id) =>
	JSON.stringify([team, owner, id]);

/** A pause belongs to one owner, not to the source. Only the read itself needs a lease. */
export class SourceFills {
	readonly #pending = new Map<string, Pending>();
	readonly #running = new Set<Promise<void>>();
	#stopped = false;
	constructor(
		private readonly host: { database: SQL; logger: Pick<Logger, "warn"> },
		private readonly clock: SourceClock,
		private readonly take: (
			whose: Scope,
			id: Id,
			days: number,
			after: string,
		) => Promise<"busy" | "taken" | undefined>,
	) {}

	choose(whose: Scope, id: Id, range: ChosenRange) {
		const days = shownDays(
			range.queries.map(([, query]) => query),
			id,
		);
		if (!days || this.#stopped) return;
		const key = keyOf(whose, id);
		const fill = this.#pending.get(key) ?? {
			chosen: new Map<string, number>(),
		};
		const at = JSON.stringify([range.space, range.version]);
		if (days > (fill.chosen.get(at) ?? 0)) {
			fill.chosen = new Map(fill.chosen);
			fill.chosen.set(at, days);
		}
		this.#pending.set(key, fill);
	}

	/** An explicit refresh replaces the pause, but keeps any chart range already requested. */
	interrupt(whose: Scope, id: Id) {
		const key = keyOf(whose, id);
		const fill = this.#pending.get(key);
		if (!fill) return;
		fill.cancel?.();
		this.#pending.set(key, { chosen: fill.chosen });
	}

	end(whose: Scope, id: Id) {
		const key = keyOf(whose, id);
		this.#pending.get(key)?.cancel?.();
		this.#pending.delete(key);
	}

	pause(whose: Scope, id: Id, after: string) {
		const key = keyOf(whose, id);
		const prior = this.#pending.get(key);
		if (this.#stopped || prior?.after === after || prior?.after === "open")
			return;
		prior?.cancel?.();
		const fill: Pending = { chosen: prior?.chosen ?? new Map(), after };
		this.#pending.set(key, fill);
		fill.cancel = this.clock.later(PAUSE_MS, async () => {
			const tick = async () => {
				const chosen = fill.chosen;
				const days = await neededDays(
					this.host.database,
					whose,
					id,
					chosen,
					this.host.logger,
				);
				if (this.#pending.get(key) !== fill) return;
				const result = days
					? await this.take(whose, id, days, after)
					: undefined;
				if (this.#pending.get(key) !== fill || result === "taken") return;
				this.end(whose, id);
				// A range chosen while we checked the old one still needs a turn.
				if (result === "busy" || chosen !== fill.chosen) {
					this.#pending.set(key, { chosen: fill.chosen });
					this.pause(whose, id, after);
				}
			};
			const work = tick().catch((error: unknown) => {
				if (this.#pending.get(key) === fill) this.end(whose, id);
				this.host.logger.warn(
					errorKind(error),
					"could not resume a Space source",
				);
			});
			this.#running.add(work);
			await work;
			this.#running.delete(work);
		});
	}

	async stop() {
		this.#stopped = true;
		for (const fill of this.#pending.values()) fill.cancel?.();
		this.#pending.clear();
		await Promise.all(this.#running);
	}
}
