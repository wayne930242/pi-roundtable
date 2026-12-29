import type {
	ApprovalServerFrame,
	ClientFrame,
	ServerFrame,
} from "../../src/api-types.ts";
import {
	APP_CLOSE_EXPIRED,
	APP_CLOSE_FORBIDDEN,
	APPROVAL_PROTOCOL,
	POCKET_PROTOCOL,
	SPACE_PROTOCOL,
} from "../../src/api-types.ts";
import { store } from "./app-store.ts";
import { tapFrame } from "./frame-taps.ts";
import type { PendingSend } from "./rooms.ts";

/** The longest the wait before a reconnect grows to. */
const MAX_BACKOFF_MS = 15_000;
/** Streamed text reaches the state at most this long after it arrived, even where frames do not paint. */
const FLUSH_FALLBACK_MS = 120;

/** Where the notices' frames wait until their module (loaded with the bell) takes them over. */
export const noticeInbox: ServerFrame[] = [];
export const noticeSink: { take?: (frame: ServerFrame) => void } = {};

const isServerFrame = (value: unknown): value is ApprovalServerFrame =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as { type?: unknown }).type === "string";

/**
 * The page's one WebSocket to the owner app: it reconnects with backoff, tells the server what
 * is in view, and feeds every frame to the store. Streamed text is gathered and handed over once
 * per animation frame, so a fast stream costs one render a frame, not one a word.
 */
export class AppConnection {
	readonly #url: URL;
	readonly #protocols: string[];
	#socket: WebSocket | undefined;
	#attempt = 0;
	#retry: ReturnType<typeof setTimeout> | undefined;
	#stopped = false;
	#expired = false;
	#focus: string | undefined;
	/** Text deltas of one room not yet in the store. */
	#text: { room: string; delta: string } | undefined;
	#flushing: number | undefined;
	#fallback: ReturnType<typeof setTimeout> | undefined;

	constructor(
		protocol: string,
		base: string = document.baseURI,
		approvals?: string,
		pocket?: boolean,
		spaces?: boolean,
	) {
		const url = new URL("api/socket", base);
		url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
		this.#url = url;
		this.#protocols = [protocol];
		if (approvals === APPROVAL_PROTOCOL)
			this.#protocols.push(APPROVAL_PROTOCOL);
		if (pocket) this.#protocols.push(POCKET_PROTOCOL);
		if (spaces) this.#protocols.push(SPACE_PROTOCOL);
	}

