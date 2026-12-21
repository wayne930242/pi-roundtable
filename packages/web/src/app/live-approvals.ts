import type { ChannelKey } from "pi-roundtable";
import type {
	LiveApprovalView,
	NativeApproval,
	PromptFrame,
	PromptOutcome,
	RefusalCode,
} from "../api-types.ts";
import { approvedBy } from "./desk-cards.ts";
import type { Answerer, Open } from "./desk-types.ts";
import {
	type LiveAdmission,
	type LiveApprovalHost,
	withLiveAccess,
} from "./live-approval-access.ts";

export type { LiveAdmission, LiveApprovalHost };

/** Only a producer that can prove the original operation and audience opts in.
 * Keep this generation check synchronous and independent of the turn's callbacks. */
export interface LiveOrigin {
	source: string;
	requester: string;
	current(): boolean;
}

export interface LiveBinding {
	origin: LiveOrigin;
	generation: string;
	expiresAt: number;
	expire(): void;
}

interface Reference {
	ref: string;
	generation: string;
}

export interface LiveProjection extends Reference {
	revision: 1;
	frame: Extract<PromptFrame, { kind: "approval" }>;
	source: string;
	requester: string;
	expiresAt: string;
}

export interface LiveDecision extends Reference {
	revision: number;
	requestId: string;
	choice: "approve" | "decline";
}

/** A decision receipt says nothing about execution. Native answers have no request id. */
export interface LiveReceipt extends Reference {
	revision: 2;
	outcome: Exclude<PromptOutcome, "answered">;
	closedAt: string;
	by?: string;
	requestId?: string;
}

interface Guard {
	room: ChannelKey;
	admits: Open["admits"];
	current: LiveOrigin["current"];
}

interface Terminal extends Guard {
	receipt: LiveReceipt;
}

const REQUEST_ID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// An evicted receipt is unavailable, never grounds to re-open or retry a call.
const MAX_RECEIPTS = 256;

/** A view of the desk's own open cards. The only extra state is a bounded window of
 * authorized terminal acknowledgements, never prompts, continuations or grants. */
export class LiveApprovals {
	readonly #host: LiveApprovalHost;
	readonly #open: ReadonlyMap<string, Open>;
	readonly #closed = new Map<string, Terminal>();
	readonly #listeners = new Set<() => void>();

	watch(listener: () => void) {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}
	changed() {
		for (const listener of this.#listeners) listener();
	}
	owns(ref: string) {
		return !!this.#guard(ref);
	}

	constructor(host: LiveApprovalHost, open: ReadonlyMap<string, Open>) {
		this.#host = host;
		this.#open = open;
	}

	/** Called only by the desk, synchronously with deletion from the native map. */
	closed(open: Open, receipt: LiveReceipt) {
		if (!open.live) return;
		this.#closed.set(receipt.ref, {
			room: open.room,
			admits: open.admits,
			current: open.live.origin.current,
			receipt,
		});
		const first = this.#closed.keys().next();
		if (this.#closed.size > MAX_RECEIPTS && !first.done)
			this.#closed.delete(first.value);
	}

