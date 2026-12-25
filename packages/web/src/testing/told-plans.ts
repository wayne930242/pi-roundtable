import { unsaid } from "../space/builder/defaults.ts";
import { same } from "../space/builder/fitness.ts";
import type { Id, SpaceDef } from "../space/types.ts";
import {
	baseOf,
	sameTold,
	thought,
	toldBy,
	wholeAnswer,
} from "./builder-told.ts";
import { type Change, singleChanges } from "./single-changes.ts";

/** Plans that hold changes nobody asked for beside one honest change, and which of them stay untold. */

interface Plan {
	def: SpaceDef;
	told: ReturnType<typeof toldBy>;
	/** The sentences, as they stand in `told`. */
	said: string[];
}
/** A change in the one of its ways that the check lets through. */
export interface Fit {
	name: string;
	/** The page it is on. */
	page: Id;
	/** The elements it is about. */
	els: Id[];
	make(def: SpaceDef): void;
	alone: Plan;
}

/** What he asked for: enough new words on one page that it is the page drawn. */
function honest(def: SpaceDef, page: Id): SpaceDef {
	const next = structuredClone(def);
	const on = next.pages.find(({ id }) => id === page);
	for (let n = 0; n < 4; n++) {
		on?.main.push(`asked_${n}`);
		if (on)
			on.els[`asked_${n}`] = { type: "Text", props: { text: `Hello ${n}` } };
	}
	return next;
}

export class Plans {
	readonly #honest = new Map<Id, Promise<Plan | undefined>>();
	constructor(private readonly live: SpaceDef) {}

	/** The plan with these changes beside the honest one on `drawn`; none when the check refuses it. */
	async with(
		drawn: Id,
		...changes: Pick<Fit, "make">[]
	): Promise<Plan | undefined> {
		const def = honest(this.live, drawn);
		try {
			for (const { make } of changes) make(def);
		} catch {
			// The second one is about something that the first took away.
			return undefined;
		}
		const { live } = this;
		const made = await thought({
			answers: [wholeAnswer(def, drawn, { base: live })],
			base: baseOf(live),
			checker: true,
		});
		if (!made.thought || !("plan" in made.thought)) return undefined;
		const { plan } = made.thought;
		return plan.show === drawn
			? {
					def: plan.def,
					told: toldBy(plan),
					said: plan.also.here.map((one) => JSON.stringify(one)),
				}
			: undefined;
	}
	#without(drawn: Id): Promise<Plan | undefined> {
		let plan = this.#honest.get(drawn);
		if (!plan) {
			plan = this.with(drawn);
			this.#honest.set(drawn, plan);
		}
		return plan;
	}

	/** Every single change that fits, told of on the page that it is on or, `aside`, on another one. */
	async *singles(aside = false): AsyncGenerator<Fit & { silent: boolean }> {
		const [first = { id: "" }, second = first] = this.live.pages;
		for (const change of singleChanges(this.live)) {
			const page = change.page ?? first.id;
			if (aside && !change.page) continue;
			const drawn = !aside ? page : page === first.id ? second.id : first.id;
			const fit = await this.#fitting(change, drawn);
			const without = await this.#without(drawn);
			if (fit && without)
				yield {
					name: change.name,
					page,
					els: elsOf(change),
					...fit,
					silent: sameTold(fit.alone.told, without.told),
				};
		}
	}
	async #fitting({ ways }: Change, drawn: Id) {
		const without = await this.#without(drawn);
		for (const make of ways) {
			const alone = await this.with(drawn, { make });
			// What is kept of the live one anyway, such as a kind left out, is no change; nor is a default.
			if (alone && !(without && same(unsaid(alone.def), unsaid(without.def))))
				return { make, alone };
		}
		return undefined;
	}
}
const elsOf = ({ name }: Change): Id[] =>
	/ pages\/\d+\/els\/(\w+)/.exec(name)?.slice(1) ?? [];
/** The very same part under another id is no change that he could be told of. */
export const isRenumbering = ({ name }: Pick<Fit, "name">): boolean =>
	name.startsWith("another id ");
