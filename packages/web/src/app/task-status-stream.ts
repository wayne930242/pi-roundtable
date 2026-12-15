import type { TaskLedger } from "pi-roundtable";
import { APP_CLOSE_EXPIRED } from "../api-types.ts";
import type { Answerer } from "./desk.ts";
import type { SocketRouteOptions } from "./socket-options.ts";
import type { AppSocket } from "./sockets.ts";

interface Watch {
	ready: Promise<void>;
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

	/** The page fetches on ready and when its gate opens. Neither may outrun registration. */
	async sync(): Promise<void> {
		const { tier, gated, principal, speakerId } = this.connection;
		if (this.#closed || this.#expired()) return;
		if (tier !== "owner" || gated) {
			this.#release();
			return;
		}
		if (!this.#watch) {
			const book = this.ledger.forOwner({
				id: speakerId,
				name: principal.name,
				principalId: principal.id,
				tier,
			});
			const watch: Watch = {
				ready: book
					.onStatusChange(() => {
						this.#notify(watch).catch((error: unknown) =>
							this.options.logger.warn(
								{ err: error },
								"task status was not sent",
							),
						);
					})
					.then((off) => {
						if (this.#watch === watch) watch.off = off;
						else off();
					}),
			};
			this.#watch = watch;
		}
		const watch = this.#watch;
		try {
			await watch.ready;
		} catch (error) {
			if (this.#watch !== watch) return;
			this.#release();
			throw error;
		}
	}

	async #notify(watch: Watch) {
		const { connection } = this;
		if (this.#watch !== watch || !connection.started || this.#expired()) return;
		const who = await this.recheck();
		if (
			this.#watch !== watch ||
			this.#expired() ||
			who?.tier !== "owner" ||
			connection.tier !== "owner" ||
			connection.gated
		)
			return;
		this.options.sockets.deliver(
			{ type: "task_status_changed" },
			{ connection, audience: { principal: who.principalId } },
		);
	}

	#expired(): boolean {
		const { expiresAt } = this.connection;
		if (!expiresAt || expiresAt.getTime() > (this.options.now ?? Date.now)())
			return false;
		this.stop();
		this.connection.socket?.close(APP_CLOSE_EXPIRED, "expired");
		return true;
	}

	#release(): void {
		const watch = this.#watch;
		this.#watch = undefined;
		watch?.off?.();
	}

	stop(): void {
		this.#closed = true;
		this.#release();
	}
}
