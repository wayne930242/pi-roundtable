import type { Logger } from "pi-roundtable";
import type { AppSocket } from "./sockets.ts";

// A pending subscribe can outlive an unsubscribe, even before the socket has
// any membership to remove. A later attempt on the same socket is distinct.
const joining = new WeakMap<AppSocket, Map<string, symbol>>();

export function beginRoomJoin(connection: AppSocket, room: string) {
	const rooms = joining.get(connection) ?? new Map<string, symbol>();
	joining.set(connection, rooms);
	const attempt = Symbol();
	rooms.set(room, attempt);
	return () => rooms.get(room) === attempt && rooms.delete(room);
}

/** One subscription, not one principal. No grant lives here: each send still
 * checks the socket and its current room audience without yielding. */
class RoomDelivery {
	readonly #room: string;
	readonly #logger: Logger;
	readonly #waiting: (() => void)[] = [];
	readonly #host: (() => void | Promise<void>)[] = [];
	#refresh?: symbol;
	#running = false;
	#closed = false;

	constructor(room: string, logger: Logger) {
		this.#room = room;
		this.#logger = logger;
	}

	/** A replacement keeps both queues and retires the older release callback. */
	hold() {
		const request = Symbol();
		this.#refresh = request;
		return (allowed: boolean) => {
			if (this.#refresh !== request) return;
			this.#refresh = undefined;
			if (!allowed) return this.cancel();
			while (!this.#refresh && this.#waiting.length) {
				try {
					this.#waiting.shift()?.();
				} catch (error) {
					this.#failed(error);
				}
			}
			void this.#drain();
		};
	}

	/** Ordinary broadcasts such as desk prompts need no host render. A card
	 * already rendered may also encounter a new hold at the point of send. */
	whenReady(send: () => void): void {
		if (this.#closed) return;
		if (this.#refresh) this.#waiting.push(send);
		else send();
	}

	enqueue(step: () => void | Promise<void>): void {
		if (this.#closed) return;
		this.#host.push(step);
		void this.#drain();
	}

	/** At most one render is in flight. Waiting frames are plain jobs, not a
	 * chain of promises retained by a stalled lookup or button renderer. */
	async #drain(): Promise<void> {
		if (this.#running || this.#refresh || !this.#host.length) return;
		this.#running = true;
		try {
			// Finish enqueuing the publication on every socket before the first
			// renderer can call back into the host and publish another change.
			await Promise.resolve();
			while (!this.#refresh && this.#host.length) {
				try {
					const work = this.#host.shift()?.();
					if (work) await work;
				} catch (error) {
					this.#failed(error);
				}
			}
		} finally {
			this.#running = false;
		}
	}

	#failed(error: unknown): void {
		this.#logger.warn(
			{ room: this.#room, err: error },
			"a room frame was not delivered",
		);
	}

	cancel(): void {
		this.#closed = true;
		this.#refresh = undefined;
		this.#waiting.length = 0;
		this.#host.length = 0;
	}
}

const subscriptions = new WeakMap<AppSocket, Map<string, RoomDelivery>>();

export function roomDelivery(
	connection: AppSocket,
	room: string,
	logger: Logger,
) {
	const rooms =
		subscriptions.get(connection) ?? new Map<string, RoomDelivery>();
	subscriptions.set(connection, rooms);
	let delivery = rooms.get(room);
	if (!delivery) {
		delivery = new RoomDelivery(room, logger);
		rooms.set(room, delivery);
	}
	return delivery;
}

export function dropRoom(connection: AppSocket, room?: string): void {
	const rooms = subscriptions.get(connection);
	if (room !== undefined) {
		joining.get(connection)?.delete(room);
		rooms?.get(room)?.cancel();
		rooms?.delete(room);
	} else {
		joining.get(connection)?.clear();
		for (const delivery of rooms?.values() ?? []) delivery.cancel();
		subscriptions.delete(connection);
	}
}
