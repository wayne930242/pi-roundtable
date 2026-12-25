import type { Id, Page } from "../types.ts";
import type { Pen } from "./draw-parts.ts";
import { titleOf } from "./draw-parts.ts";
import { idsIn } from "./draw-seen.ts";
import { fill, type Say, shortly } from "./say.ts";

/** What the parts of a page are called in a sentence. */
export class Names {
	constructor(
		private readonly page: Page,
		private readonly pen: Pick<Pen, "state" | "schedule">,
		private readonly say: Say,
	) {}

	/** Its own; none for what only arranges others. */
	title(id: Id): string | undefined {
		const el = this.page.els[id];
		// A sentence with blanks makes a poor name. Prefer the heading above it.
		if (el && !el.props.title && typeof el.props.text === "object") {
			let child = id;
			const parts = Object.entries(this.page.els);
			for (let n = 0; n < parts.length; n++) {
				const parent = parts.find(([, box]) => box.children?.includes(child));
				if (!parent) break;
				const [key, box] = parent;
				if (typeof box.props.title === "string") return box.props.title;
				child = key;
			}
		}
		const title = el && titleOf(el, this.pen);
		return title === "…" ? undefined : title;
	}
	/** By its title; what only holds others by theirs. */
	one(id: Id): string {
		const { page, say } = this;
		const title = this.title(id);
		if (title !== undefined) return title;
		const inside = idsIn(page, page.els[id]?.children ?? []).flatMap(
			(id) => this.title(id) ?? [],
		);
		if (inside.length) return shortly([...new Set(inside)], say);
		return page.els[id]?.type === "Divider"
			? say("a line")
			: say("a part without a name");
	}
	/** Each by its name, without what only holds others when every one of them is named itself. */
	of(ids: readonly Id[]): string[] {
		const all = (id: Id): boolean => {
			const { children = [] } = this.page.els[id] ?? {};
			return (
				this.title(id) === undefined &&
				children.length > 0 &&
				children.every((id) => ids.includes(id) || all(id))
			);
		};
		return ids.flatMap((id) => (all(id) ? [] : this.one(id)));
	}

	static atTimes(names: readonly string[], say: Say, quoted = false): string {
		const unique = [...new Set(names)];
		return shortly(
			quoted ? unique.map((name) => fill(say("“{name}”"), { name })) : unique,
			say,
			3,
		);
	}

	static quoted(names: readonly string[], say: Say): string {
		return shortly(
			names.map((name) => fill(say("“{name}”"), { name })),
			say,
		);
	}
	/** The sentence for these names; none for none. */
	static each(names: readonly string[], words: string, say: Say): string[] {
		return names.length
			? [fill(words, { parts: Names.quoted(names, say) })]
			: [];
	}
}
