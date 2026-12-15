import type { QueuePort } from "../contract/channels.ts";
import type { TurnResult } from "../domain/conversation.ts";
import { AgentError } from "../domain/errors.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import type {
	TaskReservation,
	TaskTurnGuard,
} from "../domain/task-turn-guard.ts";
import type { TaskTurnLease } from "../plugin-api/task-conversation.ts";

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
	#claim?: Promise<TaskReservation>;
	#reservation?: TaskReservation;
	#phase: "pending" | "running" | "stopped" | "returned" = "pending";
	#signal?: () => boolean;

	constructor(
		readonly binding: Binding,
		readonly id: string,
	) {}

	get cancelled() {
		return this.#phase === "stopped";
	}

	/** Normally reserve on dequeue. A Stop for an explicitly queued submission can get
	 * here first: spend the same id once before acknowledging it, even on that path. */
	async reserve() {
		const { guard, principal, taskId, conversationId } = this.binding;
		if (!guard) return;
		this.#claim ??= guard.reserve(principal, taskId, conversationId, this.id);
		this.#reservation = await this.#claim;
	}

	async publish(
		start: () => Promise<TaskTurnLease>,
		check: (version: number) => void,
	) {
		if (this.#phase === "stopped") return;
		if (!this.#reservation) return start();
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
		run: (version?: number) => Promise<TurnResult>,
		signal: () => boolean,
	) {
		let result: Promise<TurnResult> | undefined;
		const start = (version?: number) => {
			if (this.#phase === "stopped") return true;
			if (this.#phase !== "pending") return false;
			// Do not return this promise to the transaction. Only the synchronous invocation
			// is ordered with revocation, not the model, its tools or the reply transaction.
			const running = run(version);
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
				if (!lease || !(await this.#reservation.decide(lease, start)))
					throw refused();
			} else start();
		} catch (error) {
			// An uncertain transaction result is not permission to retry or release the
			// channel while an already invoked runtime still owns it.
			await result?.catch(() => {});
			this.close();
			throw error;
		}
		const answer = await result;
		if (this.cancelled) return cancelledTurn();
		if (!answer) throw refused();
		return answer;
	}

	async stop(check: () => void) {
		if (this.#phase === "returned" || this.cancelled) return false;
		if (this.binding.guard && !this.#reservation) await this.reserve();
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
			? this.#reservation.decide(undefined, effect)
			: effect();
	}

	close() {
		this.#phase = "returned";
		this.#signal = undefined;
	}
}

export class TaskInvocations {
	readonly #active = new Map<ChannelKey, Map<string, Invocation>>();

	async enqueue(
		queue: QueuePort,
		binding: Binding,
		requestId: string | undefined,
		run: (turn: Invocation) => Promise<TurnResult>,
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
		const turn = new Invocation(binding, id);
		turns.set(id, turn);
		this.#active.set(channel, turns);
		try {
			return await queue.run(channel, () => run(turn));
		} finally {
			turn.close();
			turns.delete(id);
			if (!turns.size) this.#active.delete(channel);
		}
	}

	capture(
		{ channel, principal, taskId, guard }: Binding,
		target?: string | null,
	) {
		const turns = this.#active.get(channel);
		if (!turns || target === null || (target !== undefined && !guard)) return;
		const live =
			target === undefined ? turns.values().next().value : turns.get(target);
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
