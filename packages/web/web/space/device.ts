import { DeviceCopies } from "../lib/pocket-copies.ts";
import { local, SPACES } from "../lib/pocket-device.ts";

/** Words of one place that the server took, by a mark they are known by: they stand here no more. */
interface Sent {
	/** Later ones have a higher number. */
	n: number;
	/** The request that took them. */
	id: string;
	name: string;
	length: number;
	mark: string;
}
const SENT = "sent";
const MOST_SENT = 60;

/** A short mark of a text; that two texts of one length share one does not happen by chance. */
function markOf(text: string): string {
	let [a, b] = [0xdeadbeef, 0x41c6ce57];
	for (let at = 0; at < text.length; at++) {
		const code = text.charCodeAt(at);
		a = Math.imul(a ^ code, 0x9e3779b1);
		b = Math.imul(b ^ code, 0x5f356495);
	}
	a = Math.imul(a ^ (a >>> 16), 0x85ebca6b) ^ (b >>> 13);
	b = Math.imul(b ^ (b >>> 16), 0xc2b2ae35) ^ (a >>> 13);
	return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

/**
 * What one login keeps of its Spaces on this device: words not saved yet, and the page it was at.
 * The rules are the notebook's (`lib/pocket-device.ts`): another login, or none, drops all of it, and
 * a page that outlives its login neither reads nor writes any more. Each page keeps a copy of its own.
 */
export class Device extends DeviceCopies<unknown> {
	/** A person edited a draft, not a late save response or a copy arriving from another tab. */
	onEdit?: (source: "entry" | "custom") => void;
	constructor(owner: string, storage = local()) {
		super(owner, storage, SPACES);
	}
	/** The names that begin so and have words kept, whichever page wrote them. */
	override names(start = ""): string[] {
		return super.names().filter((name) => name.startsWith(start));
	}

	/** What was sent from any page, the last one last. */
	sent(): readonly Sent[] {
		const all = this.shared<Sent[]>(SENT);
		return Array.isArray(all) ? all : [];
	}
	/** Notes that these words were sent, and gives the number they have. */
	noteSent(name: string, id: string, text: string): number {
		const all = this.sent();
		const known = all.find((one) => one.id === id);
		if (known) return known.n;
		const n = Math.max(Date.now(), (all.at(-1)?.n ?? 0) + 1);
		const { length } = text;
		const next = [...all, { n, id, name, length, mark: markOf(text) }];
		this.share(SENT, next.slice(-MOST_SENT));
		return n;
	}
}

/** A text without the first whole lines in it that are the ones meant; undefined when none are. */
export function withoutLines(
	text: string,
	length: number,
	isMeant: (lines: string) => boolean,
): string | undefined {
	const from = [
		text.length - text.trimStart().length,
		...[...text.matchAll(/\n/g)].map(({ index }) => index + 1),
	].find(
		(at) =>
			/^[^\S\n]*(\n|$)/.test(text.slice(at + length)) &&
			isMeant(text.slice(at, at + length)),
	);
	if (from === undefined) return undefined;
	const before = text.slice(0, from);
	const after = text.slice(from + length).replace(/^[^\S\n]*\n?/, "");
	if (!before.trim()) return after.trimStart();
	return after.trim() ? before + after : before.replace(/\n$/, "");
}

/** Knows words again that another page sent. */
export class SentWords {
	constructor(
		private readonly all: readonly Sent[],
		/** More requests that are settled, by id. */
		private readonly settled: ReadonlySet<string> = new Set(),
	) {}
	/** The request that has this id was answered. */
	took(id: string | undefined): boolean {
		return this.all.some((one) => one.id === id) || this.settled.has(id ?? "");
	}
	/** Exactly these words were sent. */
	has(text: string): boolean {
		return this.all.some(
			({ length, mark }) => length === text.length && mark === markOf(text),
		);
	}
	/** A text without what was sent: all of it, or whole lines of it. `but`: not by these requests. */
	outOf(text: string, but: readonly string[] = []): string {
		return this.all.reduce(
			(left, { id, length, mark }) =>
				but.includes(id)
					? left
					: (withoutLines(left, length, (lines) => markOf(lines) === mark) ??
						left),
			text,
		);
	}
}

interface Words<T> {
	/** What stands here once the copies of several pages were found, and when there are none. */
	join(copies: readonly NonNullable<T>[]): T;
	/** Whether there is anything to keep. */
	held(words: T): boolean;
	/** What is left of them without those that another page sent. */
	without(words: NonNullable<T>, sent: SentWords): T;
}
/** What came of what other pages did: words were sent from one of them, or only other ones stand here now. */
export type Followed = "sent" | "turned" | undefined;

/**
 * The words that stand in one place of this page. The device has a copy of them for as long as there
 * are any, and other pages of this login have copies of their own: none is lost by what is typed or
 * let go in another one. A page that is loaded finds all of them. Words that were sent stand on no
 * page any more, unless he typed them again after his page had heard of it.
 */
export class KeptWords<T> {
	now: T;
	/** He typed or sent something here since the page loaded. If not, this is what the device has. */
	#own = false;
	/** The last words sent of which this page has heard. */
	#knows = 0;
	/** Requests of other pages that this one answers for, or knows the end of. */
	readonly #taken = new Set<string>();
	/** Notes again what was sent, for a device that had no room for it. */
	#again: (() => void) | undefined;
	constructor(
		private readonly device: Device,
		private readonly name: string,
		private readonly how: Words<T>,
	) {
		this.now = this.#found();
	}
	#found(): T {
		const all = this.device.sent();
		let less = false;
		const copies = this.device.read(this.name).flatMap((copy) => {
			if (typeof copy !== "object" || copy === null) return [];
			// One from before pages told each other of this is taken as it is.
			const { knows = Number.POSITIVE_INFINITY, ...words } = copy as {
				knows?: number;
			};
			const news = this.#after(knows);
			if (!news.length) return [words];
			const left = this.how.without(
				words as NonNullable<T>,
				new SentWords(news),
			);
			less ||= !isSame(left, words);
			return left ? [left] : [];
		}) as NonNullable<T>[];
		this.#knows = all.at(-1)?.n ?? this.#knows;
		const found = this.how.join(copies);
		if (less) this.take(found);
		return found;
	}
	#after(knows: number) {
		return this.device
			.sent()
			.filter(({ n, name }) => n > knows && name === this.name);
	}
	/** Hears of what was sent since, but not by the request `own`; true when there was anything. */
	#hear(own?: string): boolean {
		const news = this.#after(this.#knows).filter(({ id }) => id !== own);
		const [last] = news.slice(-1);
		if (!last) return false;
		this.#knows = last.n;
		const { now } = this;
		if (!now) return true;
		const left = this.how.without(now, new SentWords(news));
		// What he only sees here is for the page to keep on which he typed it.
		if (this.#own || !this.how.held(left)) this.take(left);
		else this.now = left;
		return true;
	}

	/** What stands here from now on, by something he did. A full device keeps nothing, and the page still does. */
	take(next: T): void {
		this.now = next;
		this.#own = this.how.held(next);
		if (this.#own) this.device.keep(this.name, { ...next, knows: this.#knows });
		else this.device.drop(this.name);
		this.#again?.();
		this.#again = undefined;
	}
	/** The same words, told of otherwise. */
	turn(next: T): void {
		if (this.#own) this.take(next);
		else this.now = next;
	}
	/** The server took this text under this request: no page keeps it any more. */
	sent(id: string, text: string): void {
		this.#hear(id);
		const note = () => {
			const n = this.device.noteSent(this.name, id, text);
			this.#knows = Math.max(this.#knows, n);
		};
		note();
		this.#again = note;
	}
	/**
	 * The copies of other pages, to look at. What is in doubt there is so on every page, and was not
	 * taken over by this one.
	 */
	others(): NonNullable<T>[] {
		const sent = new SentWords(this.#after(0), this.#taken);
		return this.device
			.read(this.name, true)
			.flatMap((copy) =>
				typeof copy === "object" && copy !== null
					? (this.how.without(copy as NonNullable<T>, sent) ?? [])
					: [],
			);
	}
	/** This page answers from now on for a request that another one left in doubt. It does so once. */
	takeOver(id: string): void {
		this.#taken.add(id);
	}
	/** A request of another page turned out to have arrived; this one hears of it as the others do. */
	arrived(id: string, text: string): void {
		this.#taken.add(id);
		this.device.noteSent(this.name, id, text);
	}
	/**
	 * Follows what other pages did. What he typed here is kept again if one of them wrote over it or
	 * let it go, unless it was sent. A copy that nobody touched here becomes what the device has now.
	 */
	follow(): Followed {
		const { now } = this;
		const heard = this.#hear();
		if (this.#own) {
			if (!this.device.stands(this.name)) this.take(this.now);
		} else if (this.device.lost(this.name)) this.now = this.#found();
		if (heard) return "sent";
		return isSame(now, this.now) ? undefined : "turned";
	}
}
const isSame = (one: unknown, other: unknown): boolean =>
	JSON.stringify(one) === JSON.stringify(other);
