import type { TurnResult } from "../domain/conversation.ts";
import { AgentError } from "../domain/errors.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import type {
	TaskReservation,
	TaskTurnGuard,
} from "../domain/task-turn-guard.ts";
import type { TaskTurnLease } from "../plugin-api/task-conversation.ts";

const refused = () => new AgentError("Task conversation unavailable.");
const stopped = (): TurnResult => ({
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
	readonly #cancelled = stopped();
	#phase: "pending" | "running" | "stopped" | "returned" = "pending";
	#signal?: () => boolean;

	constructor(
		readonly binding: Binding,
		readonly id: string,
		private readonly reservation?: TaskReservation,
	) {}

	async publish(
		start: () => Promise<TaskTurnLease>,
		check: (version: number) => void,
	) {
		if (this.#phase === "stopped") return;
		if (!this.reservation) return start();
		try {
			return await this.reservation.publish((version) => {
				check(version);
				if (this.#phase === "stopped") throw this.#cancelled;
			});
		} catch (error) {
			if (error !== this.#cancelled) throw error;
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
			this.#phase = "running";
			this.#signal = signal;
			// Do not return this promise to the transaction. Only the synchronous invocation
			// is ordered with revocation, not the model, its tools or the reply transaction.
			result = run(version).finally(() => {
				this.#signal = undefined;
				if (this.#phase === "running") this.#phase = "returned";
			});
			void result.catch(() => {});
			return true;
		};
		try {
			if (this.reservation) {
				if (!lease || !(await this.reservation.decide(lease, start)))
					throw refused();
			} else start();
		} catch (error) {
			// An uncertain transaction result is not permission to retry or release the
			// channel while an already invoked runtime still owns it.
			await result?.catch(() => {});
			throw error;
		}
		const answer = await result;
		return this.#phase === "stopped" || !answer ? this.#cancelled : answer;
	}

	stop(check: () => void) {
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
		return this.reservation
			? this.reservation.decide(undefined, effect)
			: effect();
	}

	close() {
		this.#phase = "returned";
		this.#signal = undefined;
	}
}

export class TaskInvocations {
	readonly #active = new Map<ChannelKey, Invocation>();

	async during(
		binding: Binding,
		requestId: string | undefined,
		run: (turn: Invocation) => Promise<TurnResult>,
	) {
		const { channel, guard, principal, taskId, conversationId } = binding;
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
		const reservation = await guard?.reserve(
			principal,
			taskId,
			conversationId,
			id,
		);
		const turn = new Invocation(binding, id, reservation);
		this.#active.set(channel, turn);
		try {
			return await run(turn);
		} finally {
			turn.close();
			this.#active.delete(channel);
		}
	}

	capture(
		{ channel, principal, taskId, guard }: Binding,
		target?: string | null,
	) {
		const live = this.#active.get(channel);
		if (
			!live ||
			live.binding.principal !== principal ||
			live.binding.taskId !== taskId ||
			live.binding.guard?.ledger !== guard?.ledger
		)
			return;
		if (target === undefined || (guard && target === live.id)) return live;
		return;
	}
}

export { stopped as cancelledTurn };
