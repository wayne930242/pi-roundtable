import type {
	PocketFromTaskInput,
	PocketNote,
	PocketTask,
	PocketTaskInput,
	PocketTaskReceipt,
} from "../../src/api-types.ts";
import type { PocketOrder } from "../../src/pocket/order.ts";
import { ApiFailure } from "./api.ts";
import { translate as t } from "./messages.ts";
import { onMark } from "./pocket-device.ts";
import { PocketDrafts } from "./pocket-drafts.ts";
import { nextStep, pending, received } from "./pocket-held.ts";
import { beside, chosen } from "./pocket-join.ts";
import { Jot } from "./pocket-jot.ts";
import type { Words } from "./pocket-merge.ts";
import { keepOrder, orderOf } from "./pocket-order.ts";
import {
	type Entry,
	entry,
	fits,
	type Paper,
	paperOf,
	type View,
} from "./pocket-paper.ts";
import {
	type Answer,
	answered,
	OutOfReach,
	PocketServer,
} from "./pocket-server.ts";
import { PocketWalls } from "./pocket-walls.ts";

// The notebook of one login: what the page shows is what the person wrote, at once, and the server
// follows. Whatever the server is not known to have is also kept on the device (`pocket-drafts.ts`);
// what each side has, and which request comes next, is `pocket-held.ts`; what a view draws of it is
// `pocket-paper.ts`, and how far the server's notes were read is `pocket-walls.ts`.

const MOST_IDS = 100;
const SLOWEST_RETRY = 60_000;

