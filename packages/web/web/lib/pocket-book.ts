import type {
	PocketFromTaskInput,
	PocketNote,
	PocketPage,
	PocketSuggestion,
	PocketTask,
	PocketTaskInput,
	PocketTaskReceipt,
} from "../../src/api-types.ts";
import { ApiFailure, taskRequest } from "./api.ts";
import { translate as t } from "./messages.ts";
import { DeviceNotes } from "./pocket-device.ts";
import {
	arrive,
	type Held,
	known,
	nextStep,
	pending,
	type Step,
	wordsOf,
} from "./pocket-held.ts";
import type { Words } from "./pocket-merge.ts";

// The notebook of one login: what the page shows is what the person wrote, at once, and the server
// follows. Whatever the server is not known to have is also kept on the device (`pocket-device.ts`);
// what each side has, and which request comes next, is `pocket-held.ts`.

export interface Paper extends Words {
	id: string;
	archived: boolean;
	/** `unsent`: out of reach, it goes out later; `refused`: too long; `clash`: `theirs` differs. */
	state: "saved" | "saving" | "unsent" | "refused" | "clash";
	/** False when the device has no room for a copy: closing the page would lose it. */
	kept: boolean;
	createdAt: string;
	tasks: PocketTask[];
	/** What the server says of the knight invited to the note, for the part that shows it. */
	knight: string | null;
	looking: boolean;
	suggestions: PocketSuggestion[];
	theirs?: Words;
}
export interface View {
	archived?: boolean;
	q?: string;
}

interface Entry {
	held: Held;
	kept: boolean;
	failed: boolean;
	composing: boolean;
	/** What arrived while a word was being composed. */
	later?: PocketNote | undefined;
	/** It is to be sent now, not when the typing rests. */
	due: boolean;
	timer?: ReturnType<typeof setTimeout> | undefined;
	running?: Promise<void> | undefined;
	paper?: Paper | undefined;
}
interface Listing {
	view: View;
	state: "loading" | "ready" | "failed";
	next: string | null;
	running?: Promise<void> | undefined;
}

const TITLE_BYTES = 512;
const BODY_BYTES = 64 * 1024;
const MOST_IDS = 100;
const SLOWEST_RETRY = 60_000;
/** A request that hangs on a bad line counts as lost. */
const PATIENCE = 20_000;

const bytes = (text: string) => new TextEncoder().encode(text).length;
const fits = ({ title, body }: Words): boolean =>
	bytes(title) <= TITLE_BYTES &&
	bytes(body) <= BODY_BYTES &&
	!/\0/.test(title + body);
const listed = ({ archived = false, q = "" }: View) =>
	`${archived ? 1 : 0}${q.trim().toLowerCase()}`;

export class PocketBook {
	readonly owner: string;
	/** Counts the changes, for a view that draws the book. */
	revision = 0;
	/** What is typed and not a note yet: it stays while the box it stands in comes and goes. */
	jot = "";
	readonly #device: DeviceNotes<Held>;
	readonly #entries = new Map<string, Entry>();
	readonly #listings = new Map<string, Listing>();
	readonly #listeners = new Set<() => void>();
	readonly #quiet: number;
	readonly #retry: number;
	#delay: number;
	#again: ReturnType<typeof setTimeout> | undefined;
	#waking = false;
	#closed = false;

	constructor(options: {
		owner: string;
		storage?: Storage;
		quiet?: number;
		retry?: number;
	}) {
		this.owner = options.owner;
		this.#quiet = options.quiet ?? 500;
		this.#retry = options.retry ?? 3000;
		this.#delay = this.#retry;
		this.#device = new DeviceNotes(options.owner, options.storage);
		for (const held of this.#device.all())
			this.#entries.set(held.id, { ...entry(held), failed: true });
	}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	};