	#guard(ref: string): Guard | undefined {
		const open = this.#open.get(ref);
		return open?.live
			? {
					room: open.room,
					admits: open.admits,
					current: open.live.origin.current,
				}
			: this.#closed.get(ref);
	}

	#eligible(ref: string, who: Answerer, readable: ReadonlySet<ChannelKey>) {
		const guard = this.#guard(ref);
		if (
			!guard ||
			!readable.has(guard.room) ||
			!guard.admits(who) ||
			guard.current() !== true
		)
			return;
		const open = this.#open.get(ref);
		if (open?.live && open.frame.kind === "approval") {
			if (Date.now() < open.live.expiresAt)
				return { open, live: open.live, frame: open.frame };
			open.live.expire();
		}
		return this.#closed.get(ref);
	}

	#view(
		ref: string,
		who: Answerer,
		readable: ReadonlySet<ChannelKey>,
	): LiveProjection | LiveReceipt | undefined {
		const eligible = this.#eligible(ref, who, readable);
		if (!eligible) return;
		if ("receipt" in eligible) return { ...eligible.receipt };
		const { origin, generation, expiresAt } = eligible.live;
		return {
			ref,
			generation,
			revision: 1,
			frame: structuredClone(eligible.frame),
			source: origin.source,
			requester: origin.requester,
			expiresAt: new Date(expiresAt).toISOString(),
		};
	}

	/** Native audience hints never add an ordinary card to the projected list. */
	async snapshot<T>(
		admission: LiveAdmission,
		send: (cards: LiveApprovalView[], native: NativeApproval[]) => T,
	) {
		const rooms = new Set<ChannelKey>();
		for (const open of this.#open.values())
			if (open.frame.kind === "approval") rooms.add(open.room);
		if (!rooms.size) return send([], []);
		return withLiveAccess(this.#host, admission, rooms, (who, readable) => {
			const cards: LiveApprovalView[] = [];
			const native: NativeApproval[] = [];
			for (const [prompt, open] of this.#open) {
				if (open.frame.kind !== "approval" || !readable.has(open.room))
					continue;
				const view = open.live ? this.#view(prompt, who, readable) : undefined;
				if (this.#open.get(prompt) !== open) continue;
				native.push({
					prompt,
					kind: open.live ? "live" : "ordinary",
					canDecide: open.live ? view?.revision === 1 : open.admits(who),
				});
				if (view?.revision === 1 && view.frame.at)
					cards.push({
						...view,
						kind: "live",
						at: view.frame.at,
						room: open.room,
					});
			}
			return send(cards, native);
		});
	}

	async list(admission: LiveAdmission): Promise<LiveProjection[]> {
		const rooms = new Set<ChannelKey>();
		const refs: string[] = [];
		for (const [ref, open] of this.#open) {
			if (!open.live) continue;
			refs.push(ref);
			rooms.add(open.room);
		}
		return (
			(await withLiveAccess(this.#host, admission, rooms, (who, readable) => {
				const result: LiveProjection[] = [];
				for (const ref of refs) {
					const view = this.#view(ref, who, readable);
					if (view?.revision === 1) result.push(view);
				}
				return result;
			})) ?? []
		);
	}

	async notify(admission: LiveAdmission, ref: string, post: () => void) {
		const open = this.#open.get(ref);
		if (!open?.live) return;
		await withLiveAccess(
			this.#host,
			admission,
			new Set([open.room]),
			(who, readable) => {
				const eligible = this.#eligible(ref, who, readable);
				if (eligible && "open" in eligible && eligible.open === open) post();
			},
		);
	}

	async read(admission: LiveAdmission, ref: string) {
		const guard = this.#guard(ref);
		if (!guard) return;
		return withLiveAccess(
			this.#host,
			admission,
			new Set([guard.room]),
			(who, readable) => this.#view(ref, who, readable),
		);
	}

	async decide(admission: LiveAdmission, decision: LiveDecision) {
		const { ref, generation, revision, requestId, choice } = decision;
		if (
			revision !== 1 ||
			typeof requestId !== "string" ||
			!REQUEST_ID.test(requestId) ||
			(choice !== "approve" && choice !== "decline")
		)
			return;
		return this.#claim(
			admission,
			ref,
			generation,
			choice === "approve",
			requestId,
		);
	}

	/** Capture before the first await. An in-flight check may never fall back to late text. */
	native(ref: string, approved: boolean) {
		const generation = this.#open.get(ref)?.live?.generation;
		if (!generation) return;
		return async (
			admission: LiveAdmission,
		): Promise<RefusalCode | undefined> => {
			const receipt = await this.#claim(admission, ref, generation, approved);
			return receipt ? undefined : "unknown_prompt";
		};
	}

	async #claim(
		admission: LiveAdmission,
		ref: string,
		generation: string,
		approved: boolean,
		requestId?: string,
	): Promise<LiveReceipt | undefined> {
		const guard = this.#guard(ref);
		if (!guard) return;
		const open = this.#open.get(ref);
		const guardDecision = open?.guardDecision;
		const check = (approved || guardDecision) && open?.admitNow;
		return withLiveAccess(
			this.#host,
			admission,
			new Set([guard.room]),
			(who, readable) => {
				const eligible = this.#eligible(ref, who, readable);
				if (!eligible) return;
				if ("receipt" in eligible)
					return eligible.receipt.generation === generation
						? { ...eligible.receipt }
						: undefined;
				if (eligible.live.generation !== generation) return;
				eligible.open.end({ type: "approval", approved }, who, requestId);
				const ended = this.#closed.get(ref);
				return ended && { ...ended.receipt };
			},
			check
				? async (who, readable) => {
						const eligible = this.#eligible(ref, who, readable);
						if (!eligible) return false;
						if ("receipt" in eligible) return true;
						return (
							eligible.live.generation === generation &&
							(await check(approvedBy(who))) === true
						);
					}
				: undefined,
			guardDecision
				? async (who, commit) => {
						// A concurrent winner left only a receipt, not a new decision.
						if (this.#open.get(ref) !== open) return commit();
						await guardDecision(approvedBy(who), commit);
					}
				: undefined,
		);
	}
}
