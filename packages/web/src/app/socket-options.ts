import type {
	ConversationPort,
	Logger,
	RouteSocket,
	TaskLedger,
} from "pi-roundtable";
import type { CharacterSpec } from "pi-roundtable/characters";
import { APP_CLOSE_EXPIRED, APP_CLOSE_FORBIDDEN } from "../api-types.ts";
import type { Authenticator } from "../auth/authenticator.ts";
import type { Gate } from "../gate.ts";
import type { PocketSync } from "../pocket/sync.ts";
import type { SpaceSync } from "../space/sync.ts";
import type { Viewer, WebAppRegistry } from "../web-app.ts";
import type { BlockAnswering } from "./block-answering.ts";
import { sameRoles } from "./card-viewer.ts";
import type { OwnerDesk } from "./desk.ts";
import type { Presence } from "./presence.ts";
import type { Rooms } from "./rooms.ts";
import type { AppSocket, Audience, Sockets } from "./sockets.ts";
import type { AppSurface } from "./surface.ts";
import type { Uploads } from "./uploads.ts";

/** The longest delay a timer keeps; a longer one fires at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** The most sockets the route holds open at once. */
export const MAX_SOCKETS = 32;
/** How often an open socket's person is looked up again, when the options say nothing else. */
export const RECHECK_MS = 30_000;
/** The largest frame in bytes; a `send` carries text only, so this is far above `MAX_MESSAGE_CHARS`. */
export const MAX_FRAME_BYTES = 192 * 1024;

export interface SocketRouteOptions {
	/** The path of the socket: `<mount>/api/socket`. */
	path: string;
	/** The console's own origin, the only one a browser may open the socket from. */
	origin: string;
	authenticator: Pick<Authenticator, "authenticate" | "recheck">;
	taskLedger?: TaskLedger;
	pocket?: Pick<PocketSync, "login">;
	spaces?: Pick<SpaceSync, "login">;
	sockets: Sockets;
	surface: AppSurface;
	desk: OwnerDesk;
	rooms: Rooms;
	/** Takes an owner's answer to an interactive block of an agent's reply. */
	blockAnswers: Pick<BlockAnswering, "answer">;
	/** The table of who is busy, sent to the owners after `ready`; absent in a route built without one. */
	presence?: Pick<Presence, "frame">;
	uploads: Uploads;
	/** What the pieces of the app plug in: host rooms, their frame handlers and the rule for who reads them. */
	registry: Pick<WebAppRegistry, "frameHandler" | "isHostRoom" | "access">;
	/** The onboarding gate: a socket whose person owes a required step is gated. */
	gate: Pick<Gate, "required" | "onChanged">;
	/** Who has a room's frames. */
	audienceOf(room: string): Audience;
	/**
	 * Called once the socket has had `ready` and before anything else is replayed to it, gated or
	 * not: the pieces of the app send what is per person there, such as the notices and the badge.
	 */
	opened?(connection: AppSocket): Promise<void>;
	/** The knight a person made for themselves, sent with `ready`; absent in a route built without one. */
	characterOf?(principalId: string): Promise<CharacterSpec | undefined>;
	conversations: Pick<ConversationPort, "stop" | "cancelQueued" | "editQueued">;
	logger: Logger;
	/**
	 * The longest a socket stays open, whatever its credential says. A password session lives for
	 * days and a logout or a new password does not reach an open socket, so the socket is closed
	 * with 4401 after this long and its reconnect carries the cookie again. Absent: no cap.
	 */
	maxLifeMs?: number;
	/** How often an open socket's person is looked up again; default 30 s. */
	recheckMs?: number;
	/** The clock, in milliseconds; default `Date.now`. */
	now?: () => number;
}

// Login checks overlap. An earlier success may finish its frame, but must
// not roll back reader facts a later check has already installed.
interface LoginChecks {
	issued: number;
	applied: number;
	/** Older checks can still edit the shared array after the newest answer. */
	pending: Set<number>;
	/** An answer received during a newer check has no reliable role snapshot. */
	confirmed: readonly string[] | undefined;
}
const checks = new WeakMap<AppSocket, LoginChecks>();

