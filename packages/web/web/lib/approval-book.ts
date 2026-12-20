import type {
	ApprovalDetail,
	ApprovalSnapshot,
	ManagedApprovalView,
	NativeApproval,
} from "../../src/api-types.ts";
import {
	type Approval,
	type ApprovalIndex,
	byTime,
	isOpen,
	originalPrompt,
	sourceRoom,
} from "./approval-index.ts";
import type { RoomsState } from "./rooms-types.ts";

interface Binding {
	kind: Approval["kind"];
	generation: string;
	prompt?: string;
	target?: string;
	/** Do not let a subsequent read change a known decision or final outcome. */
	decision?: string;
	final?: string;
}

const forward: Partial<Record<ManagedApprovalView["phase"], number>> = {
	open: 0,
	queued: 1,
	dispatched: 2,
	stopping: 3,
};
const step = (card: ApprovalDetail) =>
	card.kind === "live"
		? card.revision === 1
			? 0
			: 4
		: (forward[card.phase] ?? 4);
export function validRef(value: string) {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
		value,
	);
}

/** Keep only identity and progress across reads. Neither a missing row nor a native outcome
 * supplies a receipt: only an authorized detail read or decision response can do that. */
export class ApprovalBook {
	readonly #keys = new Map<string, Binding>();
	readonly #step = new Map<string, number>();
	readonly #closed = new Set<string>();
	readonly #prompts = new Map<string, string>();
	readonly #retired = new Set<string>();
	readonly #sources = new Map<string, string>();
	readonly #listed = new Map<string, number>();
	disconnect() {
		this.#sources.clear();
	}
	close(prompt: string) {
		this.#closed.add(prompt);
	}
	retire(ref: string) {
		this.#retired.add(ref);
	}
	stopped(ref: string) {
		this.retire(ref);
		this.#step.set(ref, Math.max(3, this.#step.get(ref) ?? 0));
	}

	/** A server-open detail may corroborate clock skew, never grant a new binding. */
	locallyExpired(card: ApprovalDetail, owner: string) {
		return (
			isOpen(card) &&
			!this.#retired.has(card.ref) &&
			Number.isFinite(Date.parse(card.at)) &&
			Date.parse(card.expiresAt) <= Date.now() &&
			this.#bind(card, owner, false)
		);
	}

	#bind(card: ApprovalDetail, owner: string, remember = true) {
		const { ref, generation, kind } = card;
		if (!validRef(ref) || !validRef(generation)) return false;
		const prior = this.#keys.get(ref);
		if (prior && (prior.kind !== kind || prior.generation !== generation))
			return false;
		const prompt =
			kind === "managed"
				? card.prompt
				: card.revision === 1
					? card.frame.id
					: undefined;
		const target = kind === "managed" ? card.target : undefined;
		const decision = kind === "managed" ? card.decision?.choice : undefined;
		const final =
			kind === "managed"
				? step(card) === 4
					? card.phase
					: undefined
				: card.revision === 2
					? card.outcome
					: undefined;
		if (
			(prior?.prompt && prompt && prior.prompt !== prompt) ||
			(prompt &&
				this.#prompts.has(prompt) &&
				this.#prompts.get(prompt) !== ref) ||
			(prior?.decision && decision !== prior.decision) ||
			(prior?.final && final !== prior.final) ||
			(prior?.target && target && prior.target !== target) ||
			(target && !validRef(target))
		)
			return false;
		if (isOpen(card) && prior && prior.prompt !== prompt) return false;
		if (kind === "managed") {
			const o = card.origin;
			if (
				!o.turnId ||
				!(o.kind === "personal"
					? o.scheduled === true
					: o.kind === "web"
						? o.room && o.seat
						: o.kind === "task" &&
							o.owner === owner &&
							o.team &&
							o.taskId &&
							o.conversationId &&
							o.agent &&
							Number.isInteger(o.assignmentVersion))
			)
				return false;
		}
		if (step(card) < (this.#step.get(ref) ?? 0)) return false;
		const source =
			kind === "managed"
				? JSON.stringify(card.origin)
				: card.revision === 1
					? card.room
					: undefined;
		if (source) {
			if (this.#sources.has(ref) && this.#sources.get(ref) !== source)
				return false;
			if (remember) this.#sources.set(ref, source);
		}
		if (!remember) return true;
		if (prompt) this.#prompts.set(prompt, ref);
		this.#keys.set(ref, {
			generation,
			kind,
			...prior,
			...(prompt && { prompt }),
			...(target && { target }),
			...(decision && { decision }),
			...(final && { final }),
		});
		this.#step.set(ref, step(card));
		return true;
	}

	snapshot(
		{ cards, native }: ApprovalSnapshot,
		state: RoomsState,
	): ApprovalIndex {
		const hints = new Map<string, NativeApproval>();
		for (const hint of native) {
			if (!this.#closed.has(hint.prompt) && !state.cards[hint.prompt]?.outcome)
				hints.set(hint.prompt, hint);
		}
		const byRef = new Map<string, Approval>();
		const byPrompt = new Map<string, Approval>();
		for (const card of cards) {
			if (
				!isOpen(card) ||
				this.#retired.has(card.ref) ||
				!Number.isFinite(Date.parse(card.at))
			)
				continue;
			// The local clock can be ahead. Only a source outcome is a tombstone.
			if (!(Date.parse(card.expiresAt) > Date.now())) continue;
			const prompt = originalPrompt(card);
			if (prompt) {
				const hint = hints.get(prompt),
					slot = state.cards[prompt];
				if (
					!hint?.canDecide ||
					hint.kind !== card.kind ||
					byPrompt.has(prompt) ||
					card.frame?.id !== prompt ||
					(slot &&
						(slot.room !== sourceRoom(card) || slot.frame.kind !== "approval"))
				)
					continue;
			}
			if (!this.#bind(card, state.principal?.id ?? "")) continue;
			if (!this.#listed.has(card.ref))
				this.#listed.set(card.ref, Date.parse(card.at));
			byRef.set(card.ref, card);
			if (prompt) byPrompt.set(prompt, card);
		}
		const open = [...byRef.values()].sort(byTime);
		return {
			status: "ready",
			native: hints,
			byRef,
			byPrompt,
			open,
			inline: new Map(
				open.map((card) => [
					card.ref,
					this.#listed.get(card.ref) ?? Date.parse(card.at),
				]),
			),
			pending: new Set(),
		};
	}

	receipt(
		index: ApprovalIndex,
		owner: string,
		ref: string,
		card: ApprovalDetail,
	): ApprovalIndex | undefined {
		if (card.ref !== ref || isOpen(card) || !this.#bind(card, owner)) return;
		this.retire(ref);
		const byRef = new Map(index.byRef),
			byPrompt = new Map(index.byPrompt);
		byRef.set(ref, card);
		const prompt = this.#keys.get(ref)?.prompt;
		if (prompt) {
			this.close(prompt);
			byPrompt.set(prompt, card);
		}
		const inline = new Map(index.inline);
		const opened = this.#listed.get(ref);
		if (opened !== undefined) inline.set(ref, opened);
		return {
			...index,
			byRef,
			byPrompt,
			open: index.open.filter((c) => c.ref !== ref),
			inline,
		};
	}
}
