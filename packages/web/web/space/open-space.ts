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
import { Correction } from "./correction.ts";
import type { Device } from "./device.ts";
import { KeptParts } from "./kept-parts.ts";
import { type LeftWords, leftIn, leftOf, reachable } from "./left-words.ts";
import { tell } from "./notice.ts";
import { PageStore } from "./page-store.ts";
import { Presses, shownBy } from "./press.ts";
import { Ranges } from "./ranges.ts";
import { refusalText } from "./wording.ts";
import { type Aside, Words } from "./words.ts";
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
/** How long the parts that a new version brought are marked. */
const FRESH_MS = 2200;
const AGAIN_MS = 4000;
const AGAIN_MOST_MS = 60_000;
/** How often what goes on is looked at, should the server's word of its end be missed. */
const LOOK_MS = 10_000;
/** What is older than this is read again when he comes back. */
const VISIT_MS = 60_000;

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
	readonly presses: Presses;
	readonly kept: KeptParts;
	/** Its owner looks at it as someone else: nothing he does is kept. */
	readonly preview: boolean = false;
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
	/** The parts that a new version brought, for a moment. */
	fresh: readonly Id[] = [];
	/** What he chose in a part that no filter of the page holds, such as a table's kind. */
	readonly #choices = new Map<Id, string>();
	readonly #words = new Map<Id, Words>();
	readonly #corrections = new Map<string, Correction>();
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
		this.presses = new Presses(
			{
				id,
				version: () => this.view?.version,
				load: () => this.load(),
				shows: (el) => shownBy(el, this.view, this.sources),
				changed: () => this.#emit(),
				ended: login.ended,
			},
			login.server,
		);
		this.kept = new KeptParts(id, login.device);
		const page = login.device.shared(`${id}/page`);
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
		this.device.share(`${this.id}/page`, page);
		this.#emit();
	}
	/** Turns to a page, and marks these parts of it for a moment. */
	point(page: Id, fresh: readonly Id[]): void {
		this.turn(page);
		this.fresh = fresh;
		this.#emit();
		setTimeout(() => {
			if (this.fresh !== fresh) return;
			this.fresh = [];
			this.#emit();
		}, FRESH_MS);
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
			this.#look();
		} catch (failure) {
			if (ended.aborted) return;
			this.#missed(failure);
		}
		this.#emit();
	}
	/** He is at it again: what nobody told of meanwhile, such as a run of a schedule, is read now. */
	visit(): void {
		if (this.readAt && Date.now() - Date.parse(this.readAt) > VISIT_MS)
			void this.load();
	}
	/** Reads again after a while, for as long as something of it goes on. */
	#look(): void {
		clearTimeout(this.#again);
		if (!goesOn(this.view, this.sources)) return;
		this.#again = setTimeout(() => {
			if (document.visibilityState === "hidden") this.#look();
			else void this.load();
		}, LOOK_MS);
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
		if (!known) this.ranges.keep(this.view.def);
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
		this.presses.read();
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
	/** What he does to one record. */
	correction(record: string): Correction {
		let words = this.#corrections.get(record);
		if (!words) {
			words = new Correction(this, record, `${this.id}/changes/${record}`);
			this.#corrections.set(record, words);
		}
		return words;
	}
	/** Typed words that no field of this version can show. */
	left(): LeftWords[] {
		if (!this.view || this.state !== "ready") return [];
		const { def, archivedAt } = this.view;
		const may = this.owner && !archivedAt;
		const reach = reachable(def, this.answers, may);
		const { words, corrections } = this.#kept();
		return [
			...words.flatMap((one) =>
				leftIn(one, def, may, (beside) => void this.#askAgain(one, beside)),
			),
			...corrections.flatMap((one) =>
				leftOf(one, reach, () => void one.askAgain()),
			),
			...this.kept.left(def),
		];
	}
	async #askAgain(words: Words, beside?: Aside): Promise<void> {
		const saved = await (beside ? words.askBeside(beside) : words.askAgain());
		if (saved) this.added(saved, true);
	}
	/** All words of this Space: those typed since the page loaded, and those the device kept. */
	#kept() {
		const named = (part: string) => {
			const start = `${this.id}/${part}/`;
			return this.device.names(start).map((name) => name.slice(start.length));
		};
		for (const el of named("words")) this.words(el);
		for (const record of named("changes")) this.correction(record);
		return {
			words: [...this.#words.values()],
			corrections: [...this.#corrections.values()],
		};
	}
	/** Where something stands that is not saved, or not known to be; whether the device has room for it or not. */
	held(): string[] {
		const { words, corrections } = this.#kept();
		return [
			...words.flatMap((one) => (one.held ? `${this.id}/words/${one.el}` : [])),
			...corrections.flatMap((one) =>
				one.held ? `${this.id}/changes/${one.id}` : [],
			),
			...this.kept.held(),
		];
	}
	/** Copies whose words another page of this login wrote on, saved or let go go the same way. */
	follow(): void {
		const all = [...this.#words.values(), ...this.#corrections.values()];
		if (all.filter((one) => one.follow()).length) this.#emit();
	}
	letAllGo(): void {
		const { words, corrections } = this.#kept();
		for (const one of words) one.clear();
		for (const one of corrections) one.clear();
		this.kept.clear();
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
	added(
		record: SpaceRecord,
		again: boolean,
		detail?: { short: string; all: string },
	): void {
		const once = t("It was saved, and only once.");
		const say = (text: string) =>
			again
				? [once, text].filter(Boolean).join(" ")
				: text
					? t("Recorded {text}", { text })
					: t("It was saved after all.");
		const words = this.owner || record.text ? detail : undefined;
		const short = words?.short ?? (again && this.owner ? "" : record.text);
		const full = words && words.all !== short ? say(words.all) : undefined;
		tell(
			say(short),
			this.owner
				? () => void this.settle(this.touch("remove", record), t("Taken back"))
				: undefined,
			this.login.ended,
			full,
		);
	}
	removed(record: SpaceRecord): void {
		tell(
			t("Deleted {text}", { text: record.text }),
			() => void this.settle(this.touch("restore", record), t("Put back")),
			this.login.ended,
		);
	}
	/** An act whose only place is its notice: what became of it, and the same again when nobody knows. */
	async settle(ask: Ask, done: string): Promise<Outcome> {
		const outcome = await this.send(ask);
		if (outcome.is === "saved") this.done(done);
		else if (outcome.is === "refused") this.say(refusalText(outcome));
		else
			this.unsure(
				t("Not sure whether that went through."),
				() => void this.settle(ask, done),
			);
		return outcome;
	}
	/** Nobody knows what became of an act: a notice, with the way to ask for the same again. */
	unsure(text: string, again: () => void): void {
		toast(
			text,
			"danger",
			{ label: t("Ask again"), run: again },
			this.login.ended,
		);
	}
	done(text: string): void {
		tell(text, undefined, this.login.ended);
	}
	say(text: string): void {
		toast(text, "danger", undefined, this.login.ended);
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
			let outcome = await this.send(ask);
			if (outcome.is === "refused") this.say(refusalText(outcome));
			else if (outcome.is === "lost")
				outcome = await this.settle(ask, t("It was saved after all."));
			if (outcome.is !== "saved") break;
			tick.version = outcome.record.version;
			// Reading takes a while as well, and he may press again during it.
			if (tick.on === sent) await this.load();
		} while (tick.on !== sent);
		this.#ticks.delete(row.id);
		this.#emit();
	}

	#emit(): void {
		this.revision += 1;
		this.#changed.emit();
	}
}

/** Whether a source is asked, a schedule runs or a knight is at work for the Space. */
const goesOn = (
	view: SpaceView | undefined,
	sources: SpaceData["sources"],
): boolean =>
	Object.values(sources).some(({ busy }) => busy) ||
	Object.values(view?.schedules ?? {}).some(
		(one) => one?.asked === "waiting" || one?.asked === "running",
	) ||
	Object.values(view?.runs ?? {}).some(
		({ state }) => state === "starting" || state === "running",
	);

const NONE = { v: 1 as const, kinds: [], queries: {}, pages: [] };
/** Refusals that say the page is not what the server has. */
const RELOADS: ReadonlySet<string> = new Set(["changed", "stale", "archived"]);
