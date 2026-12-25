import type { RecordAdd, SpaceRecord } from "../../src/api-types.ts";
import type { Id } from "../../src/space/types.ts";
import { signal } from "../lib/signal.ts";
import { KeptWords } from "./device.ts";
import type { OpenSpace } from "./open-space.ts";
import { beyond, readTyped, sameWords, type Typed } from "./typed.ts";
import { faultsOf, refusalText } from "./wording.ts";
import { newId, type Outcome } from "./writes.ts";

interface Kept {
	kind?: Id;
	typed?: Record<Id, Typed>;
	/** The request whose answer is not known, as it was sent. */
	doubt?: RecordAdd;
	/** What he typed for the same kind on other pages. One record never gets the words of two of them. */
	beside?: Aside[];
}
export interface Aside {
	kind: Id;
	typed: Typed;
	doubt?: RecordAdd;
}

const isFilled = (typed: Typed) => !sameWords(typed, {});

/** The copies of several pages: the first words for a kind stand in the form, any others beside it. */
function join(copies: readonly Kept[]): Kept {
	const all = copies.flatMap(({ typed = {}, doubt, beside = [] }) => [
		...[
			...new Set([...Object.keys(typed), ...(doubt ? [doubt.kind] : [])]),
		].map(
			(kind): Aside => ({
				kind,
				typed: typed[kind] ?? {},
				...(doubt?.kind === kind && { doubt }),
			}),
		),
		...beside,
	]);
	const kind = copies.find((copy) => copy.kind)?.kind;
	const words: Record<Id, Typed> = {};
	const beside: Aside[] = [];
	let doubt: RecordAdd | undefined;
	for (const [at, one] of all.entries()) {
		if (!one.doubt && !isFilled(one.typed)) continue;
		const known = all
			.slice(0, at)
			.some(
				(other) =>
					other.kind === one.kind &&
					other.doubt?.requestId === one.doubt?.requestId &&
					sameWords(other.typed, one.typed),
			);
		if (known) continue;
		if (words[one.kind] || (one.doubt && doubt)) beside.push(one);
		else {
			words[one.kind] = one.typed;
			doubt ??= one.doubt;
		}
	}
	return {
		...(kind !== undefined && { kind }),
		typed: words,
		...(doubt && { doubt }),
		...(beside.length && { beside }),
	};
}
const isHeld = ({ typed = {}, doubt, beside = [] }: Kept): boolean =>
	doubt !== undefined ||
	beside.length > 0 ||
	Object.values(typed).some(isFilled);

/** What is left once an entry was made of the words, or let go: those it did not hold. */
function without({ kind, vals }: RecordAdd, kept: Kept): Kept {
	const { doubt: _doubt, typed = {}, ...more } = kept;
	const { [kind]: words = {}, ...others } = typed;
	const rest = beyond(words, Object.keys(vals));
	const left = Object.keys(rest).length > 0;
	return { ...more, typed: { ...others, ...(left && { [kind]: rest }) } };
}

/**
 * What a person types into one part of a Space to make a record. It stands by itself, so it goes on
 * while the page shows something else, and on the device until it is saved or thrown away.
 */
export class Words {
	readonly #changed = signal();
	readonly subscribe = this.#changed.subscribe;
	revision = 0;
	readonly #words: KeptWords<Kept>;
	/** The requests of words that stand beside, on their way. */
	readonly #asking = new Set<string>();
	/** A request is on its way. */
	busy = false;
	/** It is the first one with these words, so nothing about it is in doubt yet. */
	sending = false;
	/** What is wrong, by field, and with the whole. */
	faults: Readonly<Record<Id, string>> = {};
	said: string | undefined;
	/** The answer in doubt was the sign-in's. */
	signedOut = false;

