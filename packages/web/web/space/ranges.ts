import type { SpaceData } from "../../src/api-types.ts";
import type { Id, QueryAnswer } from "../../src/space/types.ts";
import { translate as t } from "../lib/messages.ts";
import type { PocketServer } from "../lib/pocket-server.ts";
import { toast } from "../lib/toast.ts";

interface Look {
	query: Id;
	/** What he chose; undefined for the query's own number of days. */
	days: number | undefined;
	/** What is drawn, which is what he chose as soon as it is here. */
	drawn?: { days: number; answer: QueryAnswer } | undefined;
}

/** The other numbers of days that charts are looked at over. */
export class Ranges {
	readonly #looks = new Map<Id, Look>();
	constructor(
		private readonly space: string,
		private readonly server: PocketServer,
		private readonly changed: () => void,
	) {}

	chosen(el: Id): number | undefined {
		return this.#looks.get(el)?.days;
	}
	/** Whether what is drawn is not what he chose yet. */
	waits(el: Id): boolean {
		const look = this.#looks.get(el);
		return look !== undefined && look.days !== look.drawn?.days;
	}
	/** None: the page's own answer is the one to draw. */
	answer(el: Id, query: Id): QueryAnswer | undefined {
		const look = this.#looks.get(el);
		return look?.query === query ? look.drawn?.answer : undefined;
	}

	/** The choice stands at once; the chart follows when its numbers are here. */
	async look(el: Id, query: Id, days: number, own: boolean): Promise<void> {
		const before = this.#looks.get(el);
		const look: Look = {
			query,
			days: own ? undefined : days,
			drawn: own ? undefined : before?.drawn,
		};
		this.#looks.set(el, look);
		this.changed();
		if (!own) await this.#read(el, look, before);
	}
	/** Reads again what is drawn, after a change of the records. */
	again(): void {
		for (const [el, look] of this.#looks)
			if (look.days !== undefined) void this.#read(el, look, look);
	}

	async #read(el: Id, look: Look, before: Look | undefined): Promise<void> {
		const { query, days } = look;
		if (days === undefined) return;
		try {
			const { answers } = await this.server.ask<SpaceData>(
				`spaces/${this.space}/data?q=${query}&days=${days}`,
			);
			const answer = answers[query];
			if (!answer) throw new Error("no answer");
			// He chose something else meanwhile.
			if (this.#looks.get(el) !== look) return;
			look.drawn = { days, answer };
		} catch {
			// What was drawn stays drawn when it is only read again.
			if (this.#looks.get(el) !== look || before === look) return;
			if (before) this.#looks.set(el, before);
			else this.#looks.delete(el);
			toast(t("Those days could not be read."), "danger");
		}
		this.changed();
	}
}
