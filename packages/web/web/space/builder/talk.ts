import type {
	PlanPress,
	PlanTurn,
	TalkAsk,
	TalkAsked,
	TalkTurn,
	TalkView,
} from "../../../src/api-types.ts";
import { LIMITS } from "../../../src/space/limits.ts";
import { ApiFailure } from "../../lib/api.ts";
import type { PocketServer } from "../../lib/pocket-server.ts";
import { signal } from "../../lib/signal.ts";
import type { Device } from "../device.ts";
import { newId } from "../writes.ts";
import { type Answer, askOnce } from "./asks.ts";
import { beyond } from "./box-words.ts";
import { atSwap, atWork, isAs, isPlan, seenOf } from "./plan-state.ts";
import { TalkWords } from "./talk-words.ts";
import {
	arrivedInPart,
	askRefused,
	changedElsewhere,
	pressRefused,
	sentElsewhere,
	tooLate,
	unheard,
} from "./wording.ts";

export type Act = "build" | "stop";
/** What a talk tells the login it belongs to. */
export interface TalkHost {
	readonly server: PocketServer;
	readonly device: Device;
	readonly ended: AbortSignal;
	/** The rows went to the Space that this plan made. */
	made(talk: Talk, plan: PlanTurn): void;
	/** A plan is not at what it was at. */
	turned(talk: Talk, turn: TalkTurn, was: PlanTurn): void;
	/** He sends or presses something. */
	began(): void;
	/** It was read or written, or the server has no such talk for this person. */
	told(talk: Talk): void;
}

const AGAIN_MS = 4000;
const AGAIN_MOST_MS = 60_000;

let serial = 0;

/**
 * What is said to the Builder about one Space, or about the one not made yet: the rows as the server
 * has them, the words he is typing, and what he pressed. It outlasts the drawing of it, and goes with
 * the Space that comes of it.
 */
export class Talk {
	readonly #changed = signal();
	readonly subscribe = this.#changed.subscribe;
	revision = 0;
	/** The same for as long as the page stands, also once the talk has a Space. */
	readonly key: string;
	/** The oldest first. */
	turns: readonly TalkTurn[] = [];
	/** There are older ones on the server. */
	earlier = false;
	/** The last plan of the talk, wherever it stands. */
	#last: TalkView["last"];
	/** `gone`: the server has no such talk, or not for this person. */
	state: "waiting" | "ready" | "failed" | "gone" = "waiting";
	/** The words are on their way. */
	sending = false;
	/** What became of the words he last sent, unless they were taken. */
	said: string | undefined;
	/** The press on its way. */
	pressing: { plan: string; act: Act } | undefined;
	/** What became of the last press, at its plan, unless it was taken. */
	note: { plan: string; text: string } | undefined;
	/** How often something he did here was taken: then the newest rows come into view. */
	acted = 0;
	readonly #words: TalkWords;
	/** Presses nobody answered, by plan and act. */
	readonly #lost = new Map<string, PlanPress>();
	#reading: Promise<void> | undefined;
	#more = false;
	/** Counts what was written, for an answer from before one tells nothing new. */
	#writes = 0;
	#again: ReturnType<typeof setTimeout> | undefined;
	#wait = AGAIN_MS;
	/** The last reading was answered. */
	#reached = false;