	constructor(
		private readonly space: OpenSpace,
		readonly el: Id,
		name: string,
	) {
		this.#words = new KeptWords(space.device, name, { join, held: isHeld });
	}
	get #kept(): Kept {
		return this.#words.now;
	}

	/** The kind he records here, once he chose one. */
	get kind(): Id | undefined {
		return this.#kept.doubt?.kind ?? this.#kept.kind;
	}
	get doubt(): RecordAdd | undefined {
		return this.#kept.doubt;
	}
	/** Nothing can be typed while a request is out: one entry never has two contents. */
	get locked(): boolean {
		return this.busy || this.doubt !== undefined;
	}
	typed(kind: Id): Typed {
		return this.#kept.typed?.[kind] ?? {};
	}
	/** The kinds something stands here for, words or an entry in doubt. */
	kinds(): Id[] {
		const { typed = {}, doubt } = this.#kept;
		return [
			...new Set([...Object.keys(typed), ...(doubt ? [doubt.kind] : [])]),
		];
	}
	/** Whether something stands here that is not saved, or not known to be. */
	get held(): boolean {
		return isHeld(this.#kept);
	}
	/** Other words for a kind that has some in the form: he typed them on another page. */
	get beside(): readonly Aside[] {
		return this.#kept.beside ?? [];
	}

	/**
	 * Another page of this login wrote on, saved these words, or let them go: a copy nobody touched here
	 * follows, and then this is true. What he typed here himself is kept on the device again.
	 */
	follow(): boolean {
		if (!this.#words.follow()) return false;
		this.#tell({ faults: {}, said: undefined });
		return true;
	}
	choose(kind: Id): void {
		this.follow();
		if (this.locked) return;
		this.#tell({ faults: {}, said: undefined });
		this.#words.turn({ ...this.#kept, kind });
		this.#emit();
	}
	write(kind: Id, field: Id, value: string | boolean): void {
		this.follow();
		if (this.locked) return;
		const { [field]: _fault, ...faults } = this.faults;
		this.#tell({ faults, said: undefined });
		const typed = { ...this.typed(kind), [field]: value };
		this.#keep({
			...this.#kept,
			typed: { ...this.#kept.typed, [kind]: typed },
		});
	}
	/** Throws words away: one field, or all of a kind. */
	drop(kind: Id, field?: Id): void {
		const { [kind]: words = {}, ...others } = this.#kept.typed ?? {};
		const { [field ?? ""]: _word, ...rest } = words;
		const left = field !== undefined && Object.keys(rest).length > 0;
		this.#keep({
			...this.#kept,
			typed: { ...others, ...(left && { [kind]: rest }) },
		});
	}

	/**
	 * Lets the entry in doubt go with its words; what became of it is for the records to show. `all`:
	 * also the words its form does not show.
	 */
	letGo(all = false): void {
		const { doubt } = this;
		if (this.busy || !doubt) return;
		this.#keep(without(doubt, this.#kept));
		if (all) this.drop(doubt.kind);
		this.space.told();
	}
	/** Throws away all that stands here. */
	clear(): void {
		if (!this.busy) this.#keep({});
	}
	dropBeside(one: Aside): void {
		this.#putBeside(one);
	}
	/** Asks for the entry in doubt of these words again; the form stays as it is. */
	async askBeside(one: Aside): Promise<SpaceRecord | undefined> {
		const { doubt } = one;
		if (!doubt || this.#asking.has(doubt.requestId)) return undefined;
		this.#asking.add(doubt.requestId);
		const outcome = await this.space.send(this.#asked(doubt));
		this.#asking.delete(doubt.requestId);
		if (outcome.is === "lost") return undefined;
		const saved = outcome.is === "saved";
		const typed = saved
			? beyond(one.typed, Object.keys(doubt.vals))
			: one.typed;
		this.#putBeside(
			one,
			isFilled(typed) ? { kind: one.kind, typed } : undefined,
		);
		if (saved) return outcome.record;
		this.space.say(refusalText(outcome));
		return undefined;
	}
	#putBeside(one: Aside, next?: Aside): void {
		const { beside = [], ...kept } = this.#kept;
		const left = beside.flatMap((other) =>
			other.doubt?.requestId === one.doubt?.requestId &&
			sameWords(other.typed, one.typed)
				? (next ?? [])
				: other,
		);
		this.#keep({ ...kept, ...(left.length && { beside: left }) });
	}
	#asked(body: RecordAdd) {
		return {
			method: "POST" as const,
			path: `spaces/${this.space.id}/records`,
			body,
		};
	}

	/** Sends the words as a new record. Without one: nothing was sent, it was refused, or no answer came. */
	async save(id: Id): Promise<SpaceRecord | undefined> {
		this.follow();
		if (this.locked) return undefined;
		const kind = this.space.kind(id);
		if (!kind) return undefined;
		const read = readTyped(kind, this.typed(id));
		if ("fields" in read) {
			this.#tell({ faults: faultsOf(kind, read.fields), said: undefined });
			return undefined;
		}
		this.sending = true;
		return this.#send({
			requestId: newId(),
			kind: id,
			// The time he pressed, also when the request arrives only later.
			at: new Date().toISOString(),
			vals: read.vals,
		});
	}
	/** Asks for the same record again, under the same id. */
	async askAgain(): Promise<SpaceRecord | undefined> {
		return this.doubt && !this.busy ? this.#send(this.doubt) : undefined;
	}

	async #send(add: RecordAdd): Promise<SpaceRecord | undefined> {
		this.busy = true;
		this.signedOut = false;
		this.#tell({ faults: {}, said: undefined });
		// Kept before it is sent: a page that closes meanwhile does not know the answer either.
		this.#keep({ ...this.#kept, doubt: add });
		const outcome = await this.space.send(this.#asked(add));
		this.busy = false;
		this.sending = false;
		this.#settle(add, outcome);
		return outcome.is === "saved" ? outcome.record : undefined;
	}
	#settle(add: RecordAdd, outcome: Outcome): void {
		if (outcome.is === "lost") {
			this.signedOut = outcome.signedOut === true;
			this.#keep(this.#kept);
			return;
		}
		if (outcome.is === "saved") {
			this.#keep(without(add, this.#kept));
			return;
		}
		const { doubt: _doubt, ...kept } = this.#kept;
		this.#keep(kept);
		const kind = this.space.kind(add.kind);
		this.#tell({
			faults: kind ? faultsOf(kind, outcome.fields ?? {}) : {},
			said: refusalText(outcome),
		});
	}

	#tell({
		faults,
		said,
	}: Pick<Words, "faults"> & { said: string | undefined }) {
		this.faults = faults;
		this.said = said;
		this.#emit();
	}
	#keep(kept: Kept): void {
		this.#words.take(kept);
		this.#emit();
	}
	#emit(): void {
		this.revision += 1;
		this.#changed.emit();
	}
}
