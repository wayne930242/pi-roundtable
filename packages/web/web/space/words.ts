import type { RecordAdd, SpaceRecord } from "../../src/api-types.ts";
import type { Id } from "../../src/space/types.ts";
import { signal } from "../lib/signal.ts";
import { type Device, KeptWords, SentWords } from "./device.ts";
import type { OpenSpace } from "./open-space.ts";
import { beyond, readTyped, sameWords, type Typed, wordsOf } from "./typed.ts";
import {
	faultsOf,
	refusalText,
	sameElsewhere,
	savedElsewhere,
	typedElsewhere,
} from "./wording.ts";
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

/** What a copy holds for one kind. */
interface Found extends Aside {
	/** The requests that he was shown beside these words, so that these are another entry. */
	shown?: (string | undefined)[];
}

const isFilled = (typed: Typed) => !sameWords(typed, {});

/** The copies of several pages: the first words for a kind stand in the form, any others beside it. */
function join(copies: readonly Kept[]): Kept {
	const all: Found[] = copies.flatMap(({ typed = {}, doubt, beside = [] }) => [
		...[
			...new Set([...Object.keys(typed), ...(doubt ? [doubt.kind] : [])]),
		].map((kind) => ({
			kind,
			typed: typed[kind] ?? {},
			...(doubt?.kind === kind && { doubt }),
			shown: beside.map(({ doubt }) => doubt?.requestId),
		})),
		...beside,
	]);
	const kind = copies.find((copy) => copy.kind)?.kind;
	const words: Record<Id, Typed> = {};
	const beside: Aside[] = [];
	let doubt: RecordAdd | undefined;
	for (const [at, { shown, ...one }] of all.entries()) {
		if (!one.doubt && !isFilled(one.typed)) continue;
		const known = all
			.slice(0, at)
			.some(
				(other) =>
					other.kind === one.kind &&
					other.doubt?.requestId === one.doubt?.requestId &&
					sameWords(other.typed, one.typed),
			);
		// The same words that went out from another page: they are asked for there, and never twice.
		const out =
			!one.doubt &&
			all.some(
				(other) =>
					other.doubt?.kind === one.kind &&
					!shown?.includes(other.doubt.requestId) &&
					sameWords(other.typed, one.typed),
			);
		if (known || out) continue;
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

const asText = (kind: Id, typed: Typed) => `${kind} ${wordsOf(typed)}`;

/** Unopened forms and copies another tab wrote after this one last read the form. */
export function unreadDrafts(device: Device, name: string): Typed[] {
	const copies = device.read(name, true) as Kept[];
	const { typed = {}, beside = [] } = unsaved(
		join(copies),
		new SentWords(device.sent()),
	);
	return [...Object.values(typed), ...beside.map((one) => one.typed)];
}
/** What stands here without the entries that another page saved. */
function unsaved(kept: Kept, sent: SentWords): Kept {
	const { typed = {}, doubt, beside = [], ...more } = kept;
	const isSent = (one: Aside) =>
		sent.took(one.doubt?.requestId) ||
		(!one.doubt && sent.has(asText(one.kind, one.typed)));
	const isDone = sent.took(doubt?.requestId);
	const words = Object.entries(typed).filter(
		([kind, typed]) =>
			!isSent({ kind, typed, ...(doubt?.kind === kind && { doubt }) }),
	);
	const left = beside.filter((one) => !isSent(one));
	return {
		...more,
		typed: Object.fromEntries(words),
		...(doubt && !isDone && { doubt }),
		...(left.length && { beside: left }),
	};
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
		this.#words = new KeptWords(space.device, name, {
			join,
			held: isHeld,
			without: unsaved,
		});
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
	 * Another page of this login wrote on, or let words go: a copy nobody touched here follows, and what
	 * he typed here himself is kept on the device again. What was saved there goes here too. True when
	 * he has something to see.
	 */
	follow(): boolean {
		const { held } = this;
		const followed = this.#words.follow();
		if (!followed) return false;
		const said =
			followed === "sent" && held && !this.busy ? savedElsewhere() : undefined;
		this.#tell({ faults: {}, said });
		return true;
	}
	choose(kind: Id): void {
		this.follow();
		if (this.locked) return;
		this.#tell({ faults: {}, said: undefined });
		this.#words.turn({ ...this.#kept, kind });
		this.#emit();
	}
	/** They hold what he sees and types, also when another page has other words by now. */
	write(kind: Id, field: Id, value: string | boolean): void {
		if (this.locked) return;
		this.space.device.onEdit?.("entry");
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
		if (saved) this.#words.sent(doubt.requestId, asText(one.kind, one.typed));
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
		if (this.busy) return undefined;
		// He sees what is saved: when it is not that any more, he is shown what it is.
		if (this.follow()) {
			this.#tell({ faults: {}, said: this.said ?? typedElsewhere() });
			return undefined;
		}
		if (this.locked) return undefined;
		const kind = this.space.kind(id);
		if (!kind) return undefined;
		const read = readTyped(kind, this.typed(id));
		if ("fields" in read) {
			this.#tell({ faults: faultsOf(kind, read.fields), said: undefined });
			return undefined;
		}
		const out = this.#outAs(id);
		if (out?.doubt) {
			this.#words.takeOver(out.doubt.requestId);
			this.#keep({ ...this.#kept, beside: [...this.beside, out] });
			this.#tell({ faults: {}, said: sameElsewhere() });
			this.space.told();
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
	/**
	 * The entry with the same words that went out from another page, and whose answer is not known. He is
	 * shown it once: only he can tell whether what he saves is that one or another.
	 */
	#outAs(kind: Id): Aside | undefined {
		const typed = this.typed(kind);
		return this.#words
			.others()
			.flatMap(({ typed: theirs = {}, doubt, beside = [] }) => [
				...(doubt
					? [{ kind: doubt.kind, typed: theirs[doubt.kind] ?? {}, doubt }]
					: []),
				...beside,
			])
			.find((one) => one.doubt?.kind === kind && sameWords(one.typed, typed));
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
		// An expired retry says nothing about the earlier attempt. Only a first send is certain.
		if (
			this.sending &&
			this.space.guest &&
			outcome.is === "lost" &&
			outcome.expired
		) {
			this.sending = false;
			const { doubt: _, ...kept } = this.#kept;
			this.#keep(kept);
			return;
		}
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
			const typed = asText(add.kind, this.typed(add.kind));
			this.#words.sent(add.requestId, typed);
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
