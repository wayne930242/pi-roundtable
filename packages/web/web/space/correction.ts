import type { SpaceRecord } from "../../src/api-types.ts";
import type {
	Field,
	Id,
	Kind,
	Literal,
	QueryRow,
	Vals,
} from "../../src/space/types.ts";
import { translate as t } from "../lib/messages.ts";
import { signal } from "../lib/signal.ts";
import { KeptWords, type SentWords } from "./device.ts";
import type { OpenSpace } from "./open-space.ts";
import {
	beyond,
	liveFields,
	readTyped,
	type Typed,
	touchedIn,
	typedValue,
} from "./typed.ts";
import { faultsOf, refusalText } from "./wording.ts";
import { type Ask, isPutBack } from "./writes.ts";

/** A row that is a record, and not a day of a source. */
export type OwnRow = QueryRow & { kind: Id; version: number };

interface Kept {
	kind: Id;
	/** The version he saw when he began, or was shown since: no change he has not seen is overwritten. */
	version: number;
	/** The fields he touched, and no other: only those are sent. */
	typed: Typed;
	/** What each of them said before he touched it; null for nothing. */
	was?: Readonly<Record<Id, Literal | null>>;
	/** The request whose answer is not known, as it was sent. */
	doubt?: Ask;
	/** What he typed for this record on other pages. */
	beside?: Kept[];
}

const isHeld = (kept: Kept | undefined): boolean =>
	kept !== undefined && (isBegun(kept) || kept.beside !== undefined);
const isBegun = ({ typed, doubt }: Kept): boolean =>
	doubt !== undefined || Object.keys(typed).length > 0;
const isSame = (one: Kept, other: Kept): boolean =>
	one.doubt?.body.requestId === other.doubt?.body.requestId &&
	touchedIn(one.typed) === touchedIn(other.typed);
const withBeside = ({ beside: _, ...kept }: Kept, beside: Kept[]): Kept => ({
	...kept,
	...(beside.length && { beside }),
});
/** The copies of several pages: the sheet shows the first, and the others stand beside it. */
function join(copies: readonly Kept[]): Kept | undefined {
	const all = copies
		.flatMap((copy) => [withBeside(copy, []), ...(copy.beside ?? [])])
		.filter(isBegun);
	const [first, ...others] = all.filter(
		(one, at) => !all.slice(0, at).some((other) => isSame(one, other)),
	);
	return first && withBeside(first, others);
}

/** What stands here without the changes that another page saved. */
function unsaved(kept: Kept, sent: SentWords): Kept {
	const isSent = ({ typed, doubt }: Kept) =>
		sent.took(doubt?.body.requestId) || (!doubt && sent.has(touchedIn(typed)));
	const left = (kept.beside ?? []).filter((one) => !isSent(one));
	const { doubt: _doubt, ...rest } = kept;
	return withBeside(isSent(kept) ? { ...rest, typed: {} } : kept, left);
}

/**
 * What a person does to one record in its sheet. It stands by itself, so his words outlast the sheet
 * when the page takes it away, and on the device until they are saved or he closes the sheet.
 */
