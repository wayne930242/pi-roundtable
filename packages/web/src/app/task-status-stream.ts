import { type TaskLedger, TaskLedgerError } from "pi-roundtable";
import { APP_CLOSE_EXPIRED, APP_CLOSE_FORBIDDEN } from "../api-types.ts";
import type { Answerer } from "./desk.ts";
import type { SocketRouteOptions } from "./socket-options.ts";
import type { AppSocket } from "./sockets.ts";

interface Watch extends PromiseWithResolvers<void> {
	off?: () => void;
}

/** One listener per eligible socket. Its identity also fences off late callbacks from an old grant. */
export class TaskStatusStream {
	#watch: Watch | undefined;
	#closed = false;

	constructor(
		private readonly connection: AppSocket,
		private readonly ledger: TaskLedger,
		private readonly options: Pick<
			SocketRouteOptions,
			"sockets" | "logger" | "now"
		>,
		private readonly recheck: () => Promise<Answerer | undefined>,
	) {}

	/** A waiter wakes on registration, replacement or close. Check again immediately before sending. */
	get pending(): Promise<void> | undefined {
		return this.#watch?.off ? undefined : this.#watch?.promise;
	}

	/** Also enforce the credential deadline if the expiry timer has not run yet. */
	stopped(): boolean {
		if (this.#closed) return true;
		const { expiresAt } = this.connection;
		if (!expiresAt || expiresAt.getTime() > (this.options.now ?? Date.now)())
			return false;
		this.stop();
		this.connection.socket?.close(APP_CLOSE_EXPIRED, "expired");
		return true;
	}

	sync(): void {
		if (this.stopped()) return;
		if (this.connection.tier !== "owner" || this.connection.gated) {
			this.#release();
			return;
		}
		if (this.#watch) return;
		const watch = Promise.withResolvers<void>();
		this.#watch = watch;
		this.#subscribe(watch).catch((error: unknown) => {
			if (this.#watch !== watch) return;
			// Every waiter must stop. Only a real denial should tell the page not to reconnect.
			this.stop();
			if (error instanceof TaskLedgerError && error.code === "denied") {
				this.connection.socket?.close(APP_CLOSE_FORBIDDEN, "forbidden");
				return;
			}
			this.options.logger.warn(
				{ err: error },
				"task status registration failed",
			);
			this.connection.socket?.close(1011, "task status unavailable");
		});
	}

	async #subscribe(watch: Watch) {
		const { principal, speakerId, tier } = this.connection;
		const book = this.ledger.forOwner({
			id: speakerId,
			name: principal.name,
			principalId: principal.id,
			tier,
		});
		const off = await book.onStatusChange(() => {
			this.#notify(watch).catch((error: unknown) =>
				this.options.logger.warn({ err: error }, "task status was not sent"),
			);
		});
		if (this.#watch !== watch) return off();
		watch.off = off;
		watch.resolve();
	}

	async #notify(watch: Watch) {
		const { connection } = this;
		if (this.#watch !== watch || !connection.started || this.stopped()) return;
		const who = await this.recheck();
		if (
			this.#watch !== watch ||
			this.stopped() ||
			who?.tier !== "owner" ||
			connection.tier !== "owner" ||
			connection.gated
		)
			return;
		connection.approvals?.refresh();
		this.options.sockets.deliver(
			{ type: "task_status_changed" },
			{ connection, audience: { principal: who.principalId } },
		);
	}

	#release(): void {
		const watch = this.#watch;
		this.#watch = undefined;
		watch?.resolve();
		watch?.off?.();
	}

	stop(): void {
		this.#closed = true;
		this.#release();
	}
}