	start(): void {
		this.#stopped = false;
		this.#connect();
		document.addEventListener("visibilitychange", this.#visibility);
		addEventListener("online", this.#wake);
		addEventListener("pageshow", this.#wake);
		addEventListener("focus", this.#refresh);
	}

	stop(): void {
		this.#stopped = true;
		clearTimeout(this.#retry);
		document.removeEventListener("visibilitychange", this.#visibility);
		removeEventListener("online", this.#wake);
		removeEventListener("pageshow", this.#wake);
		removeEventListener("focus", this.#refresh);
		if (store.getState().approvals)
			store.dispatch({ type: "connection", status: "closed" });
		this.#socket?.close(1000, "page closed");
	}

	get open(): boolean {
		return this.#socket?.readyState === WebSocket.OPEN;
	}

	/** Sends a frame; false when the socket is not open, in which case nothing was sent. */
	send(frame: ClientFrame): boolean {
		if (!this.open) return false;
		this.#socket?.send(JSON.stringify(frame));
		return true;
	}

	/** Tells the server which room the page shows, whose progress then streams to it. */
	focus(room: string | undefined): void {
		this.#focus = room;
		store.dispatch({ type: "focused", room });
		this.send({ type: "focus", ...(room ? { room } : {}) });
	}

	/** Sends a message of the person; it waits in the room as pending until the server answers. */
	say(
		room: string,
		text: string,
		files: PendingSend["files"] = [],
		mode?: "note" | "turn",
		generated?: true,
		replyTo?: PendingSend["replyTo"],
	): void {
		const id = crypto.randomUUID();
		store.dispatch({
			type: "queued",
			id,
			room,
			text,
			files,
			mode,
			generated,
			replyTo,
		});
		const sent = this.send({
			type: "send",
			id,
			room,
			text,
			...(files.length ? { uploads: files.map((file) => file.id) } : {}),
			...(mode ? { mode } : {}),
			...(generated && { generated }),
			...(replyTo && { replyTo: replyTo.id }),
		});
		if (!sent) store.dispatch({ type: "refused", id, code: "not_accepted" });
	}

	/** Sends a message again that failed, as a new one. */
	retry(pending: PendingSend): void {
		store.dispatch({ type: "pending_dropped", id: pending.id });
		this.say(
			pending.room,
			pending.text,
			pending.files,
			pending.mode,
			pending.generated,
			pending.replyTo,
		);
	}

	readonly #refresh = () => store.approvals.refresh();

	readonly #visibility = () => {
		this.send({
			type: "visibility",
			visible: document.visibilityState === "visible",
		});
		if (document.visibilityState === "visible") this.#wake();
	};

	/** The page came back or the network did: try at once instead of waiting out the backoff. */
	readonly #wake = () => {
		if (this.#stopped) return;
		if (this.#socket) return this.#refresh();
		clearTimeout(this.#retry);
		this.#connect();
	};

	#connect(): void {
		if (this.#stopped || this.#socket) return;
		store.dispatch({
			type: "connection",
			status: this.#attempt === 0 ? "connecting" : "reconnecting",
		});
		let opened = false;
		const socket = new WebSocket(this.#url, this.#protocols);
		this.#socket = socket;
		socket.onopen = () => {
			opened = true;
			this.#attempt = 0;
			this.#expired = false;
		};
		socket.onmessage = (event) => {
			if (!this.#stopped && socket === this.#socket)
				this.#onMessage(String(event.data));
		};
		socket.onclose = (event) => {
			this.#socket = undefined;
			this.#flush();
			if (this.#stopped) return;
			if (event.code === APP_CLOSE_FORBIDDEN) {
				store.dispatch({ type: "forbidden" });
				return;
			}
			if (event.code === APP_CLOSE_EXPIRED) this.#expired = true;
			// A reconnect refused right after the credential lapsed means signing in again, which a
			// reload of the page does: the proxy or the login page takes over.
			if (!opened && this.#expired) {
				location.reload();
				return;
			}
			this.#attempt += 1;
			store.dispatch({ type: "connection", status: "reconnecting" });
			const wait = this.#expired
				? 0
				: Math.min(MAX_BACKOFF_MS, 500 * 2 ** Math.min(this.#attempt, 6));
			this.#retry = setTimeout(
				() => this.#connect(),
				wait * (0.75 + Math.random() * 0.5),
			);
		};
	}

	#onMessage(raw: string): void {
		let frame: unknown;
		try {
			frame = JSON.parse(raw);
		} catch {
			return;
		}
		if (!isServerFrame(frame)) return;
		if (frame.type === "pocket" && !this.#protocols.includes(POCKET_PROTOCOL))
			return;
		if (frame.type === "spaces" && !this.#protocols.includes(SPACE_PROTOCOL))
			return;
		if (frame.type === "approvals_changed") {
			if (this.#protocols.includes(APPROVAL_PROTOCOL)) store.dispatch(frame);
			return;
		}
		if (frame.type === "ready" && !this.#protocols.includes(APPROVAL_PROTOCOL))
			delete frame.approvals;
		if (frame.type === "progress" && frame.event.type === "text") {
			this.#queueText(frame.room, frame.event.delta);
			return;
		}
		// Anything else keeps its place after the text that came before it.
		this.#flush();
		// The reducer has no clock; an activity frame carries the page's.
		store.dispatch(
			frame.type === "activity" ? { ...frame, at: Date.now() } : frame,
		);
		tapFrame(frame);
		if (frame.type.startsWith("notice") || frame.type === "badge")
			noticeSink.take ? noticeSink.take(frame) : noticeInbox.push(frame);
		if (frame.type === "ready") {
			this.send({
				type: "hello",
				visible: document.visibilityState === "visible",
				...(this.#focus ? { focus: this.#focus } : {}),
			});
		}
	}

	#queueText(room: string, delta: string): void {
		if (this.#text && this.#text.room !== room) this.#flush();
		this.#text = { room, delta: (this.#text?.delta ?? "") + delta };
		if (this.#flushing === undefined)
			this.#flushing = requestAnimationFrame(() => this.#flush());
		// A hidden page paints no frames, and its text would pile up.
		this.#fallback ??= setTimeout(() => this.#flush(), FLUSH_FALLBACK_MS);
	}

	#flush(): void {
		if (this.#flushing !== undefined) cancelAnimationFrame(this.#flushing);
		clearTimeout(this.#fallback);
		this.#flushing = undefined;
		this.#fallback = undefined;
		const text = this.#text;
		this.#text = undefined;
		if (text)
			store.dispatch({
				type: "progress",
				room: text.room,
				event: { type: "text", delta: text.delta },
			});
	}
}

let connection: AppConnection | undefined;

/** Opens the page's connection, once; `make` builds it where the page's own is not wanted. */
export function startConnection(
	protocol: string,
	make?: (protocol: string) => AppConnection,
	approvals?: string,
	pocket?: boolean,
	spaces?: boolean,
): AppConnection {
	if (!connection) {
		connection = make
			? make(protocol)
			: new AppConnection(protocol, undefined, approvals, pocket, spaces);
		connection.start();
	}
	return connection;
}

/** Puts a connection in place without opening a socket, for tests that render what talks to it. */
export function setConnection(next: AppConnection | undefined): void {
	connection = next;
}

/** The same for what is no component, such as what a press does; none before `startConnection`. */
export const openedConnection = (): AppConnection | undefined => connection;

/** The connection the page opened; throws before `startConnection`. */
export function useConnection(): AppConnection {
	if (!connection) throw new Error("the owner app is not connected");
	return connection;
}
