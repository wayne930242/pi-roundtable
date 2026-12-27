import type { ServerFrame } from "../../src/api-types.ts";
import type { VaultUse, VaultUsesPage } from "../../src/vault/types.ts";
import css from "../styles/vault-uses.css" with { type: "text" };
import { ApiFailure } from "./api.ts";
import { store } from "./app-store.ts";
import { frameListeners } from "./frame-taps.ts";
import { installStyle } from "./lazy-style.ts";
import type { PocketBook } from "./pocket-book.ts";
import { navigate } from "./router.ts";
import { signal } from "./signal.ts";

export type Decision = "work" | "once" | "decline" | "stop";
export interface Card {
	use: VaultUse;
	ended?: VaultUse["consent"];
	/** The latest read under an ended consent whose answer was held back. */
	held?: VaultUse;
}
const live = ({ use }: Card) =>
	!!use.consent || use.state === "waiting" || use.state === "sending";

/** One desk per login. The live list drops completed uses; only a page that saw one asks for its result. */
export class VaultDesk {
	readonly changed = signal();
	readonly pending = new Set<string>();
	readonly failed = new Set<string>();
	revision = 0;
	cards: Card[] = [];
	target: string | undefined;
	#generation = 0;
	#closed = false;
	#expiry: ReturnType<typeof setTimeout> | undefined;
	#off: () => void;
	constructor(readonly book: PocketBook) {
		installStyle("vault-uses", css);
		frameListeners.add(this.#frame);
		let connects = store.getState().connects;
		this.#off = store.subscribe(() => {
			if (connects !== store.getState().connects) {
				connects = store.getState().connects;
				this.#refresh();
			}
		});
		document.addEventListener("visibilitychange", this.#back);
		window.addEventListener("online", this.#back);
		this.#refresh();
	}
	/** Whether the use still waits, runs or may be stopped. */
	readonly live = live;
	get waiting() {
		return this.cards.filter(
			(card) => card.use.state === "waiting" && card.use.ask,
		);
	}
	#frame = (frame: ServerFrame) => {
		if (frame.type === "pocket" && "uses" in frame && frame.uses)
			this.#refresh();
	};
	#back = () => {
		if (document.visibilityState !== "hidden") {
			this.#publish();
			this.#refresh();
		}
	};
	close() {
		this.#closed = true;
		this.#generation++;
		clearTimeout(this.#expiry);
		this.#off();
		frameListeners.delete(this.#frame);
		document.removeEventListener("visibilitychange", this.#back);
		window.removeEventListener("online", this.#back);
		this.cards = [];
	}
	jump(id: string) {
		this.target = id;
		navigate("");
		this.#publish();
	}
	#publish() {
		if (this.#closed) return;
		clearTimeout(this.#expiry);
		let next = Infinity;
		this.cards = this.cards.map((card) => {
			const { use } = card;
			if (use.state !== "waiting") return card;
			const ms = Date.parse(use.expiresAt) - Date.now();
			if (ms > 0) {
				next = Math.min(next, ms);
				return card;
			}
			const { ask: _, ...expired } = use;
			return { use: { ...expired, state: "expired" } };
		});
		if (Number.isFinite(next))
			this.#expiry = setTimeout(() => this.#publish(), next);
		this.revision++;
		this.changed.emit();
	}
	#take(use: VaultUse) {
		const at = this.cards.findIndex((card) => card.use.id === use.id);
		const old = this.cards[at];
		const ended = old?.use.consent ?? old?.ended;
		const card = {
			use,
			...(!use.consent && ended && { ended }),
			...(old?.held && { held: old.held }),
		};
		if (at < 0) this.cards.push(card);
		else this.cards[at] = card;
		this.failed.delete(use.id);
	}
	async #refresh() {
		const generation = ++this.#generation;
		try {
			const { uses } = await this.book.server.ask<VaultUsesPage>("pocket/uses");
			if (generation !== this.#generation || !Array.isArray(uses)) return;
			const ids = new Set(uses.map((use) => use.id));
			const gone = this.cards.filter(
				(card) => live(card) && !ids.has(card.use.id),
			);
			for (const use of uses) this.#take(use);
			// No press on a card that has already left the live list, even if its result is slow.
			for (const card of gone) this.pending.add(card.use.id);
			this.#publish();
			await Promise.all(
				gone.map(async ({ use: { id } }) => {
					try {
						const { use } = await this.book.server.ask<{ use: VaultUse }>(
							`pocket/uses?use=${encodeURIComponent(id)}`,
						);
						if (generation === this.#generation) this.#take(use);
					} catch {
						if (generation === this.#generation)
							this.cards = this.cards.filter((card) => card.use.id !== id);
					} finally {
						this.pending.delete(id);
						this.#publish();
					}
				}),
			);
			await this.#follow(generation);
			// Keep the latest results of this visit, not an unbounded local history.
			if (generation === this.#generation && this.cards.length > 24) {
				const recent = this.cards.slice(-24);
				this.cards = this.cards.filter(
					(card) => live(card) || recent.includes(card),
				);
				this.#publish();
			}
		} catch (error) {
			if (
				generation === this.#generation &&
				error instanceof ApiFailure &&
				[403, 404].includes(error.status ?? 0)
			) {
				this.cards = [];
				this.#publish();
			}
		}
	}
	/** The server lists no single reads once their consent is over, so one still on its way then
	 * is asked for by itself. */
	async #follow(generation: number) {
		await Promise.all(
			this.cards.flatMap(({ use: { id: root }, ended }) =>
				(ended?.requests ?? [])
					.filter((row) => row.state === "sending")
					.map(async ({ id }) => {
						const use = await this.book.server
							.ask<{ use: VaultUse }>(
								`pocket/uses?use=${encodeURIComponent(id)}`,
							)
							.then(
								(answer) => answer.use,
								() => undefined,
							);
						if (
							!use ||
							use.state === "sending" ||
							generation !== this.#generation
						)
							return;
						this.cards = this.cards.map((card) =>
							card.use.id === root && card.ended
								? {
										...card,
										...(use.state === "withheld" && { held: use }),
										ended: {
											requests: card.ended.requests.map((row) =>
												row.id === id ? { ...row, state: use.state } : row,
											),
										},
									}
								: card,
						);
						this.#publish();
					}),
			),
		);
	}
	async decide(use: VaultUse, decision: Decision) {
		const { id, ask } = use;
		if (
			this.#closed ||
			this.pending.has(id) ||
			!this.cards.some((card) => card.use === use)
		)
			return;
		const stop = decision === "stop";
		if (
			stop
				? !use.consent
				: !ask ||
					use.state !== "waiting" ||
					Date.parse(use.expiresAt) <= Date.now()
		)
			return;
		this.pending.add(id);
		this.failed.delete(id);
		this.#publish();
		try {
			const answer = await this.book.server.ask<{ use: VaultUse }>(
				`pocket/uses/${encodeURIComponent(id)}${stop ? "/stop" : ""}`,
				{
					method: "POST",
					...(!stop && { body: { decision, digest: ask?.digest } }),
				},
			);
			if (!this.#closed) this.#take(answer.use);
		} catch (error) {
			const now =
				error instanceof ApiFailure && error.status === 409
					? (error.body as { use?: VaultUse })?.use
					: undefined;
			if (now && !this.#closed) this.#take(now);
			else this.failed.add(id);
		} finally {
			this.pending.delete(id);
			this.#publish();
			if (!this.#closed) this.#refresh();
		}
	}
}
