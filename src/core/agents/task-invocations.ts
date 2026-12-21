import type { QueuePort } from "../contract/channels.ts";
import type { TurnResult } from "../domain/conversation.ts";
import { AgentError } from "../domain/errors.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import { taskChannel } from "../domain/task-channel.ts";
import {
	customPublication,
	isLedgerLease,
	type TaskAdmission,
	type TaskReservation,
	type TaskTurnGuard,
	taskTurnGuard,
} from "../domain/task-turn-guard.ts";
import type { ManagedOrigin } from "../plugin-api/managed-approvals.ts";
import type {
	OpenTaskConversation,
	TaskConversation,
	TaskTurnLease,
} from "../plugin-api/task-conversation.ts";

const refused = () => new AgentError("Task conversation unavailable.");
export const cancelledTurn = (): TurnResult => ({
	ok: false,
	stopped: true,
	error: new AgentError("Task turn stopped."),
});

interface Binding {
	channel: ChannelKey;
	principal: string;
	taskId: string;
	conversationId: string;
	guard?: TaskTurnGuard;
}

/** The queue owns this object until settlement. A handler can retain a reference to the
 * original invocation, never a mutable pointer to the channel's next occupant. */
class Invocation {
	readonly helpers = new AbortController();
	readonly claim?: Promise<TaskReservation>;
	readonly requireUnclosed?: true;
	readonly decision?: TaskAdmission["decision"];
	origin?: ManagedOrigin;
	#reservation?: TaskReservation;
	prepared = false;
	#phase: "pending" | "running" | "stopped" | "returned" = "pending";
	#signal?: () => boolean;

	constructor(
		readonly binding: Binding,
		readonly id: string,
		prior?: Promise<TaskReservation>,
		admission?: TaskAdmission,
	) {
		this.requireUnclosed = admission?.requireUnclosed;
		this.decision = admission?.decision;
		const { guard, principal, taskId, conversationId } = binding;
		if (!guard) return;
		const reserve = () =>
			guard.reserve(principal, taskId, conversationId, id, admission);
		this.claim = prior ? prior.then(reserve, reserve) : reserve();
	}

	get draft() {
		return this.#reservation?.draft;
	}

	withinMain<T>(run: () => Promise<T>) {
		return this.#reservation?.withinMain?.(run) ?? run();
	}

	get cancelled() {
		return this.#phase === "stopped" || this.decision?.signal.aborted === true;
	}

	async reserve() {
		this.#reservation = await this.claim;
		return this.#reservation;
	}

	async pending() {
		return !this.cancelled && this.#reservation?.pending();
	}

	async publish(
		start: () => Promise<TaskTurnLease>,
		check: (version: number) => void,
	) {
		if (this.#phase === "stopped") return;
		if (!this.#reservation) {
			const handle = await customPublication(start);
			if (isLedgerLease(handle)) throw refused();
			return handle;
		}
		const withdrawn = new AgentError("Task turn cancelled before publication.");
		try {
			return await this.#reservation.publish((version) => {
				check(version);
				if (this.#phase === "stopped") throw withdrawn;
			});
		} catch (error) {
			if (error !== withdrawn) throw error;
			return;
		}
	}