	constructor(
		/** Null for the Space not made yet. */
		public space: string | null,
		private readonly host: TalkHost,
	) {
		serial += 1;
		this.key = `${serial}`;
		this.#words = new TalkWords(host.device, space, () => this.#emit());
		host.ended.addEventListener("abort", () => clearTimeout(this.#again));
	}

	/** The plan still at work, for which the talk takes no other words. */
	get working(): PlanTurn | undefined {
		return this.turns.find(atWork) as PlanTurn | undefined;
	}
	/** A drawing is waiting for his yes; words he says now are about it. */
	get drawn(): boolean {
		return this.turns.some(
			(turn) => turn.kind === "plan" && turn.state === "open",
		);
	}

	// ── Reading ──

	/** Reads the newest rows. One reading at a time; what is asked during it is read after it. */
	load(): Promise<void> {
		clearTimeout(this.#again);
		if (this.#reading) this.#more = true;
		this.#reading ??= this.#readAll().finally(() => {
			this.#reading = undefined;
		});
		return this.#reading;
	}
	async #readAll(): Promise<void> {
		do {
			this.#more = false;
			await this.#readOnce();
		} while (this.#more && !this.host.ended.aborted);
	}
	#path(before?: string): string {
		const query = new URLSearchParams({
			...(this.space !== null && { space: this.space }),
			...(before !== undefined && { before }),
		}).toString();
		return `spaces/talk${query ? `?${query}` : ""}`;
	}
	async #readOnce(): Promise<void> {
		const { server, ended } = this.host;
		const { space } = this;
		const writes = this.#writes;
		try {
			const view = await server.ask<TalkView>(this.#path());
			const made = await this.#madeOf(view);
			if (ended.aborted) return;
			if (space !== this.space || writes !== this.#writes) {
				this.#more = true;
				return;
			}
			this.#wait = AGAIN_MS;
			this.#reached = true;
			if (made) {
				this.host.made(this, made);
				this.#more = true;
				this.#put([made]);
			} else this.#take(view);
		} catch (failure) {
			if (ended.aborted) return;
			this.#missed(failure);
		}
	}
	/** The plan whose Space took the rows of this talk with it, if they are there no more. */
	async #madeOf(view: TalkView): Promise<PlanTurn | undefined> {
		const last = this.turns.findLast((turn) => turn.kind === "plan");
		if (this.space !== null || !last) return undefined;
		if (view.turns.some(({ id }) => id === last.id)) return undefined;
		try {
			const turn = await this.host.server.ask<TalkTurn>(
				`spaces/plans/${last.id}`,
			);
			return turn.kind === "plan" && turn.live ? turn : undefined;
		} catch (failure) {
			if (failure instanceof ApiFailure && failure.status === 404)
				return undefined;
			throw failure;
		}
	}
	#take(view: TalkView): void {
		const from = this.turns.findIndex(({ id }) => id === view.turns[0]?.id);
		this.#last = view.last;
		// Older rows are not read again. If the last plan is among them and not what it was, they go.
		const isOld = (turn: TalkTurn) =>
			isPlan(turn) && turn.id === view.last?.plan && !isAs(turn, view.last);
		const before = from > 0 ? this.turns.slice(0, from) : [];
		const older = before.some(isOld) ? [] : before;
		if (!older.length) this.earlier = view.earlier;
		const known = this.state === "ready";
		const were = known ? this.turns : [];
		this.state = "ready";
		this.turns = [...older, ...view.turns];
		this.#settleDoubts();
		this.#compare(were, known);
	}
	#missed(failure: unknown): void {
		this.#reached = false;
		const gone = failure instanceof ApiFailure && failure.status === 404;
		if (gone) this.state = "gone";
		else if (this.state !== "ready") this.state = "failed";
		this.#emit();
		this.host.told(this);
		// A server that cannot check a login for a moment answers as if there were no talk; one that
		// never had one is not asked again and again.
		if (gone && !this.turns.length) return;
		this.#again = setTimeout(() => void this.load(), this.#wait);
		this.#wait = Math.min(this.#wait * 2, AGAIN_MOST_MS);
	}
	/** Rows an answer brought: those known are as they are now, the others come last. */
	#put(turns: readonly TalkTurn[]): void {
		this.#writes += 1;
		const before = this.turns;
		const known = new Set(before.map(({ id }) => id));
		this.turns = [
			...before.map((turn) => turns.find(({ id }) => id === turn.id) ?? turn),
			...turns.filter(({ id }) => !known.has(id)),
		];
		this.#compare(before);
	}
	/** `known`: the rows were read before, so what is not among them is new. */
	#compare(before: readonly TalkTurn[], known = true): void {
		const turned = this.turns.flatMap((turn): [TalkTurn, PlanTurn][] => {
			const was = before.find(({ id }) => id === turn.id);
			return was?.kind === "plan" &&
				(turn.kind !== "plan" ||
					turn.state !== was.state ||
					turn.mark !== was.mark)
				? [[turn, was]]
				: [];
		});
		// One from another device can come together with the words it was asked for with.
		const last = this.turns.at(-1);
		if (
			known &&
			last?.kind === "plan" &&
			last.state === "open" &&
			!before.some(({ id }) => id === last.id)
		)
			turned.push([last, { ...last, state: "thinking" }]);
		for (const [{ id }] of turned) {
			// The next press on it is another act.
			for (const act of ["build", "stop"]) this.#lost.delete(`${id} ${act}`);
			if (this.note?.plan === id) this.note = undefined;
		}
		if (
			before.some(atWork) &&
			!this.working &&
			this.said === askRefused("busy")
		)
			this.said = undefined;
		this.#emit();
		this.host.told(this);
		for (const [turn, was] of turned) this.host.turned(this, turn, was);
	}
	/** Reads the rows before those that are here. */
	async readEarlier(): Promise<void> {
		const [first] = this.turns;
		if (!first) return;
		const { space } = this;
		try {
			const view = await this.host.server.ask<TalkView>(this.#path(first.id));
			if (this.host.ended.aborted || space !== this.space) return;
			if (this.turns[0]?.id !== first.id) return;
			this.turns = [...view.turns, ...this.turns];
			this.earlier = view.earlier;
			this.#emit();
		} catch {
			// The button is still there.
		}
	}

	// ── His words ──

	get text(): string {
		return this.#words.text;
	}
	/** Words were sent and nobody knows whether they arrived. */
	get doubt(): boolean {
		return this.#words.doubts.length > 0 && !this.sending;
	}
	/** Words of his stand here that nobody has taken. */
	get held(): string | undefined {
		return this.#words.held;
	}
	/** It holds what he sees and types, also when another page has other words by now. */
	write(text: string): void {
		this.said = undefined;
		this.#words.write(text, this.sending);
	}
	/** While a word is being composed nothing that arrives touches the box. */
	compose(on: boolean): void {
		this.#words.compose(on);
	}
	/**
	 * Another page of this login wrote on, or let words go: a copy nobody touched here follows, and what
	 * he typed here himself is kept on the device again. What was sent there goes here too. True when
	 * he has something to see.
	 */
	follow(): boolean {
		const { held } = this;
		const followed = this.#words.follow();
		if (!followed) return false;
		if (followed === "sent" && held && !this.sending)
			this.said = sentElsewhere();
		this.#emit();
		return true;
	}
	/** Whether the box is not what he pressed at any more: then he is shown what it is, and nothing goes out. */
	#isOther(): boolean {
		const { held } = this;
		if (!this.follow()) return false;
		if (held) this.said ??= changedElsewhere();
		return true;
	}
	/** Throws his words away. */
	clear(): void {
		if (!this.sending) this.#words.clear();
	}

	/** Sends what is in the box, which keeps it until the server has taken it. */
	async send(): Promise<void> {
		if (this.sending) return;
		this.said = undefined;
		if (this.#isOther() || !this.text.trim()) {
			this.#emit();
			return;
		}
		this.sending = true;
		this.host.began();
		this.#emit();
		const body = await this.#toSend();
		const outcome =
			body && (await askOnce<TalkAsked>(this.host.server, "spaces/talk", body));
		this.sending = false;
		if (this.host.ended.aborted) return;
		if (outcome) this.#asked(body, outcome);
		else this.#emit();
	}
	/** The request that goes out, kept before it does; none when it must not, and `said` tells why. */
	async #toSend(): Promise<TalkAsk | undefined> {
		const space = this.space ?? undefined;
		const text = this.text.trim();
		const before = this.#words.outAs(text);
		if (before) return before;
		// The last row here says later whether it arrived; and before other words go out, the rows say
		// whether the first ones did. So they do of the same words that another page left in doubt.
		if (
			this.#words.doubts.length ||
			this.#words.elsewhere.some(({ body }) => body.text === text) ||
			this.state !== "ready"
		) {
			await this.load();
			if (this.host.ended.aborted) return undefined;
			if (!this.#reached) {
				this.said = unheard();
				return undefined;
			}
			// Meanwhile it can have gone out from another page, or turn out to have arrived.
			if (this.#isOther()) return undefined;
			const out = this.#words.outAs(text);
			if (out) return out;
			if (beyond(this.text, text) === this.text) {
				if (this.text.trim()) this.said = arrivedInPart();
				return undefined;
			}
		}
		const theirs = this.#words.takeOver(text);
		if (theirs) return theirs;
		const no =
			[...text].length > LIMITS.talk
				? "too_long"
				: this.working
					? "busy"
					: undefined;
		if (no) this.said = askRefused(no);
		if (no === "busy") void this.load();
		if (no) {
			this.#words.out();
			return undefined;
		}
		const shown = this.turns.findLast(isPlan);
		const last = shown ? { plan: shown.id, ...seenOf(shown) } : this.#last;
		const body: TalkAsk = {
			requestId: newId(),
			...(space !== undefined && { space }),
			text,
			...(last && { saw: last }),
		};
		this.#words.out(body, this.turns.at(-1)?.id ?? null);
		return body;
	}
	#asked(body: TalkAsk, outcome: Answer<TalkAsked>): void {
		if (outcome.is === "lost") {
			this.said = unheard(outcome);
			this.#emit();
			void this.load();
			return;
		}
		if (outcome.is === "refused") {
			this.#words.refused(body);
			this.said = askRefused(outcome.code);
			this.#emit();
			void this.load();
			return;
		}
		this.#words.sent(body);
		this.acted += 1;
		const { me, turn } = outcome.answer;
		this.#put([me, turn]);
		void this.load();
	}
	/** The rows show whether words in doubt arrived. */
	#settleDoubts(): void {
		const arrived = (doubts: TalkWords["doubts"]) =>
			doubts.flatMap(({ body, after }) => {
				const at = this.turns.findIndex(({ id }) => id === after);
				return this.turns
					.slice(at + 1)
					.some((turn) => turn.kind === "me" && turn.text === body.text)
					? body
					: [];
			});
		for (const body of arrived(this.#words.doubts)) {
			this.said = undefined;
			this.#words.sent(body);
		}
		const theirs = arrived(this.#words.elsewhere);
		for (const body of theirs) this.#words.arrived(body);
		// While he sends, it is for the sending to tell what became of the box.
		if (theirs.length && !this.sending) this.follow();
	}
	/** Goes on as the talk of this Space, with the words of either. */
	moveTo(space: string, other?: Talk): void {
		this.space = space;
		this.#words.moveTo(space, other ? other.#words : undefined);
	}

	// ── His presses ──

	/** Builds a plan, or stops it. Pressed again after no answer came, it is the same press. */
	async press(plan: string, act: Act, shown?: PlanTurn): Promise<void> {
		const planNow = () =>
			this.turns.filter(isPlan).find(({ id }) => id === plan);
		// A socket update may already be in memory but not painted yet.
		const seen = shown ?? planNow();
		if (this.pressing || !seen) return;
		const key = `${plan} ${act}`;
		const body = this.#lost.get(key) ?? { requestId: newId(), ...seenOf(seen) };
		this.pressing = { plan, act };
		this.note = undefined;
		this.host.began();
		this.#emit();
		const outcome = await askOnce<PlanTurn>(
			this.host.server,
			`spaces/plans/${plan}/${act}`,
			body,
		);
		// It is not what he saw: he is shown what it is before he can press again.
		if (outcome.is === "refused" && outcome.code === "changed")
			await this.load();
		this.pressing = undefined;
		if (this.host.ended.aborted) return;
		if (outcome.is === "done") {
			this.#lost.delete(key);
			this.acted += 1;
			this.#put([outcome.answer]);
		} else {
			if (outcome.is === "lost") this.#lost.set(key, body);
			else this.#lost.delete(key);
			this.note = {
				plan,
				text:
					outcome.is === "lost"
						? unheard(outcome)
						: act === "stop" && atSwap(planNow())
							? tooLate()
							: pressRefused(outcome.code),
			};
			this.#emit();
		}
		void this.load();
	}

	#emit(): void {
		this.revision += 1;
		this.#changed.emit();
	}
}