export class Correction {
	readonly #changed = signal();
	readonly subscribe = this.#changed.subscribe;
	revision = 0;
	readonly #words: KeptWords<Kept | undefined>;
	readonly #asking = new Set<string>();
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
		name: string,
	) {
		this.#words = new KeptWords<Kept | undefined>(space.device, name, {
			join,
			held: isHeld,
			without: unsaved,
		});
	}
	get #kept(): Kept | undefined {
		return this.#words.now;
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
		return isHeld(this.#kept);
	}
	/** Whether some of it stands in the sheet. */
	get begun(): boolean {
		return this.#kept !== undefined && isBegun(this.#kept);
	}
	/** Other words for this record: he typed them on another page. */
	get beside(): readonly Kept[] {
		return this.#kept?.beside ?? [];
	}

	/** What the record holds now, as far as this page knows. */
	get vals(): Vals | undefined {
		return (this.current ?? this.#row)?.vals;
	}
	/** The fields he touched that say something else now than before he did: his words would replace that. */
	get newer(): Field[] {
		const { kind, vals, typed } = this;
		const was = this.#kept?.was ?? {};
		if (!kind || !vals || this.doubt || this.current?.gone) return [];
		return liveFields(kind).filter(
			({ id }) =>
				Object.hasOwn(typed, id) &&
				Object.hasOwn(was, id) &&
				(vals[id] ?? null) !== was[id] &&
				typedValue(vals[id]) !== typed[id],
		);
	}

	/** Its sheet opens on this row. */
	open(row: OwnRow): this {
		this.#row = row;
		if (this.busy) return this;
		// A refusal can have told of a version that the table has not read yet.
		const { current } = this;
		this.#clear();
		if (current && current.version > row.version) this.current = current;
		return this;
	}
	/** Its sheet stands on the page, or was taken off it: then the page may have to show the words itself. */
	show(on: boolean): void {
		this.shown = on;
		if (!on) {
			if (this.held) this.space.told();
			return;
		}
		this.follow();
		if (this.locked) return;
		if (this.#kept) this.#words.turn(this.#seenNow(this.#kept));
		this.said ??= this.#news();
		this.#emit();
	}
	/**
	 * Another page of this login wrote on, or let words go: a copy nobody touched here follows, and what
	 * he typed here himself is kept on the device again. What was saved there goes here too. True when
	 * he has something to see.
	 */
	follow(): boolean {
		const { held } = this;
		const followed = this.#words.follow();
		if (!followed) return false;
		this.said =
			followed === "sent" && held && !this.busy ? changed() : undefined;
		this.faults = {};
		this.#emit();
		return true;
	}
	/** He closed the sheet: the words in it go. What is on its way goes on, and its words with it. */
	leave(): void {
		this.shown = false;
		if (this.busy) return;
		this.#clear();
		this.#rest(this.#live());
	}
	/** Throws away all that stands here. */
	clear(): void {
		if (this.busy) return;
		this.#clear();
		this.#keep(undefined);
	}
	/** Throws away what the sheet would show, and nothing beside it. */
	letGo(): void {
		if (this.busy) return;
		this.#clear();
		const { doubt: _doubt, ...now } = this.#now();
		this.#keep({ ...now, typed: {} });
	}
	dropBeside(one: Kept): void {
		this.#putBeside(one);
	}
	/** Asks for the change in doubt of these words again; the sheet stays as it is. */
	async askBeside(one: Kept): Promise<void> {
		const { doubt, ...kept } = one;
		if (!doubt || this.#asking.has(doubt.body.requestId)) return;
		this.#asking.add(doubt.body.requestId);
		const outcome = await this.space.send(doubt);
		this.#asking.delete(doubt.body.requestId);
		if (outcome.is === "lost") return;
		const saved = outcome.is === "saved" && !isPutBack(doubt);
		const { vals } = doubt.body;
		if (saved && vals)
			this.#words.sent(doubt.body.requestId, touchedIn(kept.typed));
		const typed = saved
			? beyond(kept.typed, vals ? Object.keys(vals) : this.#live())
			: kept.typed;
		const next = { ...kept, typed };
		this.#putBeside(one, isBegun(next) ? next : undefined);
		if (outcome.is === "refused") this.space.say(refusalText(outcome));
		else if (outcome.record.gone) this.space.removed(outcome.record);
		else this.space.done(t("It was saved after all."));
	}
	#putBeside(one: Kept, next?: Kept): void {
		this.#keep(
			withBeside(
				this.#now(),
				this.beside.flatMap((other) =>
					isSame(other, one) ? (next ?? []) : other,
				),
			),
		);
	}
	/** They hold what he sees and types, also when another page has other words by now. */
	write(field: Id, value: string | boolean): void {
		if (this.locked) return;
		const { [field]: _fault, ...faults } = this.faults;
		this.faults = faults;
		const now = this.#now();
		this.#keep({
			...now,
			typed: { ...now.typed, [field]: value },
			was: { [field]: this.vals?.[field] ?? null, ...now.was },
		});
	}
	drop(field: Id): void {
		const { typed, was, ...now } = this.#now();
		const { [field]: _word, ...left } = typed;
		const { [field]: _was, ...others } = was ?? {};
		this.#keep({ ...now, typed: left, was: others });
	}

	// Each of these answers whether the sheet has nothing more to show.

	async save(): Promise<boolean> {
		if (this.busy) return false;
		// He sees what is saved: when it is not that any more, he is shown what it is.
		if (this.follow()) {
			this.said ??= changed();
			this.#emit();
			return false;
		}
		const { kind } = this;
		if (this.locked || !kind) return false;
		const read = readTyped(kind, this.typed, this.vals);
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
		if (outcome.is === "saved")
			return this.#saved(ask, kept, outcome.record, again);
		const { current, fields = {} } = outcome;
		if (current) this.current = current;
		this.faults = this.kind ? faultsOf(this.kind, fields) : {};
		this.said = current?.gone ? DELETED() : refusalText(outcome);
		this.#keep(this.#seenNow(kept));
		if (!this.shown) this.space.say(this.said);
		return false;
	}
	#saved(ask: Ask, kept: Kept, record: SpaceRecord, again: boolean): boolean {
		// It was put back for the words he has for it: they are saved next.
		if (isPutBack(ask)) {
			this.current = record;
			this.#keep(this.#seenNow(kept));
			this.said = this.#news();
			this.#emit();
			this.space.done(t("Put back"));
			return !this.#live().some((id) => Object.hasOwn(this.typed, id));
		}
		this.#clear();
		const { requestId, vals } = ask.body;
		if (vals) this.#words.sent(requestId, touchedIn(kept.typed));
		this.#rest(vals ? Object.keys(vals) : this.#live());
		if (record.gone) this.space.removed(record);
		else if (again) this.space.done(t("It was saved after all."));
		return true;
	}

	/** The words that go with these fields go; what the sheet did not show stays, for the page to show. */
	#rest(fields: readonly Id[]): void {
		const { doubt: _doubt, ...now } = this.#now();
		this.#keep({ ...now, typed: beyond(now.typed, fields) });
	}
	#live(): Id[] {
		return this.kind ? liveFields(this.kind).map(({ id }) => id) : [];
	}
	/** While its sheet is open he sees what the record says now, so his words are about that from here on. */
	#seenNow(kept: Kept): Kept {
		const { version = 0 } = this.current ?? this.#row ?? {};
		return this.shown && version > kept.version ? { ...kept, version } : kept;
	}
	/** What there is to tell when the sheet opens, or the record is back. */
	#news(): string | undefined {
		if (this.current?.gone) return DELETED();
		return this.newer.length ? refusalText({ code: "stale" }) : undefined;
	}
	/** The record as he saw it, which is what a request is about. */
	#seen() {
		return { id: this.id, version: this.#now().version };
	}
	#now(): Kept {
		const kept = this.#kept;
		if (kept && isBegun(kept)) return kept;
		const now = {
			kind: this.#row?.kind ?? kept?.kind ?? "",
			version: (this.current ?? this.#row)?.version ?? 0,
			typed: {},
		};
		return withBeside(now, kept?.beside ?? []);
	}
	#clear(): void {
		this.current = undefined;
		this.said = undefined;
		this.faults = {};
	}
	#keep(kept: Kept | undefined): void {
		this.#words.take(isHeld(kept) ? kept : undefined);
		this.#emit();
	}
	#emit(): void {
		this.revision += 1;
		this.#changed.emit();
	}
}

const changed = () => refusalText({ code: "stale" });
const DELETED = () => t("It was deleted elsewhere meanwhile.");
