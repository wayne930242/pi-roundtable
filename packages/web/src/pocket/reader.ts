import {
	type Completions,
	ConfigError,
	type ThinkingLevel,
} from "pi-roundtable";
import type { OwnerAppOptions } from "../app/app-options.ts";
import type { AppSocket, Sockets } from "../app/sockets.ts";
import type { PocketAccess } from "./access.ts";
import { errorKind } from "./error-kind.ts";
import type { Guests } from "./guests.ts";
import { type Guest, KnightStore } from "./knight-store.ts";
import { READING } from "./limits.ts";
import { proposals, question } from "./reading.ts";
import type { Scope } from "./store.ts";
import { active } from "./sync.ts";

/** A knight whose thinking the judge would pick each turn reads at this level: the judge is another model, and may not see the note. */
const AUTO_LEVEL: ThinkingLevel = "low";

/** One look at a note: the connections it may come from, and the login it was made with. */
interface Opening {
	pages: Set<AppSocket>;
	login(): PocketAccess;
}

/** Out of view for more than a glance. The browser may have stopped such a page before it could close its notes. */
const away = ({ hiddenAt }: AppSocket) =>
	hiddenAt !== undefined && Date.now() - hiddenAt >= READING.awayMs;
const inView = ({ pages }: Opening) => [...pages].some((page) => !away(page));

/** A note some page has open, or that was read a moment ago. */
interface Sheet {
	openings: Set<Opening>;
	/** The knight whose model this host turned out not to have. */
	unable?: Guest | undefined;
	/** When there may be something new to read. */
	due?: number;
	/** When the last model call started. */
	read: number;
}

interface Run {
	id: string;
	opening: Opening;
	stop: AbortController;
	/** Whose model has the note now. */
	knight?: string;
}

interface Person {
	scope: Scope;
	sheets: Map<string, Sheet>;
	run?: Run | undefined;
	timer?: ReturnType<typeof setTimeout> | undefined;
}

/**
 * Lets an invited knight's model read a note while a page has it open. It holds only what is open;
 * the invitation, the text and what was read before are asked of the database for each run, and
 * again in the transaction that keeps the answer.
 */
export class KnightReader {
	readonly #people = new Map<string, Person>();
	#stopped = false;

	constructor(
		private readonly host: OwnerAppOptions,
		private readonly completions: Completions,
		private readonly guests: Guests,
		private readonly sockets: Sockets,
		private readonly changed: (scope: Scope, ids: string[]) => void,
	) {
		sockets.onLeft((connection) => {
			const person = this.#people.get(connection.principal.id);
			for (const id of person?.sheets.keys() ?? [])
				this.#close(person, id, ({ pages }) => pages.has(connection));
		});
		sockets.onShown((connection, ms) => {
			const person = this.#people.get(connection.principal.id);
			if (!person || ms < READING.awayMs) return;
			for (const [id, { openings }] of person.sheets)
				if ([...openings].some(({ pages }) => pages.has(connection)))
					this.wake(person.scope, id);
		});
		host.agents.team.onChange(() => {
			for (const { run } of this.#people.values())
				if (
					run?.knight &&
					host.agents.directory.agent(run.knight)?.status !== "active"
				)
					this.#abort(run, "the knight was archived");
		});
	}

	/** The connections of this very login that a look came from: the one it names, or, unnamed, all of them. */
	#pages({ scope, speaker, session }: PocketAccess, page?: string) {
		const pages = new Set<AppSocket>();
		this.sockets.each(
			(c) =>
				active(c) &&
				c.principal.id === scope.owner &&
				c.speakerId === speaker &&
				c.session === session &&
				(page === undefined || c.page === page),
			(c) => pages.add(c),
		);
		return pages;
	}

