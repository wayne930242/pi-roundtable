import type { ActorFacts, Logger, RouteSocket, Tier } from "pi-roundtable";
import {
	APP_CLOSE_EXPIRED,
	type ApprovalServerFrame,
	type HostCardView,
	type ServerFrame,
} from "../api-types.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import type { PocketAccess } from "../pocket/access.ts";
import type { SpaceAccess } from "../space/access.ts";
import type { Viewer } from "../web-app.ts";
import type { ApprovalStream } from "./approval-stream.ts";
import { dropRoom, followsRoom, roomDelivery } from "./room-delivery.ts";
import type { TaskStatusStream } from "./task-status-stream.ts";

/** One open WebSocket: who, what the page shows, and when its credential lapses. */
export interface AppSocket {
	principal: { id: string; name: string };
	/** The actor the credential vouched for, which the person's messages are written as. */
	actor: ActorFacts | undefined;
	expiresAt: Date | undefined;
	/** The tier they hold, as of the upgrade or the latest frame or recheck. */
	tier: Tier;
	/** The identity they spoke as; the principal's id when the credential names none. */
	speakerId: string;
	/** The roles their sign-in carried. */
	roles: readonly string[];
	/** A required onboarding step stands undone: only the frames a gated socket may have reach it. */
	gated: boolean;
	/** The session the socket came in on, for the recheck that asks whether it still stands. */
	session?: string | undefined;
	watchSession?: Authenticated["watchSession"];
	/** The page is in view; a push goes out only when no socket is. */
	visible: boolean;
	/** Since when the page has said that it is out of view (epoch ms). */
	hiddenAt?: number | undefined;
	/** The room the page shows, whose progress streams to it. */
	focus: string | undefined;
	/** The host rooms the socket follows. */
	subscriptions: Set<string>;
	/** Terminal for this admission, even if a later lookup returns the original person. */
	relinked?: true;
	/** Private to this admission. The host retires it on any change of reader facts. */
	roomReader?: {
		viewer: Viewer | undefined;
		login?: {
			roles: readonly string[];
			pending(): boolean;
			ready: Promise<void>;
		};
		recheck(onChange?: "defer"): void;
		close(): void;
	};
	/** Set once `ready` and the replay went out: until then nothing but a frame addressed to the socket reaches it. */
	started?: boolean;
	taskStatus?: TaskStatusStream;
	approvalEvents?: true;
	/** A fresh check of this upgrade's login, only on pages that offered the notebook protocol. */
	pocketAccess?: () => PocketAccess;
	/** The same for Spaces, only on pages that offered their protocol. */
	spaceAccess?: () => SpaceAccess;
	/** Names this connection to its own page, which says by it what notes it has open. */
	page?: string;
	approvals?: ApprovalStream;
	socket?: RouteSocket<AppSocket>;
	/** Closes the socket when its credential lapses or the cap on its life is reached. */
	expiry?: ReturnType<typeof setTimeout>;
	/** Looks again at whether the person is still admitted, and at which tier. */
	recheck?: ReturnType<typeof setInterval>;
}

/**
 * Who a frame is for. There is no unaddressed send: every frame names its audience, and the
 * open-time replay goes through the same filter as a live frame.
 */
export type Audience =
	/** Sockets whose tier is owner now; with `focus`, those showing that room. */
	| { owners: true; focus?: string }
	/** Every socket of one person. */
	| { principal: string }
	/** The sockets that follow a host room and may read it now; with `focus`, those also showing it. */
	| { room: string; focus?: true }
	/** One socket; with `audience`, only if it is also in that audience (the replay on open). */
	| { connection: AppSocket; audience?: Audience };

/** The frames a gated socket still gets: the gate itself, the person's notices and badge, and refusals. */
const GATED_FRAMES: ReadonlySet<ServerFrame["type"]> = new Set([
	"ready",
	"refused",
	"gate",
	"notice",
	"notice_resolved",
	"badge",
]);

/** Whether a socket may read a host room now; answered from a memo, so it costs no lookup. */
export type RoomReader = (connection: AppSocket, room: string) => boolean;

/** The open sockets, and the one way to put a frame on them. */
export class Sockets {
	readonly #open = new Set<AppSocket>();
	readonly #logger: Logger;
	#reader: RoomReader = () => false;
	readonly #left: ((connection: AppSocket) => void)[] = [];
	readonly #shown: ((connection: AppSocket, away: number) => void)[] = [];

	constructor(logger: Logger) {
		this.#logger = logger;
	}

	/** Sets who may read which host room; until it is set, no host room frame reaches anyone. */
	setRoomReader(reader: RoomReader): void {
		this.#reader = reader;
	}

	/** Hears of each connection that goes, whoever closed it. */
	onLeft(listener: (connection: AppSocket) => void): void {
		this.#left.push(listener);
	}

	/** Hears of each page that comes back into view, and how long it was away in ms. */
	onShown(listener: (connection: AppSocket, away: number) => void): void {
		this.#shown.push(listener);
	}