/** A verifier can edit the previous login's roles before returning its decision.
 * Wait through the checks already issued when that edit was observed. Further
 * frames cannot move the target unless the roles change again. */
export function pendingRoleCheck(connection: AppSocket) {
	const order = checks.get(connection);
	if (!order) return;
	const through = order.issued;
	const olderOnly = order.applied === through;
	if (olderOnly && !order.pending.size) return;
	const reader = connection.roomReader;
	const previous =
		!reader || olderOnly
			? order.confirmed
			: (reader.viewer?.roles ?? reader.login?.roles);
	if (previous && sameRoles(previous, connection.roles)) return;
	const done = Promise.withResolvers<void>();
	return {
		// A superseded check can restore the current roles, never replace them.
		roles: olderOnly && previous ? previous : [...connection.roles],
		pending: () => {
			if (!olderOnly) return order.applied < through;
			if (order.applied > through) return false;
			for (const ticket of order.pending) if (ticket < through) return true;
			return false;
		},
		ready: done.promise,
		release: done.resolve,
	};
}

/** A different principal ends the admission regardless of ticket order or ledger. */
export async function recheckSocket(
	connection: AppSocket,
	authenticator: Pick<Authenticator, "recheck">,
	sockets: Sockets,
) {
	if (connection.relinked) return;
	const order: LoginChecks = checks.get(connection) ?? {
		issued: 0,
		applied: 0,
		pending: new Set(),
		confirmed: [...connection.roles],
	};
	checks.set(connection, order);
	const ticket = ++order.issued;
	order.pending.add(ticket);
	let checked: Awaited<ReturnType<Authenticator["recheck"]>>;
	try {
		checked = await authenticator.recheck({
			actor: connection.actor,
			session: connection.session,
		});
	} finally {
		order.pending.delete(ticket);
	}
	if (connection.relinked) return;
	if (!("refusal" in checked)) {
		const { visitor } = checked;
		if (visitor.principal.id !== connection.principal.id) {
			sockets.relink(connection);
			return;
		}
		if (ticket > order.applied) {
			order.applied = ticket;
			order.confirmed =
				ticket === order.issued ? [...visitor.roles] : undefined;
			connection.tier = visitor.tier;
			connection.roles = visitor.roles;
			connection.speakerId = visitor.speakerId;
			connection.principal.name = visitor.principal.displayName;
			connection.roomReader?.recheck();
		} else {
			// Ignoring the late reply alone would leave its in-place edits on
			// the socket. Detach only if the last editor left a mismatch.
			if (
				!order.pending.size &&
				order.confirmed &&
				!sameRoles(order.confirmed, connection.roles)
			)
				connection.roles = [...order.confirmed];
			if (connection.roomReader?.login) connection.roomReader.recheck();
		}
		return visitor;
	}
	connection.taskStatus?.stop();
	connection.approvals?.stop();
	const expired = checked.status === 401;
	connection.socket?.close(
		expired ? APP_CLOSE_EXPIRED : APP_CLOSE_FORBIDDEN,
		expired ? "expired" : "forbidden",
	);
	return undefined;
}

/** Stop listening as soon as the credential or socket lifetime lapses, before the close handshake. */
export function armExpiry(
	socket: RouteSocket<AppSocket>,
	now: number,
	maxLifeMs?: number,
): boolean {
	const connection = socket.data;
	const wait = Math.min(
		connection.expiresAt ? connection.expiresAt.getTime() - now : Infinity,
		maxLifeMs ?? Infinity,
	);
	if (wait === Infinity) return true;
	const expire = () => {
		connection.taskStatus?.stop();
		connection.approvals?.stop();
		socket.close(APP_CLOSE_EXPIRED, "expired");
	};
	if (wait <= 0) {
		expire();
		return false;
	}
	connection.expiry = setTimeout(expire, Math.min(wait, MAX_TIMER_MS));
	return true;
}

/** The viewer behind a socket, at the tier it holds now. */
export const viewerOfSocket = (connection: AppSocket): Viewer => ({
	principalId: connection.principal.id,
	speakerId: connection.speakerId,
	tier: connection.tier,
	roles: connection.roles,
	name: connection.principal.name,
});
