import type { SpaceCard, SpacesView } from "../../src/api-types.ts";
import { ApiFailure } from "../lib/api.ts";
import { PocketServer } from "../lib/pocket-server.ts";
import { signal } from "../lib/signal.ts";
import { Talks } from "./builder/talks.ts";
import { Device } from "./device.ts";
import { OpenSpace } from "./open-space.ts";

/** Several changes at once are read together. */
const GATHER_MS = 120;

/** The Spaces of one login: the shelf, and each Space that was opened. */
export class SpacesBook {
	readonly owner: string;
	readonly #changed = signal();
	readonly subscribe = this.#changed.subscribe;
	revision = 0;
	readonly server: PocketServer;
	readonly device: Device;
	/** What he says to the Builder. */
	readonly talks: Talks;
	readonly #ended = new AbortController();
	readonly ended = this.#ended.signal;
	/** The live Spaces, the one changed last first; none before the first answer. */
	cards: SpaceCard[] | undefined;
	drafts: NonNullable<SpacesView["drafts"]> = [];
	archived = 0;
	/** The shelf could not be read last time. */
	failed = false;
	/** He has been at the shelf or in a Space since the page loaded. */
	came = false;
	/** The Space he was in last; none when he left from the shelf. */
	last: string | undefined;
	/** The book that should take focus on return from a draft. */
	focusDraft: string | undefined;
	readonly #open = new Map<string, OpenSpace>();
	readonly #told = new Set<string>();
	/** Notices about who sees a Space, by the Space. */
	readonly #shares = new Map<string, AbortController>();
	#timer: ReturnType<typeof setTimeout> | undefined;
	#serial = 0;

	constructor({ owner }: { owner: string }) {
		this.owner = owner;
		this.server = new PocketServer(owner);
		this.device = new Device(owner);
		this.talks = new Talks(this);
	}

	async load(): Promise<void> {
		this.#serial += 1;
		const serial = this.#serial;
		try {
			const {
				spaces,
				archived,
				drafts = [],
			} = await this.server.ask<SpacesView>("spaces");
			if (this.ended.aborted || serial !== this.#serial) return;
			this.cards = spaces;
			this.drafts = drafts;
			for (const id of [...this.#shares.keys()])
				if (!spaces.some((one) => one.id === id)) this.putAway(id);
			this.archived = archived;
			this.failed = false;
		} catch (failure) {
			if (this.ended.aborted || serial !== this.#serial) return;
			this.failed = true;
			// There is nothing here for him any more, so nothing of it stays in view.
			if (failure instanceof ApiFailure && failure.status === 404) {
				this.cards = [];
				this.drafts = [];
				this.archived = 0;
			}
		}
		this.#emit();
	}

	/** A Space, read when it is first asked for. */
	space(id: string): OpenSpace {
		const known = this.#open.get(id);
		if (known) return known;
		const space = new OpenSpace(id, this);
		this.#open.set(id, space);
		// A local share or return can arrive before (or without) a socket frame.
		let previous: string | undefined;
		space.subscribe(() => {
			const view = space.view;
			if (!view || view.by !== null) return;
			const stamp = JSON.stringify([view.version, view.people]);
			const changed = previous !== undefined && stamp !== previous;
			previous = stamp;
			if (changed) this.talks.changed([id]);
		});
		void space.load();
		return space;
	}
	/** The only Space he has, if he has not been here yet: it opens without its shelf. */
	get only(): string | undefined {
		return !this.came && !this.drafts.length && this.cards?.length === 1
			? this.cards[0]?.id
			: undefined;
	}
	/** He stands in this Space, or without one at the shelf. */
	arrive(space?: string): void {
		if (this.came && this.last === space) return;
		this.came = true;
		this.last = space;
		this.#emit();
	}

	/** What another page of this login let go is let go here too. */
	follow(): void {
		for (const space of this.#open.values()) space.follow();
		this.talks.follow();
	}
	/** In how many places words stand that are not saved, or not known to be. */
	unsaved(): number {
		this.follow();
		const names = new Set(
			this.device
				.names("")
				.filter((name) => /\/(words|changes|kept)\/|\/talk$/.test(name)),
		);
		// What the device had no room for stands on the page alone.
		for (const space of this.#open.values())
			for (const name of space.held()) names.add(name);
		for (const name of this.talks.held()) names.add(name);
		return names.size;
	}

	/** For how long a notice about who sees this Space holds: until it is archived, or this login ends. */
	sharing(id: string): AbortSignal {
		const until = this.#shares.get(id) ?? new AbortController();
		this.#shares.set(id, until);
		return until.signal;
	}
	/** It was archived, and with that nobody else sees it. */
	putAway(id: string): void {
		this.#shares.get(id)?.abort();
		this.#shares.delete(id);
	}

	/** The server told of a change of these. */
	changed(ids: readonly string[]): void {
		for (const id of ids) this.#told.add(id);
		this.#timer ??= setTimeout(() => {
			this.#timer = undefined;
			const told = [...this.#told];
			this.#told.clear();
			void this.load();
			for (const id of told) void this.#open.get(id)?.load();
		}, GATHER_MS);
	}
	/** Reads all of it again: what changed while the server was away was not told. */
	again(): void {
		void this.load();
		for (const space of this.#open.values()) void space.load();
		this.talks.again();
	}

	close(): void {
		clearTimeout(this.#timer);
		for (const id of [...this.#shares.keys()]) this.putAway(id);
		this.#ended.abort();
	}

	#emit(): void {
		this.revision += 1;
		this.#changed.emit();
	}
}
