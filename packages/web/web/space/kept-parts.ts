import { readingOf } from "../../src/space/part-input.ts";
import type { Id, SpaceDef } from "../../src/space/types.ts";
import type { Device } from "./device.ts";
import type { LeftWords } from "./left-words.ts";

interface Kept {
	text: string;
	/** What the same part kept on other pages. */
	beside?: string[];
}

/** Text still on the device, including copies outside the open Space. */
export function unreadPartText(device: Device, name: string): string[] {
	const copies = device.read(name, true) as (Kept | null)[];
	return copies.flatMap((copy) =>
		copy ? [copy.text, ...(copy.beside ?? [])].filter(Boolean) : [],
	);
}

/** Device copies use a colon to separate two tabs. A legacy id alone matches no reading. */
export function draftKey(def: SpaceDef | undefined, id: Id): string {
	const part = def?.pages.find((page) => page.els[id]?.type === "Custom")?.els[
		id
	];
	if (!def || !part) return "";
	const scope = readingOf(def, part.props.reads as Id[]);
	return `${id}/${scope.replaceAll("%", "%25").replaceAll(":", "%3A")}`;
}

/** What the custom parts of a Space asked to keep: words he typed there and has not saved. */
export class KeptParts {
	readonly #now = new Map<Id, Kept>();
	readonly #name: string;
	constructor(
		space: string,
		private readonly device: Device,
	) {
		this.#name = `${space}/kept/`;
	}

	#of(el: Id): Kept {
		let kept = this.#now.get(el);
		if (!kept) {
			const copies = this.device.read(this.#name + el) as (Kept | null)[];
			const [text = "", ...beside] = new Set(
				copies.flatMap((copy) => [copy?.text, ...(copy?.beside ?? [])]),
			);
			kept = { text, beside: beside.flatMap((one) => one || []) };
			this.#now.set(el, kept);
		}
		return kept;
	}
	#put(el: Id, kept: Kept): void {
		this.#now.set(el, kept);
		const name = this.#name + el;
		if (kept.text || kept.beside?.length) this.device.keep(name, kept);
		else this.device.drop(name);
	}

	text(el: Id): string {
		return this.#of(el).text;
	}
	keep(el: Id, text: string): void {
		const kept = this.#of(el);
		if (text !== kept.text) this.device.onEdit?.("custom");
		this.#put(el, { ...kept, text });
	}
	/** The parts something is kept for. */
	#els(): Id[] {
		const kept = this.device
			.names(this.#name)
			.map((name) => name.slice(this.#name.length));
		return [...new Set([...kept, ...this.#now.keys()])];
	}
	/** The words that no part of this version gets. */
	left(def: SpaceDef): LeftWords[] {
		const isThere = (el: Id) => el === draftKey(def, el.split("/", 1)[0] ?? "");
		return this.#els().flatMap((el) => {
			const { text, beside = [] } = this.#of(el);
			const others = beside.map((one) => ({
				key: `${el}/${one}`,
				text: one,
				letGo: () =>
					this.#put(el, {
						text: this.text(el),
						beside: beside.filter((other) => other !== one),
					}),
			}));
			return isThere(el) || !text
				? others
				: [{ key: el, text, letGo: () => this.keep(el, "") }, ...others];
		});
	}
	texts(): string[] {
		return this.#els().flatMap((el) => {
			const { text, beside = [] } = this.#of(el);
			return [text, ...beside].filter(Boolean);
		});
	}
	held(): string[] {
		return this.#els().flatMap((el) => {
			const { text, beside } = this.#of(el);
			return text || beside?.length ? this.#name + el : [];
		});
	}
	clear(): void {
		for (const el of this.#els()) this.#put(el, { text: "" });
	}
}
