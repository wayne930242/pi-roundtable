import type {
	PlanPress,
	PlanSeen,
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
import { askRefused, pressRefused, tooLate, unheard } from "./wording.ts";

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

/** A request whose answer is not known, and the row that was the last one before it. */
interface Doubt {
	body: TalkAsk;
	after: string | null;
}
interface Kept {
	text?: string;
	doubt?: Doubt;
}

/** What is being put up, or is up, cannot be stopped. */
const atSwap = (turn: PlanTurn | undefined): boolean =>
	turn?.state === "live" || (turn?.state === "building" && !turn.may);

const AGAIN_MS = 4000;
const AGAIN_MOST_MS = 60_000;

export const atWork = (turn: TalkTurn | undefined): boolean =>
	turn?.kind === "plan" &&
	(turn.state === "thinking" || turn.state === "building");

/** What of a plan stands on the page: a press on it is about that and nothing newer. */
const seenOf = ({ state, mark }: PlanTurn): PlanSeen => ({
	state,
	...(mark !== undefined && { mark }),
});
const isPlan = (turn: TalkTurn): turn is PlanTurn => turn.kind === "plan";

/** What is left of the box once `sent` was taken: what he typed on after it, or all of it if he changed it. */
function beyond(text: string, sent: string): string {
	const from = text.trimStart();
	return from.startsWith(sent) ? from.slice(sent.length).trimStart() : text;
}

const joined = (...texts: string[]): string =>
	texts.filter((one) => one.trim()).join("\n");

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
	#kept: Kept;
	/** He typed something here since the page loaded. If not, this is a copy of what the device has. */
	#own = false;
	#composing = false;
	/** Taken while a word was being composed: it leaves the box after that. */
	#taken: string[] = [];
	/** Words from elsewhere that join the box after that. */
	#joining = "";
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
		this.#kept = this.#read();
		host.ended.addEventListener("abort", () => clearTimeout(this.#again));
	}

	get #name(): string {
		return `${this.space ?? "new"}/talk`;
	}
	#read(): Kept {
		const kept = this.host.device.get(this.#name);
		return typeof kept === "object" && kept !== null ? kept : {};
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
		const older = from > 0 ? this.turns.slice(0, from) : [];
		if (!older.length) this.earlier = view.earlier;
		const before = this.state === "ready" ? this.turns : [];
		this.state = "ready";
		this.turns = [...older, ...view.turns];
		this.#settleDoubt();
		this.#compare(before);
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
	#compare(before: readonly TalkTurn[]): void {
		const turned = this.turns.flatMap((turn): [TalkTurn, PlanTurn][] => {
			const was = before.find(({ id }) => id === turn.id);
			return was?.kind === "plan" &&
				(turn.kind !== "plan" ||
					turn.state !== was.state ||
					turn.mark !== was.mark)
				? [[turn, was]]
				: [];
		});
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
		return this.#kept.text ?? "";
	}
	/** Words were sent and nobody knows whether they arrived. */
	get doubt(): boolean {
		return this.#kept.doubt !== undefined && !this.sending;
	}
	/** Words of his stand here that nobody has taken. */
	get held(): string | undefined {
		return this.text.trim() ? this.#name : undefined;
	}
	write(text: string): void {
		this.follow();
		this.said = undefined;
		const { doubt } = this.#kept;
		this.#keep({
			...(text && { text }),
			// Without words there is nothing to send again.
			...(doubt && (text.trim() || this.sending) && { doubt }),
		});
	}
	/** While a word is being composed nothing that arrives touches the box. */
	compose(on: boolean): void {
		this.#composing = on;
		if (on || !(this.#taken.length || this.#joining)) return;
		const left = this.#taken.splice(0).reduce(beyond, this.text);
		const text = joined(left, this.#joining);
		this.#joining = "";
		this.#keep({ ...this.#kept, text });
	}
	/** Another page of this login sent these words, or let them go: a copy nobody touched here goes too. */
	follow(): void {
		if (!this.held || !this.host.device.gone(this.#name)) return;
		if (this.#own) this.host.device.put(this.#name, this.#kept);
		if (this.#own || this.sending) return;
		this.#kept = {};
		this.#emit();
	}
	/** Throws his words away. */
	clear(): void {
		if (!this.sending) this.#keep({});
	}

	/** Sends what is in the box, which keeps it until the server has taken it. */
	async send(): Promise<void> {
		this.follow();
		if (this.sending || !this.text.trim()) return;
		this.sending = true;
		this.said = undefined;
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
		const { doubt } = this.#kept;
		if (doubt?.body.text === this.text.trim() && doubt.body.space === space)
			return doubt.body;
		// The last row here says later whether it arrived; and before other words go out, the rows say
		// whether the first ones did.
		if (doubt || this.state !== "ready") {
			await this.load();
			if (this.host.ended.aborted) return undefined;
			if (!this.#reached) {
				this.said = unheard();
				return undefined;
			}
		}
		const { doubt: _settled, ...kept } = this.#kept;
		const text = this.text.trim();
		const no =
			[...text].length > LIMITS.talk
				? "too_long"
				: this.working
					? "busy"
					: undefined;
		if (no) this.said = askRefused(no);
		if (no === "busy") void this.load();
		if (no || !text) {
			this.#keep(kept);
			return undefined;
		}
		const last = this.turns.findLast(isPlan);
		const body: TalkAsk = {
			requestId: newId(),
			...(space !== undefined && { space }),
			text,
			...(last && { saw: { plan: last.id, ...seenOf(last) } }),
		};
		// A page that closes before the answer does not know it either.
		this.#keep({
			...kept,
			doubt: { body, after: this.turns.at(-1)?.id ?? null },
		});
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
			const { doubt: _doubt, ...kept } = this.#kept;
			this.#keep(kept);
			this.said = askRefused(outcome.code);
			this.#emit();
			void this.load();
			return;
		}
		this.#sent(body);
		this.acted += 1;
		const { me, turn } = outcome.answer;
		this.#put([me, turn]);
		void this.load();
	}
	/** The rows show whether words in doubt arrived. */
	#settleDoubt(): void {
		const { doubt } = this.#kept;
		if (!doubt) return;
		const at = this.turns.findIndex(({ id }) => id === doubt.after);
		const { text } = doubt.body;
		if (
			this.turns
				.slice(at + 1)
				.some((turn) => turn.kind === "me" && turn.text === text)
		) {
			this.said = undefined;
			this.#sent(doubt.body);
		}
	}
	/** The server has these words: they leave the box, and what he typed on after them stays. */
	#sent({ requestId, text }: TalkAsk): void {
		const { doubt, ...kept } = this.#kept;
		if (doubt?.body.requestId !== requestId) return;
		if (this.#composing) this.#taken.push(text);
		else kept.text = beyond(this.text, text);
		this.#keep(kept);
	}
	/** Goes on as the talk of this Space, with the words of either. */
	moveTo(space: string, other?: Talk): void {
		const { device } = this.host;
		device.put(this.#name, undefined);
		this.space = space;
		const there = other?.text ?? this.#read().text ?? "";
		if (this.#composing) this.#joining = there;
		this.#keep({
			...this.#kept,
			text: this.#composing ? this.text : joined(this.text, there),
		});
	}
	#keep(kept: Kept): void {
		const had = this.held;
		this.#kept = kept;
		this.#own = this.held !== undefined;
		// With nothing before and after, what another page has kept under this name is not this one's to drop.
		if (had || this.held)
			this.host.device.put(this.#name, this.held ? kept : undefined);
		this.#emit();
	}

	// ── His presses ──

	/** Builds a plan, or stops it. Pressed again after no answer came, it is the same press. */
	async press(plan: string, act: Act): Promise<void> {
		const planNow = () =>
			this.turns.filter(isPlan).find(({ id }) => id === plan);
		const seen = planNow();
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
