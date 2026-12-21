import type { Logger } from "pi-roundtable";
import type { ClientFrame } from "../api-types.ts";
import type { AppSocket } from "./sockets.ts";

// A room grant can outlive the subscribe that asked for it.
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
	readonly #connection: AppSocket;
	readonly #room: string;
	readonly #logger: Logger;
	readonly #waiting: (() => void)[] = [];
	readonly #host: (() => void | Promise<void>)[] = [];
	#refresh?: { target: RoomDelivery };
	#running = false;
	#closed = false;

	constructor(connection: AppSocket, room: string, logger: Logger) {
		this.#connection = connection;
		this.#room = room;
		this.#logger = logger;
	}

	/** A replacement keeps both queues and retires the older release callback. */
	hold() {
		const request = { target: this };
		this.#refresh = request;
		return (allowed: boolean) => {
			const current = request.target;
			if (current.#refresh === request) current.#release(allowed);
		};
	}

	#release(allowed: boolean): void {
		if (!allowed) {
			this.cancel();
			return;
		}
		this.#refresh = undefined;
		while (!this.#refresh && this.#waiting.length && this.#ready()) {
			try {
				this.#waiting.shift()?.();
			} catch (error) {
				this.#failed(error);
			}
		}
		void this.#drain();
	}

	/** A leave request retires even a running render. If the gate refuses
	 * the leave, only the pending check still belongs to the reader. */
	fence(): RoomDelivery {
		const next = new RoomDelivery(this.#connection, this.#room, this.#logger);
		if (this.#refresh) {
			this.#refresh.target = next;
			next.#refresh = this.#refresh;
		}
		this.cancel();
		return next;
	}

	/** Reconcile shared roles at publication (even behind a stalled check)
	 * and again before taking work off either queue. A mismatch installs a
	 * hold synchronously, before the ordinary audience check could drop it. */
	#ready(onChange?: "defer"): boolean {
		if (!this.#closed) this.#connection.roomReader?.recheck(onChange);
		return !this.#closed && !this.#refresh;
	}

	/** Ordinary broadcasts such as desk prompts need no host render. A card
	 * already rendered may also encounter a new hold at the point of send. */
	whenReady(send: () => void, onChange?: "defer"): void {
		if (this.#ready(onChange)) send();
		else if (!this.#closed) this.#waiting.push(send);
	}

	enqueue(step: () => void | Promise<void>): void {
		if (this.#closed) return;
		this.#host.push(step);
		if (this.#ready()) void this.#drain();
	}

	/** A render whose viewer changed still owns the front of the queue. */
	retry(step: () => Promise<void>): void {
		if (this.#closed) return;
		this.#host.unshift(step);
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
			while (!this.#refresh && this.#host.length && this.#ready()) {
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
		delivery = new RoomDelivery(connection, room, logger);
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
		connection.roomReader?.close();
		admissions.get(connection)?.clear();
		joining.get(connection)?.clear();
		for (const delivery of rooms?.values() ?? []) delivery.cancel();
		subscriptions.delete(connection);
	}
}

export function leaveRoom(connection: AppSocket, room: string): void {
	connection.subscriptions.delete(room);
	dropRoom(connection, room);
	if (connection.focus === room) connection.focus = undefined;
}

interface PendingMembership {
	subscribe?: symbol;
	unsubscribe?: symbol;
}

const admissions = new WeakMap<AppSocket, Map<string, PendingMembership>>();

/** A leave stops room traffic at intake. Only an admitted frame may change
 * membership; the socket still follows the room if the gate refuses the leave. */
export function followsRoom(connection: AppSocket, room: string): boolean {
	return (
		!connection.relinked &&
		connection.subscriptions.has(room) &&
		!admissions.get(connection)?.get(room)?.unsubscribe
	);
}

/** Socket messages start in wire order, but their login and gate checks can
 * finish in either order. A join must remember an earlier unfinished leave,
 * and a leave must not cancel the next join while it is still checking in. */
export function captureMembership(connection: AppSocket, frame: ClientFrame) {
	if (frame.type !== "subscribe" && frame.type !== "unsubscribe") return;
	const { type, room } = frame;
	const rooms =
		admissions.get(connection) ?? new Map<string, PendingMembership>();
	admissions.set(connection, rooms);
	const pending: PendingMembership = rooms.get(room) ?? {};
	rooms.set(room, pending);
	const ticket = Symbol();
	pending[type] = ticket;
	if (type === "unsubscribe") {
		delete pending.subscribe;
		joining.get(connection)?.delete(room);
		const active = subscriptions.get(connection);
		const delivery = active?.get(room);
		if (active && delivery) active.set(room, delivery.fence());
	}
	return (admitted: boolean) => {
		if (rooms.get(room) !== pending || pending[type] !== ticket) return false;
		delete pending[type];
		if (admitted && type === "subscribe" && pending.unsubscribe) {
			// The new join crossed the old leave. Retire the old subscription
			// before asking for a new grant and replaying open prompts.
			delete pending.unsubscribe;
			leaveRoom(connection, room);
		}
		if (!pending.subscribe && !pending.unsubscribe) rooms.delete(room);
		return true;
	};
}
