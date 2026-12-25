import type { Id, Page } from "../types.ts";
import type { Pen } from "./draw-parts.ts";
import { titleOf } from "./draw-parts.ts";
import { idsIn } from "./draw-seen.ts";
import { fill, listed, type Say } from "./say.ts";

/** The most names in one sentence; what is over stands in a further one. */
const AT_ONCE = 5;

/** What the parts of a page are called in a sentence. */
export class Names {
	constructor(
		private readonly page: Page,
		private readonly pen: Pick<Pen, "state" | "schedule">,
		private readonly say: Say,
	) {}

	#title(id: Id): string | undefined {
		const el = this.page.els[id];
		const title = el && titleOf(el, this.pen);
		return title === "…" ? undefined : title;
	}
	/** By its title; what only holds others by theirs. */
	one(id: Id): string {
		const { page, say } = this;
		const title = this.#title(id);
		if (title !== undefined) return title;
		const inside = idsIn(page, page.els[id]?.children ?? []).flatMap(
			(id) => this.#title(id) ?? [],
		);
		if (inside.length) return listed([...new Set(inside)], say);
		return page.els[id]?.type === "Divider"
			? say("a line")
			: say("a part without a name");
	}
	/** Each by its name, without what only holds others that are named themselves. */
	of(ids: readonly Id[]): string[] {
		return ids.flatMap((id) => {
			const inside = idsIn(this.page, this.page.els[id]?.children ?? []);
			return this.#title(id) === undefined &&
				inside.some((id) => ids.includes(id))
				? []
				: this.one(id);
		});
	}

	static quoted(names: readonly string[], say: Say): string {
		return listed(
			names.map((name) => fill(say("“{name}”"), { name })),
			say,
		);
	}
	/** The sentence for these names, as often as it takes; none for none. */
	static each(names: readonly string[], words: string, say: Say): string[] {
		const said: string[] = [];
		for (let at = 0; at < names.length; at += AT_ONCE)
			said.push(
				fill(words, {
					parts: Names.quoted(names.slice(at, at + AT_ONCE), say),
				}),
			);
		return said;
	}
}
