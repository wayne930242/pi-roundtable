import type { SpaceData, SpaceRecord, SpaceView } from "../../src/api-types.ts";
import type {
	Id,
	Kind,
	Page,
	QueryAnswer,
	QueryRow,
	SpaceState,
} from "../../src/space/types.ts";
import { ApiFailure } from "../lib/api.ts";
import { translate as t } from "../lib/messages.ts";
import type { PocketServer } from "../lib/pocket-server.ts";
import { signal } from "../lib/signal.ts";
import { toast } from "../lib/toast.ts";
import type { Device } from "./device.ts";
import { type LeftWords, leftIn } from "./left-words.ts";
import { PageStore } from "./page-store.ts";
import { Ranges } from "./ranges.ts";
import { refusalText } from "./wording.ts";
import { Words } from "./words.ts";
import {
	type Ask,
	change,
	type Outcome,
	putBack,
	removal,
	send,
} from "./writes.ts";

/** How long a new or changed row is marked. */
const MARK_MS = 1900;
const AGAIN_MS = 4000;
const AGAIN_MOST_MS = 60_000;

/** What a Space needs of the login it is open for. */
export interface Login {
	readonly server: PocketServer;
	readonly device: Device;
	/** Aborted when the login ends: no answer that comes later is shown to the next one. */
	readonly ended: AbortSignal;
}

type Touched = Pick<SpaceRecord, "id" | "version">;

/**
 * One Space on this page: what the server last told of it, where he is in it, and what he does. It
 * outlasts the drawing of it, so a Space he comes back to stands there at once.
 */
export class OpenSpace {
	readonly #changed = signal();
	readonly subscribe = this.#changed.subscribe;
	revision = 0;
	readonly store = new PageStore();
	readonly ranges: Ranges;
	view: SpaceView | undefined;
	/** `waiting` until the first answer; `gone` when it is not there, or not for this person. */
	state: "waiting" | "ready" | "failed" | "gone" = "waiting";
	/** The server could not be asked last time, so what stands here is from `readAt`. */
	away = false;
	readAt: string | undefined;
	sources: SpaceData["sources"] = {};
	/** Queries that could not be read last time. */
	failed: ReadonlySet<Id> = new Set();
	/** The record that has just been written, which its row shows for a moment. */
	newest: string | undefined;
	/** What he chose in a part that no filter of the page holds, such as a table's kind. */
	readonly #choices = new Map<Id, string>();
	readonly #words = new Map<Id, Words>();
	readonly #ticks = new Map<
		string,
		{ on: boolean; version: number; busy: boolean }
	>();
	#page: Id | undefined;
	#rev = 0;
	#reading: Promise<void> | undefined;
	#more = false;
	#again: ReturnType<typeof setTimeout> | undefined;
	#wait = AGAIN_MS;

