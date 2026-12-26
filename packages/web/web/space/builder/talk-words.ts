import type { TalkAsk } from "../../../src/api-types.ts";
import { type Device, type Followed, KeptWords } from "../device.ts";
import { address } from "./address.ts";
import { beyond, isHeld, join, type Kept, without } from "./box-words.ts";

/** The words he is typing to the Builder in one talk, and those sent of which no answer is known. */
export class TalkWords {
	#words: KeptWords<Kept>;
	#composing = false;
	/** Taken while a word was being composed: it leaves the box after that. */
	#taken: string[] = [];
	/** Words from elsewhere that join the box after that. */
	#joining = "";

	constructor(
		private readonly device: Device,
		/** Null for the Space not made yet. */
		private space: string | null,
		private readonly changed: () => void,
	) {
		this.#words = this.#onDevice();
	}
	get #name(): string {
		return `${this.space ?? "new"}/talk`;
	}
	#onDevice(): KeptWords<Kept> {
		return new KeptWords(this.device, this.#name, {
			join,
			held: isHeld,
			without,
		});
	}

	get #now(): Kept {
		return this.#words.now;
	}
	get text(): string {
		return this.#now.text ?? "";
	}
	get doubts(): NonNullable<Kept["doubts"]> {
		return this.#now.doubts ?? [];
	}
	/** Where words are held that were not sent yet, if any are. */
	get held(): string | undefined {
		return isHeld(this.#now) ? this.#name : undefined;
	}

	/** It holds what he sees and types, also when another page has other words by now. */
	write(text: string, sending: boolean): void {
		const { doubts } = this.#now;
		this.#keep({
			...(text && { text }),
			// Without words there is nothing to send again.
			...(doubts && (text.trim() || sending) && { doubts }),
		});
	}
	clear(): void {
		this.#keep({});
	}
	/** While a word is being composed nothing that arrives touches the box. */
	compose(on: boolean): void {
		this.#composing = on;
		if (on || !(this.#taken.length || this.#joining)) return;
		const left = this.#taken.splice(0).reduce(beyond, this.text);
		const { text } = join([{ text: left }, { text: this.#joining }]);
		this.#joining = "";
		this.#keep({ ...this.#now, text });
	}
	/** What came of what other pages of this login did; see `KeptWords`. */
	follow(): Followed {
		return this.#composing ? undefined : this.#words.follow();
	}

	/** The request with these words that went out from here already: they are asked once. */
	outAs(text: string): TalkAsk | undefined {
		return this.#here(this.doubts).find(({ body }) => body.text === text)?.body;
	}
	#here(doubts: NonNullable<Kept["doubts"]>) {
		const { space, draft } = address(this.space);
		return doubts.filter(
			({ body }) => body.space === space && body.draft === draft,
		);
	}
	/** What went out from other pages, and no page knows yet whether it arrived. */
	get elsewhere(): NonNullable<Kept["doubts"]> {
		return this.#here(
			this.#words.others().flatMap(({ doubts = [] }) => doubts),
		);
	}
	/** The rows show that a request of another page arrived. */
	arrived({ requestId, text }: TalkAsk): void {
		this.#words.arrived(requestId, text);
	}
	/** The request with these words that another page left in doubt: it is asked again here, and only once. */
	takeOver(text: string): TalkAsk | undefined {
		const theirs = this.elsewhere.find(({ body }) => body.text === text);
		if (!theirs) return undefined;
		this.#words.takeOver(theirs.body.requestId);
		this.#keep({ ...this.#now, doubts: [...this.doubts, theirs] });
		return theirs.body;
	}
	/** This request goes out next, or none does. A page that closes before the answer does not know it either. */
	out(body?: TalkAsk, after: string | null = null): void {
		const { doubts: _settled, ...kept } = this.#now;
		this.#keep({ ...kept, ...(body && { doubts: [{ body, after }] }) });
	}
	#without({ requestId }: TalkAsk): Kept {
		const { doubts = [], ...kept } = this.#now;
		const left = doubts.filter(({ body }) => body.requestId !== requestId);
		return { ...kept, ...(left.length && { doubts: left }) };
	}
	/** The server did not take them: they stay in the box. */
	refused(body: TalkAsk): void {
		this.#keep(this.#without(body));
	}
	/** The server has these words: they leave the box, and what he typed on after them stays. */
	sent(sent: TalkAsk): void {
		const { text, requestId } = sent;
		if (!this.doubts.some(({ body }) => body.requestId === requestId)) return;
		this.#words.sent(requestId, text);
		const kept = this.#without(sent);
		if (this.#composing) this.#taken.push(text);
		else kept.text = beyond(this.text, text);
		this.#keep(kept);
	}

	/** Goes on as the words of the talk of this Space, together with those that stand there. */
	moveTo(space: string, other?: TalkWords): void {
		const here = this.#now;
		this.#words.take({});
		this.space = space;
		this.#words = this.#onDevice();
		const there = other ? other.#now : this.#now;
		if (this.#composing) this.#joining = there.text ?? "";
		this.#keep(this.#composing ? here : join([here, there]));
	}
	#keep(kept: Kept): void {
		this.#words.take(kept);
		this.changed();
	}
}