export class PocketBook {
	readonly owner: string;
	/** Counts the changes, for a view that draws the book. */
	revision = 0;
	/** What is typed and not a note yet. */
	readonly jot: Jot;
	readonly #drafts: PocketDrafts;
	/** Its requests, in the name of the notebook's login. */
	readonly server: PocketServer;
	readonly #entries = new Map<string, Entry>();
	readonly #walls: PocketWalls;
	readonly #storage: Storage | undefined;
	readonly #listeners = new Set<() => void>();
	readonly #quiet: number;
	readonly #retry: number;
	#delay: number;
	#again: ReturnType<typeof setTimeout> | undefined;
	readonly #unmark: () => void;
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
		this.#drafts = new PocketDrafts(options.owner, options.storage);
		this.jot = new Jot(
			options.owner,
			options.storage,
			this.#quiet,
			() => this.#changed(),
			(id) => this.#entries.has(id),
		);
		this.#unmark = onMark((owner) => {
			if (owner !== this.owner) return;
			const other = this.#drafts.renew(this.#entries.values());
			this.jot.renew();
			if (other) this.#changed();
		});
		this.server = new PocketServer(options.owner);
		this.#storage = options.storage;
		const order = orderOf(options.owner, options.storage);
		this.#walls = new PocketWalls(
			{
				read: (query) => this.server.read(query),
				take: (note) => this.#take(note),
				reached: () => {
					this.#delay = this.#retry;
				},
				failed: () => this.#later(),
				changed: () => this.#changed(),
			},
			order,
		);
		for (const id of this.#drafts.names()) {
			const held = this.#drafts.read(id);
			if (held)
				this.#entries.set(id, { ...entry(held), own: true, failed: true });
		}
	}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => void this.#listeners.delete(listener);
	};

	/** The papers of a wall, as far as this device knows it without a gap. */
	papers(view: View = {}): Paper[] {
		return this.#walls.papers(this.#entries.values(), view);
	}
	/** What every wall of the notebook is sorted by; the device keeps it for this login. */
	get order(): PocketOrder {
		return this.#walls.order;
	}
	sort(order: PocketOrder): void {
		keepOrder(this.owner, order, this.#storage);
		if (order === this.order) return;
		for (const one of this.#entries.values()) one.own = pending(one.held);
		this.#walls.sort(order);
		this.#changed();
	}
	paper(id: string): Paper | undefined {
		const found = this.#entries.get(id);
		return found && paperOf(found);
	}

	listing(view: View = {}) {
		return this.#walls.state(view);
	}
	more(view: View = {}): boolean {
		return this.#walls.more(view);
	}
	/** Reads a wall's first page, or its `next`. A failure is the listing's state, not an error. */
	load(view?: View & { next?: boolean }): Promise<void> {
		return this.#walls.load(view);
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

	/**
	 * Writes a new note and returns its id: it is here before the server has it. `id` is the one its
	 * words had before; `old` keeps words from before the login off the device.
	 */
	add(
		body: string,
		words: Partial<Words> = {},
		{
			id = crypto.randomUUID(),
			old = false,
		}: { id?: string | undefined; old?: boolean | undefined } = {},
	): string {
		const made = entry({
			id,
			at: new Date().toISOString(),
			words: { title: "", body, color: "vellum", pinned: false, ...words },
			archived: false,
		});
		if (this.#closed) return id;
		made.old = old;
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
	composing(id: string): boolean {
		return this.#entries.get(id)?.composing === true;
	}
	release(id: string): void {
		const found = this.#entries.get(id);
		if (!found?.composing || this.#closed) return;
		found.composing = false;
		const { later } = found;
		found.later = undefined;
		if (later) this.#drafts.take(found, later);
		if (pending(found.held)) this.#touched(found, false);
		else this.#settled(found);
	}

	/** Settles two texts that could not be merged; `both` keeps this one as a note of its own. */
	choose(id: string, which: "mine" | "theirs" | "both"): void {
		const found = this.#entries.get(id);
		if (!found || !beside(found.held) || this.#closed) return;
		const mine = found.held.words;
		found.held = chosen(found.held, which === "mine" ? which : "theirs");
		if (which === "both") this.add(mine.body, mine, { old: found.old });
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
		const answer = this.server.change(`${id}/${path}`, method, body?.(base));
		await this.#run(one, () =>
			answer.then(
				({ note }) => {
					this.#answered(one, note);
					return true;
				},
				() => true,
			),
		);
		return answer;
	}

	/** Ends the reading of a note's knight. It waits for nothing: not for words on their way, nor for ones that cannot go. */
	async sendAway(id: string): Promise<void> {
		const { note } = await this.server.change(`${id}/knight`, "DELETE");
		this.#take(note);
		this.#changed();
	}

	/** Only the server's empty-bodied receipt belongs in the book, never the Vault form. */
	takeVault(note: PocketNote): void {
		if (!note.vault || note.body || this.#closed) return;
		this.#take(note);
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
		return new Set([...waiting, ...this.#drafts.names()]).size;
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
		this.#walls.retry();
		if (this.#waking) return;
		this.#waking = true;
		const waiting = [...this.#entries.values()]
			.filter((one) => pending(one.held) && !one.timer && !one.refused)
			.sort((a, b) => (a.held.at < b.held.at ? -1 : 1));
		(async () => {
			// One that is refused, or waits for a choice, holds back none of the others.
			for (const one of waiting) if (!(await this.#now(one))) break;
		})().finally(() => {
			this.#waking = false;
		});
	}

	/** Reads again what is known here, and sends what waits: the connection was away. */
	again(): void {
		for (const one of this.#entries.values()) one.refused = false;
		this.#walls.again();
		this.wake();
		if (this.#entries.size) this.refresh().catch(() => undefined);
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
		this.#unmark();
		this.jot.close();
		clearTimeout(this.#again);
		for (const one of this.#entries.values()) clearTimeout(one.timer);
		this.#listeners.clear();
	}

	/** Something was written here. */
	#touched(one: Entry, now: boolean) {
		one.own = true;
		this.#drafts.keep(one);
		one.refused = false;
		clearTimeout(one.timer);
		one.timer = undefined;
		if (now) this.#now(one);
		else
			one.timer = setTimeout(() => {
				this.#now(one);
			}, this.#quiet);
		this.#changed(one);
	}
	#settled(one: Entry) {
		if (this.#closed) return;
		if (!pending(one.held)) one.failed = false;
		this.#changed(one);
	}
	#take(note: PocketNote) {
		if (this.#closed) return;
		const old = this.#entries.get(note.id);
		if (!old) {
			this.#entries.set(note.id, entry(received(note)));
			return;
		}
		// The answer on its way knows more of this note than a list read beside it.
		if (old.running || !this.#drafts.take(old, note)) {
			if (!old.later || old.later.version <= note.version) old.later = note;
			return;
		}
		this.#settled(old);
		if (pending(old.held) && !old.timer) this.#now(old);
	}

	/** Sends the note until the server has all of it; false when the server was out of reach. */
	#now(one: Entry): Promise<boolean> {
		clearTimeout(one.timer);
		one.timer = undefined;
		one.due = true;
		return one.running ?? this.#run(one, () => this.#send(one));
	}
	/** One request about a note at a time; what arrived or was asked for meanwhile comes after it. */
	#run(one: Entry, job: () => Promise<boolean>): Promise<boolean> {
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
	async #send(one: Entry): Promise<boolean> {
		one.refused = false;
		while (one.due && !this.#closed && !(one.composing && one.later)) {
			one.due = false;
			for (;;) {
				const { held } = one;
				const step = nextStep(held);
				// Words typed meanwhile wait for their own rest.
				if (!step || one.timer || this.#closed) break;
				if (step.method !== "POST") {
					if (!held.sent && !fits(held.words)) break;
					held.sent ??= held.words;
					this.#drafts.keep(one);
				}
				try {
					this.#answered(one, await this.server.send(held.id, step));
				} catch (error) {
					if (!this.#closed) this.#failed(one, error);
					return answered(error);
				}
				if (one.composing && one.later) break;
			}
		}
		return true;
	}
	#answered(one: Entry, note: PocketNote) {
		if (this.#closed) return;
		one.failed = false;
		this.#delay = this.#retry;
		if (!this.#drafts.take(one, note)) one.later = note;
		this.#settled(one);
	}
	#failed(one: Entry, error: unknown) {
		const status = error instanceof ApiFailure ? error.status : undefined;
		// Refused for what it says: the same words would be refused again.
		one.refused = status === 400 || status === 413;
		if (one.refused) one.held.sent = undefined;
		one.failed = true;
		this.#changed(one);
		if (!one.refused) this.#later();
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
