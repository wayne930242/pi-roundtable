import type { ChannelKey, TurnResult } from "../domain/conversation.ts";
import type { TurnRequest } from "../domain/ports.ts";
import { isTaskHelperChannel, isTodoChannel } from "../domain/task-channel.ts";
import { messages } from "../i18n/index.ts";
import type {
	ManagedAccess,
	ManagedApprovals,
	ManagedBinding,
	ManagedCall,
	ManagedGrace,
	ManagedOccasion,
	ManagedOrigin,
	ManagedRef,
} from "../plugin-api/managed-approvals.ts";
import { checkedBinding, InvalidOperation } from "./approval-record.ts";
import { conversationKind } from "./conversation-sessions.ts";
import type {
	ExactEvidence,
	ExactHold,
	ExactSource,
} from "./extensions/exact-held.ts";
import { CONFIRMATION_TTL_MS } from "./extensions/held-calls.ts";
import { validOccasion } from "./managed-proofs.ts";
import {
	captureBinding,
	type HoldBinding,
	managedPresentation,
	managedSource,
} from "./managed-record.ts";
import type { PersonalStage } from "./managed-reservations.ts";
import { activeSelection, type RegisteredSource } from "./managed-tools.ts";
import type { PromptSlot } from "./prompt-slot.ts";
import type { ChannelSession } from "./runtime-types.ts";

export interface Captured {
	binding: HoldBinding;
	hold: ExactHold;
	policy: ExactEvidence["policy"];
	grace?: ManagedGrace;
	reservation?: PersonalStage;
}

export function retired({ binding, policy, grace }: Captured) {
	return (
		binding.expiresAt <= Date.now() ||
		policy.supersede?.aborted ||
		grace?.withdraw?.aborted
	);
}

export function closeGrace(grace?: ManagedGrace) {
	try {
		grace?.close();
	} catch {
		/* The native presenter cannot keep a grant alive. */
	}
}

/** A handle is accepted by identity, once, and cannot be committed until runTurn and
 * its session lease both succeeded. Only status queries see the staged calls. */
export class ManagedOrigins {
	readonly #checkAuto: CheckAuto;
	readonly #unused = new WeakMap<ManagedOrigin, Stage>();
	readonly #pending = new Set<Stage>();
	readonly #publish: (stage: Stage) => Promise<void>;
	constructor(publish: (stage: Stage) => Promise<void>, checkAuto: CheckAuto) {
		this.#publish = publish;
		this.#checkAuto = checkAuto;
	}

