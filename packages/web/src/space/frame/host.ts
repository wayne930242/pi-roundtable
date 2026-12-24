import {
	clampHeight,
	FRAME_LIMITS,
	type FrameData,
	type FromFrame,
	type Look,
	READY,
	rateLimit,
	readFromFrame,
	type ToFrame,
	writeToFrame,
} from "../frame-protocol.ts";
import type { Id, Vals } from "./shapes.ts";

/** What the `<iframe>` of a part carries beside its `src` and `title`, and nothing else. */
export const FRAME_PROPS = {
	sandbox: "allow-scripts",
	/** Else the code reads the page's address as its `document.referrer`. */
	referrerPolicy: "no-referrer",
} as const;

/** The parts of an `<iframe>` and of the page's window that are used, so that no DOM is needed. */
export interface FrameElement {
	readonly contentWindow: {
		postMessage(
			message: string,
			options: { targetOrigin: string; transfer: MessagePort[] },
		): void;
	} | null;
	addEventListener(type: "load", listener: () => void): void;
	removeEventListener(type: "load", listener: () => void): void;
}
export interface FrameMessage {
	readonly source: unknown;
	readonly origin: string;
	readonly data: unknown;
}
/**
 * A message on the port. Chromium vouches for its sender: `userActivation` says whether a person
 * pressed something in that very frame, and is null when the sender left it out. Browsers that do
 * not know it leave it undefined.
 */
interface PortMessage {
	readonly data: unknown;
	readonly userActivation?: { readonly isActive: boolean } | null;
}
export interface PageWindow {
	addEventListener(
		type: "message",
		listener: (event: FrameMessage) => void,
	): void;
	removeEventListener(
		type: "message",
		listener: (event: FrameMessage) => void,
	): void;
}

/**
 * Why a part ended. `silent`: no `ready` in time. `stuck`: no answer to a ping. `moved`: another
 * document took its place. `message`: it said something no part says. `flood`: it said too much.
 * `data`: what the page had for it is too large, or is no answer of a query.
 */
export type EndReason =
	| "silent"
	| "stuck"
	| "moved"
	| "message"
	| "flood"
	| "data";

/** What a person entered in the part, on its way to the server. */
export type FrameWrite =
	| { do: "add"; kind: Id; vals: Vals }
	| { do: "change"; record: string; version: number; vals: Vals };
export interface WriteAnswer {
	ok: boolean;
	/** One sentence for the person, as the part shows it. */
	say?: string;
}

export interface HostedPartOptions {
	frame: FrameElement;
	page: PageWindow;
	/** What the part is given at its start, read when it is ready. */
	start(): {
		data: FrameData;
		look: Look;
		can: { add: boolean; change: boolean };
		kept?: string;
	};
	/** The kinds the definition lets this part add to, and change records of. */
	adds: readonly Id[];
	changes: readonly Id[];
	/**
	 * Whether the person is pressing something in this part now. `pressedIn` reads it from the
	 * browser; without it the code could write by itself.
	 */
	pressed(): boolean;
	/** Sends one write; the server checks it like any other entry. Never two at a time. */
	write(write: FrameWrite): Promise<WriteAnswer>;
	onReady?(): void;
	/** A height within the bounds. */
	onHeight(px: number): void;
	onKeep(text: string): void;
	/** The code reported a mistake of its own; the part goes on. */
	onError?(text: string, line?: number): void;
	onEscape?(): void;
	/** The part is over: take the frame out of the page. Called once, and nothing after it. */
	onEnd(reason: EndReason): void;
	clock?: Clock;
}

export interface Clock {
	now(): number;
	/** Runs `work` after `ms`, and returns what cancels it. */
	after(ms: number, work: () => void): () => void;
}
const realClock: Clock = {
	now: () => performance.now(),
	after(ms, work) {
		const timer = setTimeout(work, ms);
		return () => clearTimeout(timer);
	},
};

export interface HostedPart {
	/** New answers of the queries it reads. */
	data(data: FrameData): void;
	look(look: Look): void;
	/** Whether the part is on a visible page: only then does it have to answer in time. */
	visible(visible: boolean): void;
	/** Ends the bridge without a reason, for a page that goes away. */
	close(): void;
}

/** Said to the part when a write is not sent on. Code sees it; a person does only if it shows it. */
export const REFUSED = {
	press: "This is recorded only when a person presses something in this part.",
	busy: "The entry before this one is still on its way.",
	kind: "This part may not record that.",
} as const;

/**
 * The page's side of one custom part: the handshake, the checks and the clock, without a view.
 * Attach it before the frame loads. It trusts nothing the frame says beyond `readFromFrame`.
 */
