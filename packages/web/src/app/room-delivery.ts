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

interface Refresh {
	complete(allowed: boolean): void;
	waiting: ((allowed: boolean) => void)[];
}

/** Only an existing subscription can wait for a replacement grant. A second
 * invalidation takes over its queue; the older lookup can no longer release it. */
const pending = new WeakMap<AppSocket, Map<string, Refresh>>();

export function holdRoom(connection: AppSocket, room: string) {
	const rooms = pending.get(connection) ?? new Map<string, Refresh>();
	pending.set(connection, rooms);
	const waiting = rooms.get(room)?.waiting ?? [];
	const refresh: Refresh = {
		waiting,
		complete(allowed) {
			if (rooms.get(room) !== refresh) return;
			rooms.delete(room);
			for (const resume of waiting.splice(0)) resume(allowed);
		},
	};
	rooms.set(room, refresh);
	return refresh.complete;
}

export function dropRoom(connection: AppSocket, room?: string): void {
	if (room !== undefined) joining.get(connection)?.delete(room);
	else joining.get(connection)?.clear();
	const rooms = pending.get(connection);
	if (!rooms) return;
	if (room !== undefined) rooms.get(room)?.complete(false);
	else for (const refresh of rooms.values()) refresh.complete(false);
}

/** No await between observing readiness and consuming it. The caller still
 * checks membership and the current memo; completion alone never grants access. */
export function afterRoomRefresh<T>(
	connection: AppSocket,
	room: string,
	use: () => T | Promise<T>,
): T | undefined | Promise<T | undefined> {
	const refresh = pending.get(connection)?.get(room);
	if (!refresh) return use();
	return new Promise<T | undefined>((resolve, reject) => {
		refresh.waiting.push((allowed) => {
			try {
				resolve(allowed ? afterRoomRefresh(connection, room, use) : undefined);
			} catch (error) {
				reject(error);
			}
		});
	});
}