	/** Takes a page's word on whether it is in view. */
	show(connection: AppSocket, visible: boolean): void {
		connection.visible = visible;
		const { hiddenAt } = connection;
		if (!visible) {
			connection.hiddenAt ??= Date.now();
			return;
		}
		connection.hiddenAt = undefined;
		if (hiddenAt === undefined) return;
		for (const shown of this.#shown) shown(connection, Date.now() - hiddenAt);
	}

	add(connection: AppSocket, socket: RouteSocket<AppSocket>): void {
		connection.socket = socket;
		this.#open.add(connection);
	}

	/** Retire the admission before asking the transport to close. Only a fresh
	 * upgrade may use the new principal, so request a reconnect, not a ban. */
	relink(connection: AppSocket): void {
		if (connection.relinked) return;
		connection.relinked = true;
		connection.started = false;
		connection.visible = false;
		connection.focus = undefined;
		connection.subscriptions.clear();
		try {
			this.remove(connection);
		} finally {
			connection.socket?.close(APP_CLOSE_EXPIRED, "expired");
		}
	}

	remove(connection: AppSocket): void {
		this.#open.delete(connection);
		clearTimeout(connection.expiry);
		connection.expiry = undefined;
		clearInterval(connection.recheck);
		connection.recheck = undefined;
		dropRoom(connection);
		connection.taskStatus?.stop();
		connection.approvals?.stop();
		for (const left of this.#left) left(connection);
	}

	/** Whether the connection is in the audience now. */
	reaches(connection: AppSocket, audience: Audience): boolean {
		if (connection.relinked) return false;
		if ("connection" in audience)
			return (
				audience.connection === connection &&
				(!audience.audience || this.reaches(connection, audience.audience))
			);
		if (!connection.started) return false;
		if ("owners" in audience)
			return (
				connection.tier === "owner" &&
				(audience.focus === undefined || connection.focus === audience.focus)
			);
		if ("principal" in audience)
			return connection.principal.id === audience.principal;
		return (
			followsRoom(connection, audience.room) &&
			this.#reader(connection, audience.room) &&
			(!audience.focus || connection.focus === audience.room)
		);
	}

	/** Capture each subscription at publication, before any asynchronous buttons.
	 * The final send stays on that same subscription even if the socket rejoins. */
	renderCard(
		room: string,
		render: (connection: AppSocket) => Promise<HostCardView | undefined>,
	): void {
		const audience = { room };
		for (const connection of this.#open) {
			if (
				!connection.started ||
				connection.gated ||
				!followsRoom(connection, room)
			)
				continue;
			const delivery = roomDelivery(connection, room, this.#logger);
			let retried = false;
			const show = async () => {
				if (connection.gated || !this.reaches(connection, audience)) return;
				const reader = connection.roomReader;
				const card = await render(connection);
				if (!card) return;
				// If rendering itself keeps changing roles, leave the card first in
				// line for the next independent check instead of spinning on buttons.
				const send = () => {
					if (reader !== connection.roomReader) {
						retried = true;
						return delivery.retry(show);
					}
					this.#sendRoom(
						connection,
						{ type: "host_card", room, card },
						audience,
					);
				};
				delivery.whenReady(send, retried ? "defer" : undefined);
			};
			delivery.enqueue(show);
		}
	}

	/**
	 * Puts a frame on the sockets in `audience`, except `except`. A gated socket gets only what the
	 * gate lets through. A dropped send is logged, never thrown.
	 */
	deliver(frame: ServerFrame, audience: Audience, except?: AppSocket): void {
		for (const connection of this.#open) {
			if (connection === except) continue;
			if (connection.gated && !GATED_FRAMES.has(frame.type)) continue;
			if ("connection" in audience && audience.connection !== connection)
				continue;
			const target = "connection" in audience ? audience.audience : audience;
			if (target && "room" in target) {
				if (
					!connection.started ||
					!followsRoom(connection, target.room) ||
					(target.focus && connection.focus !== target.room)
				)
					continue;
				const delivery = roomDelivery(connection, target.room, this.#logger);
				const send = () => this.#sendRoom(connection, frame, audience);
				// Only room-audience host frames wait for earlier card renders.
				// Direct revocation notices never enter this branch.
				switch (frame.type) {
					case "host_card":
					case "host_message":
					case "host_edited":
					case "host_removed":
					case "room_changed":
						delivery.enqueue(send);
						break;
					default:
						delivery.whenReady(send);
				}
			} else if (this.reaches(connection, audience))
				this.#send(connection, frame);
		}
	}

	#sendRoom(
		connection: AppSocket,
		frame: ServerFrame,
		audience: Audience,
	): void {
		if (
			this.#open.has(connection) &&
			(!connection.gated || GATED_FRAMES.has(frame.type)) &&
			this.reaches(connection, audience)
		)
			this.#send(connection, frame);
	}

	/** Never broadcast an approval change, including to other sessions of the same person. */
	invalidateApprovals(connection: AppSocket) {
		if (
			this.#open.has(connection) &&
			connection.approvalEvents &&
			connection.started &&
			!connection.gated
		)
			this.#send(connection, { type: "approvals_changed" });
	}

	#send(connection: AppSocket, frame: ApprovalServerFrame): void {
		const result = connection.socket?.send(JSON.stringify(frame));
		if (result === "dropped")
			this.#logger.warn(
				{ frame: frame.type },
				"an app frame was dropped; the socket is closed",
			);
	}

	/** Whether a page of this person is in view now; of any person when none is named. */
	anyVisible(principalId?: string): boolean {
		for (const connection of this.#open)
			if (
				connection.visible &&
				(principalId === undefined || connection.principal.id === principalId)
			)
				return true;
		return false;
	}

	/** Calls `visit` on each open socket `where` accepts. */
	each(
		where: (connection: AppSocket) => boolean,
		visit: (connection: AppSocket) => void,
	): void {
		for (const connection of [...this.#open])
			if (where(connection)) visit(connection);
	}

	/** Closes the sockets `where` accepts, such as those of a session that ended. */
	closeWhere(
		where: (connection: AppSocket) => boolean,
		code: number,
		reason: string,
	): void {
		for (const connection of [...this.#open]) {
			if (!where(connection)) continue;
			connection.taskStatus?.stop();
			connection.approvals?.stop();
			connection.socket?.close(code, reason);
		}
	}

	/** Closes every socket, when the app stops. */
	closeAll(code: number, reason: string): void {
		this.closeWhere(() => true, code, reason);
	}

	get size(): number {
		return this.#open.size;
	}
}