export function hostPart(options: HostedPartOptions): HostedPart {
	const { frame, page } = options;
	const clock = options.clock ?? realClock;
	const rate = rateLimit(FRAME_LIMITS.perSecond, clock.now);
	let port: MessagePort | undefined;
	let can = { add: false, change: false };
	let given: FrameData = {};
	let state: "waiting" | "ready" | "live" | "over" = "waiting";
	let loads = 0;
	let shown = true;
	let writing = false;
	let pings = 0;
	let asked = false;
	let cancelTimer = clock.after(FRAME_LIMITS.readyMs, () => end("silent"));

	function stop(): void {
		state = "over";
		cancelTimer();
		page.removeEventListener("message", onWindow);
		frame.removeEventListener("load", onLoad);
		if (port) {
			port.onmessage = null;
			port.close();
			port = undefined;
		}
	}
	function end(reason: EndReason): void {
		if (state === "over") return;
		stop();
		options.onEnd(reason);
	}
	function send(message: ToFrame): void {
		port?.postMessage(writeToFrame(message));
	}
	/** What the page has for the part may be too large; a part without its numbers shows nothing true. */
	function give(
		message: Extract<ToFrame, { data: FrameData }>,
		by: (text: string) => void,
	) {
		let text = "";
		try {
			text = writeToFrame(message);
		} catch {
			end("data");
			return false;
		}
		given = message.data;
		by(text);
		return true;
	}

	/**
	 * A frame has one document for its whole life: a second one is never the part, and whatever it
	 * is, it gets no port.
	 */
	function onLoad(): void {
		loads += 1;
		if (loads > 1) end("moved");
		else if (state === "ready") open();
	}
	function onWindow(event: FrameMessage): void {
		// `source` is this very frame's window; a sandboxed frame's origin is always "null".
		if (event.source !== frame.contentWindow || event.source === null) return;
		if (event.origin !== "null") return;
		if (state !== "waiting" || event.data !== READY) {
			end("message");
			return;
		}
		state = "ready";
		// The two may arrive in either order when the frame has a process of its own.
		if (loads === 1) open();
	}
	function open(): void {
		const target = frame.contentWindow;
		if (!target) {
			end("moved");
			return;
		}
		const init = options.start();
		can = init.can;
		const sent = give({ t: "init", ...init }, (text) => {
			const channel = new MessageChannel();
			port = channel.port1;
			port.onmessage = onPort;
			state = "live";
			// An opaque origin has no name to address, so "*"; `onWindow` made sure whose window it is.
			target.postMessage(text, {
				targetOrigin: "*",
				transfer: [channel.port2],
			});
		});
		if (!sent) return;
		pingLater();
		options.onReady?.();
	}

	function pingLater(): void {
		cancelTimer();
		cancelTimer = clock.after(FRAME_LIMITS.pingMs, ping);
	}
	function ping(): void {
		if (!shown) return;
		pings += 1;
		asked = true;
		send({ t: "ping", n: pings });
		const due = clock.now() + FRAME_LIMITS.pongMs;
		cancelTimer = clock.after(FRAME_LIMITS.pongMs, () => {
			// A machine that slept wakes with the time over and the answer unread: ask once more.
			if (clock.now() - due > 1_000) ping();
			else end("stuck");
		});
	}

	function onPort({ data, userActivation }: PortMessage): void {
		if (state !== "live") return;
		const read = rate.take() ? readFromFrame(data) : undefined;
		const vouched = userActivation === undefined || !!userActivation?.isActive;
		if (read?.ok) onMessage(read.message, vouched);
		else end(read ? "message" : "flood");
	}
	function onMessage(message: FromFrame, vouched: boolean): void {
		if (message.t === "height") options.onHeight(clampHeight(message.px));
		else if (message.t === "keep") options.onKeep(message.text);
		else if (message.t === "error")
			options.onError?.(message.text, message.line);
		else if (message.t === "escape") options.onEscape?.();
		else if (message.t === "pong") onPong(message.n);
		else void write(message, vouched);
	}
	function onPong(n: number): void {
		if (n > pings) end("message");
		// A late answer to an older question says nothing about now.
		if (n !== pings || !asked) return;
		asked = false;
		pingLater();
	}

	type Asked = Extract<FromFrame, { t: "add" | "change" }>;
	/** Only a kind the definition names, and only a record the part was shown. */
	function declared(message: Asked): boolean {
		if (message.t === "add")
			return can.add && options.adds.includes(message.kind);
		const row = Object.values(given)
			.flatMap((answer) => answer.rows)
			.find((row) => row.id === message.record);
		return (
			can.change &&
			typeof row?.kind === "string" &&
			options.changes.includes(row.kind)
		);
	}
	function refusalOf(message: Asked, vouched: boolean): string | undefined {
		if (!declared(message)) return REFUSED.kind;
		if (writing) return REFUSED.busy;
		return vouched && options.pressed() ? undefined : REFUSED.press;
	}
	async function write(message: Asked, vouched: boolean): Promise<void> {
		const { t, id, ...words } = message;
		const refusal = refusalOf(message, vouched);
		if (refusal) {
			send({ t: "done", id, ok: false, say: refusal });
			return;
		}
		writing = true;
		let answer: WriteAnswer = { ok: false };
		try {
			answer = await options.write({ do: t, ...words } as FrameWrite);
		} catch {
			// The page tells the person what went wrong; the part only learns that it did.
		}
		writing = false;
		if (state !== "live") return;
		const say = answer.say?.slice(0, FRAME_LIMITS.errorChars);
		send({ t: "done", id, ok: answer.ok, ...(say ? { say } : {}) });
	}

	page.addEventListener("message", onWindow);
	frame.addEventListener("load", onLoad);
	return {
		data(data) {
			if (state === "live")
				give({ t: "data", data }, (text) => port?.postMessage(text));
		},
		look(look) {
			if (state === "live") send({ t: "look", look });
		},
		visible(visible) {
			if (shown === visible) return;
			shown = visible;
			if (state !== "live") return;
			if (visible) pingLater();
			else cancelTimer();
		},
		close() {
			if (state !== "over") stop();
		},
	};
}

/**
 * Whether the person is pressing something in this frame. A press anywhere on the page activates
 * the page, so activation alone would let the code write while he presses something else: the frame
 * must also be where the focus is. Code that takes the focus right after a press beside it passes
 * here; where the browser vouches for the sender of a message, `hostPart` refuses it all the same.
 */
export const pressedIn =
	(
		frame: object,
		document: { readonly activeElement: unknown },
		navigator: { readonly userActivation?: { readonly isActive: boolean } },
	) =>
	(): boolean =>
		navigator.userActivation?.isActive === true &&
		document.activeElement === frame;