	begin(
		source: RegisteredSource,
		locator: Parameters<ReturnType<ManagedApprovals["register"]>["begin"]>[0],
	): ManagedOrigin {
		const stage = new Stage(
			source,
			this.#checkAuto,
			locator.turnId,
			locator.proof,
			locator.occasion,
		);
		let committing = false;
		let settled = locator.settled;
		const abandoned = () => finish();
		const finish = (deadline?: number) => {
			if (!settled) return;
			stage.abort.signal.removeEventListener("abort", abandoned);
			const notify = settled;
			settled = undefined;
			try {
				notify(deadline);
			} catch {
				/* A watch cannot undo a committed handoff. */
			}
		};
		// A reset or failed turn discards the stage without calling handle.discard().
		if (settled)
			stage.abort.signal.addEventListener("abort", abandoned, { once: true });
		const handle: ManagedOrigin = Object.freeze({
			published: () => structuredClone(stage.published),
			commit: async () => {
				if (!stage.ready || !this.#pending.has(stage))
					throw new InvalidOperation();
				stage.ready = false;
				committing = true;
				const calls = [...stage.calls];
				const claims = calls.flatMap((c) => c.reservation ?? []);
				try {
					await this.#publish(stage);
				} catch (error) {
					this.#discard(stage);
					throw error;
				} finally {
					// Publication already replaced its provisional rows. A different
					// transaction on a pin's lane can be awaiting this commit's reply.
					for (const claim of claims) claim.release();
					// A reentrant discard does not own already transferred siblings.
					if (settled)
						finish(
							stage.published.length
								? calls.reduce(
										(last, c) => Math.max(last, c.binding.expiresAt),
										0,
									)
								: undefined,
						);
				}
				this.#pending.delete(stage);
			},
			discard: () => {
				this.#unused.delete(handle);
				this.#discard(stage);
				if (!committing) finish();
			},
		});
		this.#unused.set(handle, stage);
		return handle;
	}
	async run(
		request: TurnRequest,
		run: (stage: Stage) => Promise<TurnResult>,
	): Promise<TurnResult> {
		const handle = request.approvalOrigin;
		const stage = handle && this.#unused.get(handle);
		const key = request.agent?.session ?? request.channel;
		if (
			!stage ||
			!handle ||
			request.client ||
			isTodoChannel(key) ||
			isTaskHelperChannel(key)
		)
			throw new InvalidOperation();
		this.#unused.delete(handle);
		stage.key = key;
		this.#pending.add(stage);
		try {
			const result = await run(stage);
			if (result.ok && !stage.abort.signal.aborted) stage.ready = true;
			return result;
		} finally {
			stage.detach?.();
			if (!stage.ready) this.#discard(stage);
		}
	}
	has(key: ChannelKey) {
		return [...this.#pending].some(
			(stage) =>
				stage.key === key && [...stage.calls].some((call) => !retired(call)),
		);
	}
	forget(key?: ChannelKey) {
		for (const stage of this.#pending)
			if (key === undefined || stage.key === key) this.#discard(stage);
	}
	#discard(stage: Stage) {
		if (this.#pending.delete(stage)) stage.discard();
	}
}

type CheckAuto = (
	source: RegisteredSource,
	call: ManagedCall,
) => Promise<Pick<ManagedAccess, "current"> | undefined>;

export class Stage {
	readonly #checkAuto: CheckAuto;
	readonly abort = new AbortController();
	readonly calls = new Set<Captured>();
	readonly published: ManagedRef[] = [];
	#transferring = false;
	ready = false;
	key?: ChannelKey;
	detach?: () => void;
	readonly #source: RegisteredSource;
	readonly #occasion?: ManagedOccasion;
	readonly #turnId: string;
	readonly #proof: string;
	constructor(
		source: RegisteredSource,
		checkAuto: CheckAuto,
		turnId: string,
		proof: string,
		occasion?: ManagedOccasion,
	) {
		if (occasion !== undefined) {
			this.#occasion = structuredClone(occasion);
			if (!validOccasion(this.#occasion)) throw new InvalidOperation();
		}
		if (!turnId.trim() || !proof.trim()) throw new InvalidOperation();
		this.#source = source;
		this.#checkAuto = checkAuto;
		this.#turnId = turnId;
		this.#proof = proof;
	}
	/** After COMMIT, take each prompt before calling the presenter. A
	 * reentrant discard owns only the remaining prompts, not the shared
	 * grace signal of a prompt already delivered to the runtime. */
	take(captured: Captured) {
		this.#transferring = true;
		return this.calls.delete(captured);
	}
	discard() {
		if (!this.#transferring) this.abort.abort();
		for (const { hold, grace } of this.calls) {
			hold.stop();
			closeGrace(grace);
		}
		this.calls.clear();
	}
	bind(request: TurnRequest, cs: ChannelSession, slot: PromptSlot) {
		const port = cs.managed;
		if (!port || port.find || !this.key) throw new InvalidOperation();
		const { context } = port;
		const source = this.#source;
		const { channel, agent, origin, provenance, selection, speaker } = request;
		const conversation =
			cs.conversation.visibility === "private"
				? {
						visibility: "private" as const,
						principalId: cs.conversation.principalId,
					}
				: { visibility: "shared" as const };
		const base = structuredClone({
			channel,
			session: this.key,
			speaker,
			selection,
			conversation,
			kind: conversationKind(request),
			turnId: this.#turnId,
			proof: this.#proof,
			...(this.#occasion ? { occasion: this.#occasion } : {}),
			...(agent ? { agent } : {}),
			...(origin ? { origin } : {}),
			...(provenance ? { provenance } : {}),
			...(request.helperHandoff && { helperHandoff: true as const }),
		});
		const original = port.installations.original;
		const end = original.begin(source.tools);
		this.detach = () => {
			end();
			port.find = undefined;
		};
		port.find = (tool): ExactSource | undefined => {
			if (!source.tools.includes(tool)) return;
			const occurrence = crypto.randomUUID();
			const registration = source.registration(tool);
			const heldAt = Date.now();
			let initial: ManagedBinding | undefined;
			const callOf = (input: ManagedCall["input"]): ManagedCall =>
				structuredClone({ ...base, tool, input, occurrence });
			return {
				tool,
				context,
				registration: registration?.path ?? "",
				holdRules: registration?.rules,
				session: () => cs.session,
				original,
				available: async (input) =>
					(await port.installations.reservations?.permits(tool, input)) ===
					true,
				auto: async (input) => {
					if (
						!initial?.policy?.trim() ||
						!initial.generation?.trim() ||
						!initial.requesterPrincipalId?.trim() ||
						initial.requesterPrincipalId !== base.speaker.principalId ||
						this.abort.signal.aborted
					)
						return;
					const auth = await this.#checkAuto(source, callOf(input));
					return auth && (() => !this.abort.signal.aborted && auth.current());
				},
				resolve: (input) => {
					if (
						!registration ||
						!cs.tools.includes(tool) ||
						!activeSelection(cs.session, cs.tools) ||
						!port.installations.path(cs.session, tool, registration)
					)
						return;
					const proof = source.resolve(callOf(input));
					if (!proof) return;
					initial ??= structuredClone(proof);
					return { ...proof, selection: base.selection.id };
				},
				// A staged handle is not a grant. Only the committed queue can bind an executor.
				admits: () => false,
				observe: () => {},
				capture: async (hold, _, evidence) => {
					if (!initial || this.abort.signal.aborted)
						throw new InvalidOperation();
					const call = callOf(evidence.input);
					const handoff = request.interactive && source.grace;
					const expiry = Math.min(hold.expiresAt, heldAt + CONFIRMATION_TTL_MS);
					const { supersede } = evidence.policy;
					const reservations = port.installations.reservations;
					if (!reservations) throw new InvalidOperation();
					const reservation = await reservations.stage(
						call,
						evidence.policy,
						expiry,
						this.abort.signal,
					);
					let grace: ManagedGrace | undefined;
					try {
						grace = handoff
							? await slot.waitForApproval(async () => {
									if (
										!(await reservations.access(
											tool,
											call.input,
											reservation?.id,
										)) ||
										Date.now() >= expiry
									)
										throw new InvalidOperation();
									const signals = [
										this.abort.signal,
										AbortSignal.timeout(Math.max(0, expiry - Date.now())),
									];
									if (supersede) signals.push(supersede);
									const signal = AbortSignal.any(signals);
									signal.throwIfAborted();
									return handoff(
										structuredClone(call),
										signal,
										structuredClone({
											title: messages().confirmTitle(slot.asker),
											heldAt,
											expiresAt: expiry,
											...managedPresentation(call, cs, evidence.policy),
										}),
									);
								})
							: undefined;
						if (
							this.abort.signal.aborted ||
							!activeSelection(cs.session, cs.tools) ||
							Math.min(expiry, grace?.expiresAt ?? Infinity) <= Date.now() ||
							grace?.withdraw?.aborted ||
							evidence.policy.supersede?.aborted
						)
							throw new InvalidOperation();
						const binding = checkedBinding(
							managedSource,
							captureBinding(
								source,
								call,
								initial,
								cs,
								evidence,
								heldAt,
								expiry,
								grace,
								request.timeLimitMs,
							),
						);
						if (grace) reservation?.watch(grace);
						this.calls.add({
							binding,
							hold,
							grace,
							policy: evidence.policy,
							reservation,
						});
						slot.refuse(evidence.call.id, grace ? "pending" : "held");
					} catch (error) {
						closeGrace(grace);
						reservation?.release();
						throw error;
					}
				},
			};
		};
	}
}
