import type {
	PocketFromTaskInput,
	PocketNote,
	PocketTask,
	PocketTaskInput,
	PocketTaskReceipt,
} from "../../src/api-types.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import { DeviceNotes } from "./pocket-device.ts";
import {
	arrive,
	type Held,
	nextStep,
	pending,
	wordsOf,
} from "./pocket-held.ts";
import type { Words } from "./pocket-merge.ts";
import {
	type Entry,
	entry,
	fits,
	type Listing,
	listed,
	type Paper,
	paperOf,
	stamp,
	type View,
} from "./pocket-paper.ts";
import { type Answer, OutOfReach, PocketServer } from "./pocket-server.ts";

// The notebook of one login: what the page shows is what the person wrote, at once, and the server
// follows. Whatever the server is not known to have is also kept on the device (`pocket-device.ts`);
// what each side has, and which request comes next, is `pocket-held.ts`; what a view draws of it is
// `pocket-paper.ts`.

const MOST_IDS = 100;
const SLOWEST_RETRY = 60_000;

export class PocketBook {
	readonly owner: string;
	/** Counts the changes, for a view that draws the book. */
	revision = 0;
	/** What is typed and not a note yet: it stays while the box it stands in comes and goes. */
	jot = "";
	readonly #device: DeviceNotes<Held>;
	/** Its requests, in the name of the notebook's login. */
	readonly server: PocketServer;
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
		this.server = new PocketServer(options.owner);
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
		listing.running = this.server
			.read(query)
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
			const page = await this.server.read(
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

	/**
	 * Asks the server to change a note in another way than by its words, such as whose knight reads
	 * it. The words go first, and nothing else of the note is on its way meanwhile; the note that
	 * comes back is taken in, also when the change was refused for it.
	 */
	async ask(
		id: string,
		method: string,
		path: string,
		body?: (note: PocketNote) => object,
	): Promise<Answer> {
		const found = this.#entries.get(id);
		if (found) {
			do await this.#now(found);
			while ((found.running || found.timer) && !found.failed);
			if (found.failed && pending(found.held)) throw new OutOfReach();
		}
		const { one, base } = await this.#sent(id);
		let answer: Answer | undefined;
		let problem: unknown;
		await this.#run(one, async () => {
			try {
				answer = await this.server.change(
					`${id}/${path}`,
					method,
					body?.(base),
				);
				this.#answered(one, answer.note);
			} catch (error) {
				problem = error;
			}
		});
		if (answer) return answer;
		throw problem instanceof ApiFailure ? problem : new OutOfReach();
	}

	/** Ends the reading of a note's knight. It waits for nothing: not for words on their way, nor for ones that cannot go. */
	async sendAway(id: string): Promise<void> {
		let answer: Answer;
		try {
			answer = await this.server.change(`${id}/knight`, "DELETE");
		} catch (error) {
			throw error instanceof ApiFailure ? error : new OutOfReach();
		}
		this.#take(answer.note);
		this.#changed();
	}

	/** Takes a suggestion off the note at once; `putBack` when its answer did not arrive. */
	answer(id: string, suggestion: string, putBack = false): void {
		const found = this.#entries.get(id);
		if (!found) return;
		if (putBack) found.answered.delete(suggestion);
		else found.answered.add(suggestion);
		this.#changed(found);
	}

	/** How many notes the server is not known to have, those another page of this device keeps included. */
	unsent(): number {
		const waiting = [...this.#entries.values()]
			.filter((one) => pending(one.held))
			.map((one) => one.held.id);
		return new Set([...waiting, ...this.#device.ids()]).size;
	}
	/** Whether something is on its way to the server now. */
	get sending(): boolean {
		return [...this.#entries.values()].some((one) => one.running);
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

	/** A note the server has: one it does not know yet is sent first. */
	async #sent(id: string): Promise<{ one: Entry; base: PocketNote }> {
		const one = this.#entries.get(id);
		if (!one) throw new Error(t("The note is not here."));
		if (!one.held.base) await this.#now(one);
		const { base } = one.held;
		if (base) return { one, base };
		throw new Error(t("The note is still waiting to be sent. Try again."));
	}
	/** Makes a task of the note. The same `requestId` never makes a second one. */
	async makeTask(
		id: string,
		input: Omit<PocketTaskInput, "description">,
	): Promise<PocketTask> {
		const { one } = await this.#sent(id);
		const receipt = await this.server.ask<PocketTaskReceipt>(
			`pocket/${id}/task`,
			{
				method: "POST",
				body: { ...input, description: one.held.words.body },
			},
		);
		this.#take(receipt.note);
		this.#changed();
		return receipt.task;
	}
	async fromTask(input: PocketFromTaskInput): Promise<string> {
		const note = await this.server.ask<PocketNote>("pocket/from-task", {
			method: "POST",
			body: input,
		});
		this.#take(note);
		this.#changed();
		return note.id;
	}
	/** Reads the notes a task belongs to, which `notesOf` then names. */
	async aboutTask(task: string): Promise<void> {
		const page = await this.server.read(new URLSearchParams({ task }));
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
		await (one.running ?? this.#run(one, () => this.#send(one)));
		return !one.failed;
	}
	/** One request about a note at a time; what arrived or was asked for meanwhile comes after it. */
	#run(one: Entry, job: () => Promise<void>): Promise<void> {
		one.running = job().finally(() => {
			one.running = undefined;
			if (one.composing || this.#closed) return;
			const { later } = one;
			one.later = undefined;
			if (later) this.#take(later);
			if (one.due && !one.timer && !one.running) this.#now(one);
		});
		return one.running;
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
					this.#answered(one, await this.server.send(held.id, step));
				} catch (error) {
					if (this.#closed) return;
					this.#failed(one, error);
					return;
				}
				if (one.composing && one.later) break;
			}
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

	#changed(one?: Entry) {
		if (one) one.paper = undefined;
		this.revision += 1;
		for (const listener of [...this.#listeners]) listener();
	}
}
