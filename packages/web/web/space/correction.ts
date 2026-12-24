import type { SpaceRecord } from "../../src/api-types.ts";
import type { Id, Kind, QueryRow } from "../../src/space/types.ts";
import { translate as t } from "../lib/messages.ts";
import { signal } from "../lib/signal.ts";
import type { OpenSpace } from "./open-space.ts";
import { readTyped, type Typed } from "./typed.ts";
import { faultsOf, refusalText } from "./wording.ts";
import type { Ask } from "./writes.ts";

/** A row that is a record, and not a day of a source. */
export type OwnRow = QueryRow & { kind: Id; version: number };

interface Kept {
	kind: Id;
	/** The version he saw when he began, or was shown since. */
	version: number;
	/** The fields he touched, and no other: only those are sent. */
	typed: Typed;
	/** The request whose answer is not known, as it was sent. */
	doubt?: Ask;
}

/**
 * What a person does to one record in its sheet. It stands by itself, so his words outlast the sheet
 * when the page takes it away, and on the device until they are saved or he closes the sheet.
 */
export class Correction {
	readonly #changed = signal();
	readonly subscribe = this.#changed.subscribe;
	revision = 0;
	#kept: Kept | undefined;
	#row: OwnRow | undefined;
	/** What the record is now, once it turned out not to be what was opened. */
	current: SpaceRecord | undefined;
	busy = false;
	/** What is on its way was asked before, and got no answer. */
	asking = false;
	/** The answer in doubt was the sign-in's. */
	signedOut = false;
	faults: Readonly<Record<Id, string>> = {};
	said: string | undefined;
	/** Its sheet is open, so what becomes of a request is told there. */
	shown = false;

	constructor(
		private readonly space: OpenSpace,
		readonly id: string,
		private readonly name: string,
	) {
		const kept = space.device.get(name);
		if (typeof kept === "object" && kept !== null) this.#kept = kept as Kept;
	}

	get kind(): Kind | undefined {
		const id = this.#row?.kind ?? this.#kept?.kind;
		return this.space.view?.def.kinds.find((kind) => kind.id === id);
	}
	get typed(): Typed {
		return this.#kept?.typed ?? {};
	}
	get doubt(): Ask | undefined {
		return this.#kept?.doubt;
	}
	/** Nothing can be typed while a request is out: one change never has two contents. */
	get locked(): boolean {
		return this.busy || this.doubt !== undefined;
	}
	/** Whether something stands here that is not saved, or not known to be. */
	get held(): boolean {
		return this.doubt !== undefined || Object.keys(this.typed).length > 0;
	}

	/** Its sheet opens on this row. */
	open(row: OwnRow): this {
		this.#row = row;
		if (!this.busy) this.#clear();
		return this;
	}
	/** Its sheet stands on the page, or was taken off it: then the page may have to show the words itself. */
	show(on: boolean): void {
		this.shown = on;
		if (!on && this.held) this.space.told();
	}
	/** He closed the sheet. What is on its way goes on, and its words with it. */
	leave(): void {
		this.shown = false;
		if (this.busy) return;
		this.#clear();
		this.#keep(undefined);
	}
	write(field: Id, value: string | boolean): void {
		if (this.locked) return;
		const { [field]: _fault, ...faults } = this.faults;
		this.faults = faults;
		this.#keep({ ...this.#now(), typed: { ...this.typed, [field]: value } });
	}
	drop(field: Id): void {
		const { [field]: _word, ...typed } = this.typed;
		this.#keep({ ...this.#now(), typed });
	}

	// Each of these answers whether the sheet has nothing more to show.

	async save(): Promise<boolean> {
		const { kind } = this;
		if (this.locked || !kind) return false;
		const read = readTyped(kind, this.typed, (this.current ?? this.#row)?.vals);
		if ("fields" in read) {
			this.faults = faultsOf(kind, read.fields);
			this.#emit();
			return false;
		}
		if (!Object.keys(read.given).length) {
			this.leave();
			return true;
		}
		return this.#send(this.space.change(this.#seen(), read.given));
	}
	async touch(act: "remove" | "restore"): Promise<boolean> {
		return !this.locked && this.#send(this.space.touch(act, this.#seen()));
	}
	/** Asks for the same again, under the same id. */
	async askAgain(): Promise<boolean> {
		return (
			this.doubt !== undefined && !this.busy && this.#send(this.doubt, true)
		);
	}

	async #send(ask: Ask, again = false): Promise<boolean> {
		this.busy = true;
		this.asking = again;
		this.signedOut = false;
		this.said = undefined;
		this.faults = {};
		// Kept before it is sent: a page that closes meanwhile does not know the answer either.
		this.#keep({ ...this.#now(), doubt: ask });
		const outcome = await this.space.send(ask);
		this.busy = false;
		if (outcome.is === "lost") {
			this.signedOut = outcome.signedOut === true;
			this.#emit();
			if (!this.shown)
				this.space.unsure(
					t("Not sure whether it was saved."),
					() => void this.askAgain(),
				);
			return false;
		}
		const { doubt: _doubt, ...kept } = this.#now();
		if (outcome.is === "saved") return this.#saved(kept, outcome.record, again);
		const { current, fields = {} } = outcome;
		if (current) {
			this.current = current;
			kept.version = current.version;
		}
		this.faults = this.kind ? faultsOf(this.kind, fields) : {};
		this.said = current?.gone
			? t("It was deleted elsewhere meanwhile.")
			: refusalText(outcome);
		this.#keep(kept);
		if (!this.shown) this.space.say(this.said);
		return false;
	}
	#saved(kept: Kept, record: SpaceRecord, again: boolean): boolean {
		// It was put back for the words he has for it: they are saved next.
		if (this.current?.gone && !record.gone) {
			this.current = record;
			this.#keep({ ...kept, version: record.version });
			this.space.done(t("Put back"));
			return !this.held;
		}
		this.#clear();
		this.#keep(undefined);
		if (record.gone) this.space.removed(record);
		else if (again) this.space.done(t("It was saved, and only once."));
		return true;
	}

	/** The record as he saw it, which is what a request is about. */
	#seen() {
		return { id: this.id, version: this.#now().version };
	}
	#now(): Kept {
		return (
			this.#kept ?? {
				kind: this.#row?.kind ?? "",
				version: (this.current ?? this.#row)?.version ?? 0,
				typed: {},
			}
		);
	}
	#clear(): void {
		this.current = undefined;
		this.said = undefined;
		this.faults = {};
	}
	#keep(kept: Kept | undefined): void {
		this.#kept = kept;
		if (!this.held) this.#kept = undefined;
		this.space.device.put(this.name, this.#kept);
		this.#emit();
	}
	#emit(): void {
		this.revision += 1;
		this.#changed.emit();
	}
}