	async dispatch(
		lease: TaskTurnLease | undefined,
		turnId: string,
		run: (version?: number, committed?: Promise<void>) => Promise<TurnResult>,
		signal: () => boolean,
		speakerId?: string,
	) {
		let result: Promise<TurnResult> | undefined;
		let admission: PromiseWithResolvers<void> | undefined;
		const start = (
			version?: number,
			staged = false,
			origin?: ManagedOrigin,
		) => {
			this.origin = origin;
			if (this.#phase === "stopped") return true;
			if (this.#phase !== "pending") return false;
			// Do not return this promise to the transaction. Only the synchronous invocation
			// is ordered with revocation, not the model, its tools or the reply transaction.
			const gate =
				staged || this.decision ? Promise.withResolvers<void>() : undefined;
			// A decision callback is not a model driver. Never even call it until
			// the actual transaction (including an existing campaign) has committed.
			const running =
				this.decision && gate
					? gate.promise.then(() =>
							this.cancelled ? cancelledTurn() : run(version),
						)
					: run(version, gate?.promise);
			admission = gate;
			this.#phase = "running";
			this.#signal = signal;
			result = running.finally(() => {
				this.#signal = undefined;
				if (this.#phase === "running") this.#phase = "returned";
			});
			void result.catch(() => {});
			return true;
		};
		try {
			if (this.#reservation) {
				if (
					(!lease && !this.decision) ||
					!(await this.#reservation.decide(lease, start, undefined, {
						turnId,
						speakerId,
						cancelled: () => this.cancelled,
						signal: this.helpers.signal,
					}))
				)
					throw refused();
				admission?.resolve();
			} else start();
		} catch (error) {
			// An uncertain transaction result is not permission to retry or release the
			// channel while an already invoked runtime still owns it.
			admission?.reject(error);
			await result?.catch(() => {});
			this.close();
			throw error;
		}
		const answer = await result;
		if (this.cancelled) return cancelledTurn();
		if (!answer) throw refused();
		return answer;
	}

	async stop(check: () => void, stopper?: TaskTurnGuard) {
		if (this.#phase === "returned" || this.#phase === "stopped") return false;
		if (this.claim && !this.#reservation) await this.reserve();
		const effect = () => {
			check();
			if (this.#phase === "pending") {
				this.#phase = "stopped";
				return true;
			}
			if (
				this.#phase !== "running" ||
				this.helpers.signal.aborted ||
				!this.#signal?.()
			)
				return false;
			this.#phase = "stopped";
			this.helpers.abort();
			return true;
		};
		return this.#reservation
			? this.#reservation.decide(undefined, effect, stopper)
			: effect();
	}

	close() {
		this.#phase = "returned";
		this.#signal = undefined;
	}
}

export class TaskInvocations {
	readonly #active = new Map<ChannelKey, Map<string, Invocation>>();

	/** Register before the first asynchronous preparation step. Only the original view
	 * can pass the same invocation to the queue; no authorization crosses the Web seam. */
	readonly submit: NonNullable<OpenTaskConversation["withSubmission"]> = async (
		speaker,
		manager,
		request,
		submit,
	) => {
		const {
			taskId,
			conversationId,
			requestId,
			version,
			resume,
			requireUnclosed,
			checkSession,
			recheck,
			veto,
		} = request;
		const guard = taskTurnGuard(manager);
		if (
			!guard ||
			speaker.tier !== "owner" ||
			!Number.isSafeInteger(version) ||
			version < 1
		)
			throw refused();
		const binding = {
			channel: taskChannel(conversationId),
			principal: speaker.principalId,
			taskId,
			conversationId,
			guard,
		};
		return this.#during(
			binding,
			requestId,
			async (turn) => {
				const reserved = await turn.reserve();
				if (!reserved) throw refused();
				turn.prepared = true;
				return submit(reserved.version);
			},
			{ version, resume, requireUnclosed, checkSession, recheck, veto },
		);
	};

	async enqueue(
		queue: QueuePort,
		binding: Binding,
		requestId: string | undefined,
		run: (turn: Invocation) => Promise<TurnResult>,
	) {
		const enqueue = (turn: Invocation) =>
			queue.run(binding.channel, () => turn.withinMain(() => run(turn)));
		const admitted = requestId ? this.capture(binding, requestId) : undefined;
		if (admitted?.prepared && binding.guard === admitted.binding.guard) {
			admitted.prepared = false;
			return enqueue(admitted);
		}
		return this.#during(binding, requestId, async (turn) => {
			if (turn.claim) await turn.reserve();
			return enqueue(turn);
		});
	}

	/** No speech or new task lease. Bind Stop to this exact invocation before
	 * awaiting reservation, even if a prior submission holds the admission lane. */
	async decision(
		queue: QueuePort,
		binding: Binding,
		id: string,
		admission: TaskAdmission,
		conversation: TaskConversation,
		run: () => Promise<void>,
	) {
		const signal = admission.decision?.signal;
		if (!binding.guard || !signal || !conversation.stopRequest) throw refused();
		if (signal.aborted) return;
		await this.#during(
			binding,
			id,
			async (turn) => {
				let stopping: Promise<boolean> | undefined;
				const stop = () => {
					stopping = conversation
						.stopRequest?.(
							id,
							() => this.capture(binding, id) !== turn || !signal.aborted,
						)
						?.catch(() => false);
				};
				signal.addEventListener("abort", stop, { once: true });
				try {
					if (signal.aborted) stop();
					if (!(await turn.reserve()) || turn.cancelled) return;
					await queue.run(binding.channel, () =>
						turn.withinMain(async () => {
							if (turn.cancelled) return;
							await turn.dispatch(
								undefined,
								id,
								async () => {
									await run();
									return { ok: true, text: "" };
								},
								() => signal.aborted,
							);
						}),
					);
				} finally {
					signal.removeEventListener("abort", stop);
					await stopping;
				}
			},
			admission,
		);
	}

	async #during<T>(
		binding: Binding,
		requestId: string | undefined,
		run: (turn: Invocation) => Promise<T>,
		admission?: TaskAdmission,
	) {
		const { channel, guard } = binding;
		if (
			requestId !== undefined &&
			(!guard ||
				typeof requestId !== "string" ||
				!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
					requestId,
				))
		)
			throw refused();
		const id = requestId ?? crypto.randomUUID();
		const turns = this.#active.get(channel) ?? new Map<string, Invocation>();
		if (turns.has(id)) throw refused();
		// Serialize only admission, never one model turn behind the next reservation.
		const prior = Array.from(turns.values()).at(-1)?.claim;
		const turn = new Invocation(binding, id, prior, admission);
		turns.set(id, turn);
		this.#active.set(channel, turns);
		try {
			return await run(turn);
		} finally {
			turn.close();
			turns.delete(id);
			if (!turns.size) this.#active.delete(channel);
			// No publication attempt: a cancelled turn or rejected history commit.
			turn.origin?.discard();
		}
	}

	capture(
		{ channel, principal, taskId, guard }: Binding,
		target?: string | null,
	) {
		const turns = this.#active.get(channel);
		if (!turns || target === null || (target !== undefined && !guard)) return;
		const live =
			target === undefined
				? [...turns.values()].find((turn) => !turn.decision)
				: turns.get(target);
		if (
			!live ||
			live.binding.principal !== principal ||
			live.binding.taskId !== taskId ||
			live.binding.guard?.ledger !== guard?.ledger
		)
			return;
		return live;
	}
}