	constructor(
		readonly id: string,
		private readonly login: Login,
	) {
		this.ranges = new Ranges(id, login.server, () => this.#emit());
		const page = login.device.get(`${id}/page`);
		if (typeof page === "string") this.#page = page;
		login.ended.addEventListener("abort", () => clearTimeout(this.#again));
	}

	get device(): Device {
		return this.login.device;
	}
	get owner(): boolean {
		return this.view?.by === null;
	}
	get answers(): SpaceState["data"] {
		return this.store.get("/data") as SpaceState["data"];
	}
	/** A chart's answer, over the days he chose there. */
	answerFor(el: Id, query: Id): QueryAnswer | undefined {
		return this.ranges.answer(el, query) ?? this.answers[query];
	}
	look(el: Id, query: Id, days: number): Promise<void> {
		return this.ranges.look(
			el,
			query,
			days,
			this.view?.def.queries[query]?.days === days,
		);
	}

	get page(): Page | undefined {
		const pages = this.view?.def.pages ?? [];
		return pages.find(({ id }) => id === this.#page) ?? pages[0];
	}
	turn(page: Id): void {
		if (this.page?.id === page) return;
		this.#page = page;
		this.device.put(`${this.id}/page`, page);
		this.#emit();
	}
	/** A kind that records are still made of. */
	kind(id: Id | null): Kind | undefined {
		return this.view?.def.kinds.find((kind) => kind.id === id && !kind.retired);
	}
	choice(el: Id): string | undefined {
		return this.#choices.get(el);
	}
	choose(el: Id, value: string): void {
		this.#choices.set(el, value);
		this.#emit();
	}

	// ── Reading ──

	/** Reads the Space again. One reading at a time; what is asked during it is read after it. */
	load(): Promise<void> {
		clearTimeout(this.#again);
		if (this.#reading) this.#more = true;
		this.#reading ??= this.#readAll().finally(() => {
			this.#reading = undefined;
		});
		return this.#reading;
	}
	async #readAll(): Promise<void> {
		do {
			this.#more = false;
			await this.#read();
		} while (this.#more && !this.login.ended.aborted);
	}
	async #read(): Promise<void> {
		const { server, ended } = this.login;
		try {
			let view: SpaceView;
			let data: SpaceData;
			let tries = 0;
			// A new version can go live between the two answers.
			do {
				[view, data] = await Promise.all([
					server.ask<SpaceView>(`spaces/${this.id}`),
					server.ask<SpaceData>(`spaces/${this.id}/data`),
				]);
				tries += 1;
			} while (view.version !== data.version && tries < 3);
			if (ended.aborted) return;
			this.#take(view, data);
			this.ranges.again();
		} catch (failure) {
			if (ended.aborted) return;
			this.#missed(failure);
		}
		this.#emit();
	}
	#take(view: SpaceView, data: SpaceData): void {
		this.away = false;
		this.#wait = AGAIN_MS;
		this.readAt = new Date().toISOString();
		// An answer from before what is known already.
		if (Math.min(view.rev, data.rev) < this.#rev) return;
		this.#rev = Math.max(view.rev, data.rev);
		// What a refusal took off the page is taken anew, also of the same version.
		const known =
			this.state === "ready" && this.view?.version === view.version
				? this.view
				: undefined;
		// The same version keeps its object, so nothing of the page is made anew.
		this.view = known ? { ...view, def: known.def } : view;
		this.state = "ready";
		this.failed = new Set(data.failed);
		this.sources = data.sources;
		const stale = Object.entries(known ? this.answers : {}).filter(([query]) =>
			this.failed.has(query),
		);
		this.store.take(
			this.view.def,
			{ ...Object.fromEntries(stale), ...data.answers },
			view.by === null,
		);
	}
	#missed(failure: unknown): void {
		if (failure instanceof ApiFailure && failure.status === 404) {
			this.state = "gone";
			this.view = this.view && { ...this.view, def: NONE };
			this.store.take(NONE, {}, false);
			this.away = false;
		} else {
			this.away = true;
			if (!this.view) this.state = "failed";
		}
		// A server that cannot check a login for a moment answers as if the Space were not there.
		this.#again = setTimeout(() => void this.load(), this.#wait);
		this.#wait = Math.min(this.#wait * 2, AGAIN_MOST_MS);
	}

	// ── Writing ──

	/** What he types in one part. */
	words(el: Id): Words {
		let words = this.#words.get(el);
		if (!words) {
			words = new Words(this, el, `${this.id}/words/${el}`);
			this.#words.set(el, words);
		}
		return words;
	}
	/** Typed words that no field of this version can show. */
	left(): LeftWords[] {
		if (!this.view || this.state !== "ready") return [];
		const { def, archivedAt } = this.view;
		const may = this.owner && !archivedAt;
		return this.#wordsHere().flatMap((words) =>
			leftIn(
				words,
				def,
				may,
				() =>
					void words
						.askAgain()
						.then(
							(saved) =>
								saved && this.added(saved, t("It was saved, and only once.")),
						),
			),
		);
	}
	/** All words of this Space: those typed since the page loaded, and those the device kept. */
	#wordsHere(): Words[] {
		const start = `${this.id}/words/`;
		for (const name of this.device.names(start))
			this.words(name.slice(start.length));
		return [...this.#words.values()];
	}
	/** Where something stands that is not saved, or not known to be; whether the device has room for it or not. */
	held(): string[] {
		return this.#wordsHere().flatMap((words) => (words.held ? words.el : []));
	}
	letAllGo(): void {
		for (const words of this.#wordsHere()) words.clear();
		this.#emit();
	}
	/** Something of it changed that its parts do not hear of by themselves. */
	told(): void {
		this.#emit();
	}

	async send(ask: Ask): Promise<Outcome> {
		const outcome = await send(this.login.server, ask);
		if (this.login.ended.aborted) return { is: "lost" };
		if (outcome.is === "saved") {
			this.#rev = Math.max(this.#rev, outcome.rev);
			this.#mark(outcome.record);
		}
		if (outcome.is !== "refused" || RELOADS.has(outcome.code)) void this.load();
		return outcome;
	}
	#mark({ id, gone }: SpaceRecord): void {
		if (gone) return;
		this.newest = id;
		setTimeout(() => {
			if (this.newest !== id) return;
			this.newest = undefined;
			this.#emit();
		}, MARK_MS);
	}
	touch(act: "remove" | "restore", record: Touched): Ask {
		return (act === "remove" ? removal : putBack)(this.id, record);
	}
	change(record: Touched, vals: Parameters<typeof change>[2]): Ask {
		return change(this.id, record, vals);
	}

	/** Tells of a new record, with the way back for the one who may take it. */
	added(record: SpaceRecord, said: string): void {
		this.#say(
			said,
			this.owner
				? () => void this.settle(this.touch("remove", record), t("Taken back"))
				: undefined,
		);
	}
	removed(record: SpaceRecord): void {
		this.#say(
			t("Deleted {text}", { text: record.text }),
			() => void this.settle(this.touch("restore", record), t("Put back")),
		);
	}
	/** An act whose only place is its notice: what became of it, and the same again when nobody knows. */
	async settle(ask: Ask, done: string): Promise<void> {
		const outcome = await this.send(ask);
		if (outcome.is === "saved") return this.#say(done);
		if (outcome.is === "refused") return this.say(refusalText(outcome));
		if (this.login.ended.aborted) return;
		toast(
			t("Not sure whether that went through."),
			"danger",
			{ label: t("Ask again"), run: () => void this.settle(ask, done) },
			this.login.ended,
		);
	}
	say(text: string): void {
		toast(text, "danger", undefined, this.login.ended);
	}
	#say(text: string, undo?: () => void): void {
		toast(
			text,
			"info",
			undo && { label: t("Undo"), run: undo },
			this.login.ended,
		);
	}

	/** Whether a row is ticked, as he sees it: his own tick stands before the server has it. */
	ticked(row: QueryRow, field: Id): boolean {
		return this.#ticks.get(row.id)?.on ?? row.vals[field] === true;
	}
	async tick(row: QueryRow, field: Id, on: boolean): Promise<void> {
		if (row.version === null) return;
		const tick = this.#ticks.get(row.id) ?? {
			on,
			version: row.version,
			busy: false,
		};
		tick.on = on;
		this.#ticks.set(row.id, tick);
		this.#emit();
		if (tick.busy) return;
		tick.busy = true;
		let sent: boolean;
		do {
			sent = tick.on;
			const ask = this.change(
				{ id: row.id, version: tick.version },
				{ [field]: sent },
			);
			const outcome = await this.send(ask);
			if (outcome.is === "saved") {
				tick.version = outcome.record.version;
				continue;
			}
			if (outcome.is === "refused") this.say(refusalText(outcome));
			else void this.settle(ask, t("It was saved, and only once."));
			break;
		} while (tick.on !== sent);
		await this.load();
		this.#ticks.delete(row.id);
		this.#emit();
	}

	#emit(): void {
		this.revision += 1;
		this.#changed.emit();
	}
}

const NONE = { v: 1 as const, kinds: [], queries: {}, pages: [] };
/** Refusals that say the page is not what the server has. */
const RELOADS: ReadonlySet<string> = new Set(["changed", "stale", "archived"]);