	open(
		access: PocketAccess,
		id: string,
		login: Opening["login"],
		page?: string,
	) {
		const pages = this.#pages(access, page);
		if (!pages.size || this.#stopped) return;
		const { scope } = access;
		const person: Person = this.#people.get(scope.owner) ?? {
			scope,
			sheets: new Map(),
		};
		this.#people.set(scope.owner, person);
		const sheet = person.sheets.get(id) ?? { openings: new Set(), read: 0 };
		person.sheets.set(id, sheet);
		const known = [...sheet.openings].find(
			(one) => one.pages.symmetricDifference(pages).size === 0,
		);
		if (known) known.login = login;
		else sheet.openings.add({ pages, login });
		this.wake(scope, id);
	}

	close(access: PocketAccess, id: string, page?: string) {
		const left = this.#pages(access, page);
		this.#close(
			this.#people.get(access.scope.owner),
			id,
			({ pages }) => !pages.isDisjointFrom(left),
		);
	}

	#close(
		person: Person | undefined,
		id: string,
		gone: (opening: Opening) => boolean,
	) {
		const sheet = person?.sheets.get(id);
		if (!person || !sheet) return;
		for (const opening of sheet.openings)
			if (gone(opening)) sheet.openings.delete(opening);
		if (person.run?.id === id && !sheet.openings.has(person.run.opening)) {
			// Another page may still have the note open; it gets a run of its own.
			sheet.due = Date.now();
			this.#abort(person.run, "the note was closed");
		}
		this.#next(person);
	}

	/** Nobody reads the note until a page opens it again. */
	shut({ owner }: Scope, id: string) {
		this.#close(this.#people.get(owner), id, () => true);
	}

	/** The invitation ended: a run under it stops, and the open note waits for another. */
	leave({ owner }: Scope, id: string) {
		const run = this.#people.get(owner)?.run;
		if (run?.id === id) this.#abort(run, "the knight was sent away");
	}

	/** There may be something new to read in an open note. A run already on this text goes on. */
	wake({ owner }: Scope, id: string) {
		const person = this.#people.get(owner);
		const sheet = person?.sheets.get(id);
		if (!person || !sheet) return;
		const { run } = person;
		if (run?.id === id && !run.stop.signal.aborted) return;
		sheet.due = Date.now();
		this.#next(person);
	}

	/** The text was saved: a run on the older text is replaced, once the text has rested. */
	reworded({ owner }: Scope, id: string) {
		const person = this.#people.get(owner);
		const sheet = person?.sheets.get(id);
		if (!person || !sheet) return;
		const reads = person.run?.id === id;
		if (!reads && sheet.due === undefined) return;
		sheet.due = Date.now() + READING.settleMs;
		if (person.run && reads) this.#abort(person.run, "the text changed");
		this.#next(person);
	}

	looking({ owner }: Scope, id: string) {
		const run = this.#people.get(owner)?.run;
		return run?.id === id && !!run.knight && !run.stop.signal.aborted;
	}

	/** Whether the note's knight has no model to read it with, as its last reading found. */
	unable({ owner }: Scope, id: string, { agent, born }: Guest) {
		const one = this.#people.get(owner)?.sheets.get(id)?.unable;
		return one?.agent === agent && one.born === born;
	}

	stop() {
		this.#stopped = true;
		for (const { run, timer } of this.#people.values()) {
			clearTimeout(timer);
			if (run) this.#abort(run, "the host stops");
		}
		this.#people.clear();
	}

	#abort(run: Run, why: string) {
		run.stop.abort(new Error(why));
	}

	/** Starts the open note that has waited longest, or waits for its time; one run for a person. A note
	 * no page has in view keeps what it waits for until one does. */
	#next(person: Person) {
		clearTimeout(person.timer);
		if (person.run || this.#stopped) return;
		const now = Date.now();
		let next: { id: string; sheet: Sheet; at: number } | undefined;
		for (const [id, sheet] of person.sheets) {
			const free = sheet.read + READING.gapMs;
			if (!sheet.openings.size) {
				sheet.due = undefined;
				if (free <= now) person.sheets.delete(id);
			} else if (sheet.due !== undefined && [...sheet.openings].some(inView)) {
				const at = Math.max(sheet.due, free);
				if (!next || at < next.at) next = { id, sheet, at };
			}
		}
		if (!person.sheets.size) this.#people.delete(person.scope.owner);
		if (!next) return;
		const { id, sheet, at } = next;
		if (at > now) person.timer = setTimeout(() => this.#next(person), at - now);
		else this.#start(person, id, sheet);
	}

	#start(person: Person, id: string, sheet: Sheet) {
		const opening = [...sheet.openings].find(inView);
		if (!opening) return;
		sheet.due = undefined;
		const run: Run = {
			id,
			opening,
			stop: new AbortController(),
		};
		person.run = run;
		this.#read(person, sheet, run)
			.catch((error: unknown) => {
				// Never the error's text: a provider may quote the note in it.
				if (!run.stop.signal.aborted)
					this.host.logger.warn(
						errorKind(error),
						"an invited knight did not read a note",
					);
			})
			.finally(() => {
				person.run = undefined;
				if (run.knight) this.changed(person.scope, [id]);
				this.#next(person);
			});
	}

	async #read(person: Person, sheet: Sheet, run: Run) {
		const { id, opening } = run;
		const { signal } = run.stop;
		let over = false;
		const lost = () => {
			// A check that ends after the run says nothing: the run gave up its hold on the login.
			if (!over) this.#close(person, id, (one) => one === opening);
		};
		let access: PocketAccess;
		try {
			access = opening.login();
		} catch (error) {
			lost();
			throw error;
		}
		const stands = () => !access.veto() && [...opening.pages].every(active);
		let asking = false;
		const watch = setInterval(() => {
			if (!stands()) lost();
			else if (!inView(opening)) {
				sheet.due = Date.now();
				this.#abort(run, "the note is out of view");
			} else if (!asking) {
				asking = true;
				access
					.recheck()
					.catch(lost)
					.finally(() => {
						asking = false;
					});
			}
		}, READING.watchMs);
		const limit = setTimeout(() => {
			this.host.logger.warn(
				{ ms: READING.runMs },
				"an invited knight took too long to read a note",
			);
			this.#abort(run, "the time limit was reached");
		}, READING.runMs);
		try {
			await access.recheck().catch((error: unknown) => {
				lost();
				throw error;
			});
			const store = new KnightStore(
				this.host.database,
				access.scope,
				access.check,
			);
			const read = await store.unread(id);
			if (!read) return;
			const births = await this.guests.births(access, [read.agent]);
			if (births.get(read.agent) !== read.born) return;
			const { directory, team } = this.host.agents;
			const asked = question(directory.activeAgent(read.agent).prompt, read);
			if (!asked) return;
			signal.throwIfAborted();
			if (!stands()) return lost();
			const { model, thinking } = team.modelOf(read.agent);
			sheet.read = Date.now();
			run.knight = read.agent;
			this.changed(person.scope, [id]);
			let answer: string;
			try {
				answer = await this.completions.complete({
					...asked,
					model,
					thinking: thinking === "auto" ? AUTO_LEVEL : thinking,
					signal,
				});
				sheet.unable = undefined;
			} catch (error) {
				const { agent, born } = read;
				if (!signal.aborted)
					sheet.unable =
						error instanceof ConfigError ? { agent, born } : undefined;
				throw error;
			}
			const { kept, dropped } = proposals(answer, read.body);
			if (dropped)
				this.host.logger.info(
					{ knight: read.agent, dropped },
					"suggestions that do not fit the note were dropped",
				);
			await access.recheck();
			const lockKnight = this.guests.lock(access, read);
			await store.propose(id, read, kept, async (tx) => {
				await lockKnight(tx);
				signal.throwIfAborted();
				if (!stands()) throw new Error("the login no longer stands");
			});
		} finally {
			over = true;
			clearInterval(watch);
			clearTimeout(limit);
			access.close();
		}
	}
}