	/** The papers of a wall this device has read, in the server's order; what is not saved yet first. */
	papers(view: View = {}): Paper[] {
		const q = view.q?.trim().toLowerCase() ?? "";
		return [...this.#entries.values()]
			.filter(
				({ held }) =>
					held.archived === (view.archived ?? false) &&
					(!q ||
						held.words.title.toLowerCase().includes(q) ||
						held.words.body.toLowerCase().includes(q)),
			)
			.sort(
				(a, b) =>
					Number(b.held.words.pinned) - Number(a.held.words.pinned) ||
					Number(!b.held.base) - Number(!a.held.base) ||
					(stamp(a.held) < stamp(b.held) ? 1 : -1),
			)
			.map(paperOf);
	}
	paper(id: string): Paper | undefined {
		const found = this.#entries.get(id);
		return found && paperOf(found);
	}

	listing(view: View = {}): Listing["state"] | undefined {
		return this.#listings.get(listed(view))?.state;
	}
	more(view: View = {}): boolean {
		return (this.#listings.get(listed(view))?.next ?? null) !== null;
	}

	/** Reads a wall's first page, or its `next`. A failure is the listing's state, not an error. */
	load({ next = false, ...view }: View & { next?: boolean } = {}) {
		const key = listed(view);
		const old = this.#listings.get(key);
		if (old?.running) return old.running;
		const cursor = next ? old?.next : undefined;
		if (next && !cursor) return Promise.resolve();
		const listing: Listing = {
			view,
			state: "loading",
			next: old?.next ?? null,
		};
		const query = new URLSearchParams({
			...(view.archived && { archived: "1" }),
			...(view.q?.trim() && { q: view.q.trim() }),
			...(cursor && { cursor }),
		});
		listing.running = this.#read(query)
			.then((page) => {
				const last = page.notes.at(-1);
				// Read again, a first page that ends in a paper known before leaves no gap behind it.
				if (next || old?.state !== "ready" || !this.#knew(last))
					listing.next = page.next;
				for (const note of page.notes) this.#take(note);
				listing.state = "ready";
				this.#delay = this.#retry;
			})
			.catch(() => {
				listing.state = "failed";
				this.#later();
			})
			.finally(() => {
				listing.running = undefined;
				this.#changed();
			});
		this.#listings.set(key, listing);
		this.#changed();
		return listing.running;
	}
	#knew(note: PocketNote | undefined) {
		return note !== undefined && this.#entries.has(note.id);
	}

	/** Reads notes again, all the known ones when none are named, and one that is not known yet. */
	async refresh(ids: readonly string[] = [...this.#entries.keys()]) {
		for (let at = 0; at < ids.length; at += MOST_IDS) {
			const some = ids.slice(at, at + MOST_IDS).join(",");
			const page = await this.#read(
				new URLSearchParams({ ids: some, limit: String(MOST_IDS) }),
			);
			for (const note of page.notes) this.#take(note);
		}
		this.#changed();
	}

	/** Writes a new note and returns its id: it is here before the server has it. */
	add(body: string, words: Partial<Words> = {}): string {
		const id = crypto.randomUUID();
		const made = entry({
			id,
			at: new Date().toISOString(),
			words: { title: "", body, color: "vellum", pinned: false, ...words },
			archived: false,
		});
		if (this.#closed) return id;
		this.#entries.set(id, made);
		this.#touched(made, true);
		return id;
	}
	edit(id: string, words: Partial<Words>): void {
		const found = this.#entries.get(id);
		if (!found || this.#closed) return;
		if (!pending(found.held)) found.held.at = new Date().toISOString();
		found.held.words = { ...found.held.words, ...words };
		this.#touched(found, false);
	}
	archive(id: string): void {
		this.#file(id, true);
	}
	restore(id: string): void {
		this.#file(id, false);
	}
	#file(id: string, archived: boolean) {
		const found = this.#entries.get(id);
		if (!found || this.#closed) return;
		found.held.archived = archived;
		this.#touched(found, true);
	}

	/** A word is being composed in the note: until `release` nothing changes its text. */
	hold(id: string): void {
		const found = this.#entries.get(id);
		if (found) found.composing = true;
	}
	release(id: string): void {
		const found = this.#entries.get(id);
		if (!found?.composing) return;
		found.composing = false;
		const { later } = found;
		found.later = undefined;
		if (later) arrive(found.held, later);
		if (pending(found.held)) this.#touched(found, false);
		else this.#settled(found);
	}

	/** Settles two texts that could not be merged; `both` keeps this device's as a note of its own. */
	choose(id: string, which: "mine" | "theirs" | "both"): void {
		const found = this.#entries.get(id);
		const theirs = found?.held.theirs;
		if (!found || !theirs || this.#closed) return;
		const mine = found.held.words;
		found.held.base = theirs;
		found.held.theirs = undefined;
		if (which !== "mine") found.held.words = wordsOf(theirs);
		if (which === "both") this.add(mine.body, mine);
		this.#touched(found, true);
	}

	/** Saves a note, or all of them, without waiting for the typing to rest. */
	flush(id?: string): void {
		for (const one of id ? [this.#entries.get(id)] : this.#entries.values())
			if (one && (one.timer || (pending(one.held) && !one.running)))
				this.#now(one);
	}

	/** Reads the walls that could not be read, and sends what waits, oldest first, so the notes keep
	 * the order they were written in. */
	wake(): void {
		if (this.#closed) return;
		clearTimeout(this.#again);
		this.#again = undefined;
		for (const { state, view } of this.#listings.values())
			if (state === "failed" && !view.q) this.load(view);
		if (this.#waking) return;
		this.#waking = true;
		const waiting = [...this.#entries.values()]
			.filter((one) => pending(one.held) && !one.timer)
			.sort((a, b) => (a.held.at < b.held.at ? -1 : 1));
		(async () => {
			for (const one of waiting) {
				const reached = await this.#now(one);
				if (!reached) break;
			}
		})().finally(() => {
			this.#waking = false;
		});
	}

	/** Reads again what is known here, and sends what waits: the connection was away. */
	again(): void {
		this.wake();
		if (this.#entries.size) this.refresh().catch(() => undefined);
		if (this.#listings.has(listed({}))) this.load();
	}

	/** Makes a task of the note. The same `requestId` never makes a second one. */
	async makeTask(
		id: string,
		input: Omit<PocketTaskInput, "description">,
	): Promise<PocketTask> {
		const found = this.#entries.get(id);
		if (!found) throw new Error(t("The note is not here."));
		if (!found.held.base) await this.#now(found);
		if (!found.held.base)
			throw new Error(t("The note is still waiting to be sent. Try again."));
		const receipt = await this.#ask<PocketTaskReceipt>(`pocket/${id}/task`, {
			method: "POST",
			body: { ...input, description: found.held.words.body },
		});
		this.#take(receipt.note);
		this.#changed();
		return receipt.task;
	}
	async fromTask(input: PocketFromTaskInput): Promise<string> {
		const note = await this.#ask<PocketNote>("pocket/from-task", {
			method: "POST",
			body: input,
		});
		this.#take(note);
		this.#changed();
		return note.id;
	}
	/** Reads the notes a task belongs to, which `notesOf` then names. */
	async aboutTask(task: string): Promise<void> {
		const page = await this.#read(new URLSearchParams({ task }));
		for (const note of page.notes) this.#take(note);
		this.#changed();
	}
	/** The notes known here that a task was made from, or that were made from it, the oldest first. */
	notesOf(task: string): Paper[] {
		return [...this.#entries.values()]
			.map(paperOf)
			.filter(({ tasks }) => tasks.some((one) => one.id === task))
			.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
	}

	/** Nothing more is written, sent or drawn; what waits stays on the device. */
	close(): void {
		this.#closed = true;
		clearTimeout(this.#again);
		for (const one of this.#entries.values()) clearTimeout(one.timer);
		this.#listeners.clear();
	}

	/** Something was written here. */
	#touched(one: Entry, now: boolean) {
		one.kept = this.#device.keep(one.held);
		clearTimeout(one.timer);
		one.timer = undefined;
		if (now) this.#now(one);
		else
			one.timer = setTimeout(() => {
				this.#now(one);
			}, this.#quiet);
		this.#changed(one);
	}
	/** The copy goes once the server has everything. */
	#settled(one: Entry) {
		if (this.#closed) return;
		if (pending(one.held)) one.kept = this.#device.keep(one.held);
		else {
			this.#device.drop(one.held.id);
			one.kept = true;
			one.failed = false;
		}
		this.#changed(one);
	}
	#take(note: PocketNote) {
		if (this.#closed) return;
		const old = this.#entries.get(note.id);
		if (!old) {
			this.#entries.set(
				note.id,
				entry({
					id: note.id,
					at: note.updatedAt,
					words: wordsOf(note),
					archived: note.archivedAt !== null,
					base: note,
				}),
			);
			return;
		}
		// The answer on its way knows more of this note than a list read beside it.
		if (old.running || !arrive(old.held, note, old.composing)) {
			if (!old.later || old.later.version <= note.version) old.later = note;
			return;
		}
		this.#settled(old);
		if (pending(old.held) && !old.timer) this.#now(old);
	}

	/** Sends the note until the server has all of it; false when the server was out of reach. */
	async #now(one: Entry): Promise<boolean> {
		clearTimeout(one.timer);
		one.timer = undefined;
		one.due = true;
		one.running ??= this.#send(one).finally(() => {
			one.running = undefined;
			const { later } = one;
			if (!later || one.composing || this.#closed) return;
			one.later = undefined;
			this.#take(later);
		});
		await one.running;
		return !one.failed;
	}
	async #send(one: Entry): Promise<void> {
		const { held } = one;
		while (one.due && !this.#closed && !(one.composing && one.later)) {
			one.due = false;
			for (;;) {
				const step = nextStep(held);
				// Words typed meanwhile wait for their own rest.
				if (!step || one.timer || this.#closed) break;
				if (step.method !== "POST") {
					if (!held.sent && !fits(held.words)) break;
					held.sent ??= held.words;
					this.#device.keep(held);
				}
				try {
					this.#answered(one, await this.#step(held.id, step));
				} catch (error) {
					if (this.#closed) return;
					this.#failed(one, error);
					return;
				}
				if (one.composing && one.later) break;
			}
		}
	}
	async #step(id: string, step: Step): Promise<PocketNote> {
		try {
			return await this.#ask<PocketNote>(
				`pocket/${id}${step.method === "POST" ? `/${step.action}` : ""}`,
				{
					method: step.method,
					...(step.method !== "POST" && { body: step.body }),
				},
			);
		} catch (error) {
			const current =
				error instanceof ApiFailure && error.status === 409
					? (error.body as { current?: PocketNote }).current
					: undefined;
			if (current) return current;
			throw error;
		}
	}
	#answered(one: Entry, note: PocketNote) {
		if (this.#closed) return;
		one.failed = false;
		this.#delay = this.#retry;
		if (!arrive(one.held, note, one.composing)) one.later = note;
		this.#settled(one);
	}
	#failed(one: Entry, error: unknown) {
		const status = error instanceof ApiFailure ? error.status : undefined;
		// Refused for what it says: the same words would be refused again.
		if (status === 400 || status === 413) one.held.sent = undefined;
		one.failed = true;
		this.#changed(one);
		this.#later();
	}
	/** Tries again by itself, more slowly each time the server stays out of reach. */
	#later() {
		if (this.#closed || this.#again) return;
		this.#again = setTimeout(() => this.wake(), this.#delay);
		this.#delay = Math.min(this.#delay * 2, SLOWEST_RETRY);
	}

	#read(query: URLSearchParams): Promise<PocketPage> {
		const search = query.toString();
		return this.#ask<PocketPage>(`pocket${search ? `?${search}` : ""}`);
	}
	#ask<T>(
		path: string,
		{ method = "GET", body }: { method?: string; body?: unknown } = {},
	): Promise<T> {
		const text = body === undefined ? undefined : JSON.stringify(body);
		return taskRequest<T>(this.owner, path, {
			method,
			signal: AbortSignal.timeout(PATIENCE),
			...(text !== undefined && { body: text }),
			// A save outlives the page that is being left; a browser takes 64 KiB of these.
			...(method !== "GET" && { keepalive: (text?.length ?? 0) < 20_000 }),
		});
	}
	#changed(one?: Entry) {
		if (one) one.paper = undefined;
		this.revision += 1;
		for (const listener of [...this.#listeners]) listener();
	}
}

const entry = (held: Held): Entry => ({
	held,
	kept: true,
	failed: false,
	composing: false,
	due: false,
});
const stamp = (held: Held) => held.base?.updatedAt ?? held.at;

function paperOf(one: Entry): Paper {
	const { held } = one;
	const note = known(held);
	one.paper ??= {
		id: held.id,
		...held.words,
		archived: held.archived,
		state: held.theirs
			? "clash"
			: !pending(held)
				? "saved"
				: !fits(held.words)
					? "refused"
					: one.failed
						? "unsent"
						: "saving",
		kept: one.kept,
		createdAt: note?.createdAt ?? held.at,
		tasks: note?.tasks ?? [],
		knight: note?.knight ?? null,
		looking: note?.looking ?? false,
		suggestions: note?.suggestions ?? [],
		...(held.theirs && { theirs: wordsOf(held.theirs) }),
	};
	return one.paper;
}
