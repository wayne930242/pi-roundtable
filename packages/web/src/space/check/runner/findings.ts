import type { Id } from "../../types.ts";
import { type CheckFailure, REPORT } from "../types.ts";
import { Frozen, type Tab, until } from "./tab.ts";

type Found = Pick<CheckFailure, "check" | "said"> & {
	part?: Id | undefined;
	line?: number | undefined;
};

/** What went wrong so far. The same in another size or look is told once, with a picture of the first. */
export class Findings {
	readonly all: CheckFailure[] = [];
	picture: string | undefined;
	readonly #known = new Set<string>();
	constructor(
		private readonly page: Id,
		private readonly beside: readonly Id[] = [],
	) {}

	get full(): boolean {
		return this.all.length >= REPORT.failures;
	}
	async add(tab: Tab, { check, said, part, line }: Found): Promise<void> {
		if (part && this.beside.includes(part)) return;
		const known = JSON.stringify([check, part, said, line]);
		if (this.full || this.#known.has(known)) return;
		this.#known.add(known);
		this.all.push({
			check,
			page: this.page,
			...(part && { part }),
			...tab.view,
			said: said.slice(0, REPORT.said),
			...(line !== undefined && { line }),
		});
		if (this.all.length > 1) return;
		const picture = await tab.picture().catch(() => "");
		if (picture && picture.length <= REPORT.picture) this.picture = picture;
	}
	/** Whatever the page itself noted since it was opened. */
	async take(tab: Tab): Promise<void> {
		for (const fault of await tab.ask("faults")) await this.add(tab, fault);
	}
	/** A page can close a failed frame while Chromium is still inspecting it. */
	async during(
		tab: Tab,
		part: Id | undefined,
		work: () => Promise<void>,
	): Promise<void> {
		try {
			await work();
		} catch (error) {
			if (error instanceof Frozen)
				return this.add(tab, { check: "slow", part, said: error.message });
			if (
				part &&
				error instanceof Error &&
				error.message.endsWith(": Session with given id not found.")
			) {
				// The browser's detach and the host's onEnd can arrive in either order.
				// Without a failure of this very part the checker itself is still broken.
				const fault = await until(async () => {
					const ended = (await tab.ask("faults")).find(
						(one) =>
							one.part === part &&
							(one.check === "reaches_out" || one.check === "opens"),
					);
					if (!ended || (await tab.frameOf(part))) return undefined;
					return ended;
				}, 1_000);
				if (fault) return this.add(tab, fault);
			}
			throw error;
		}
	}
}
