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
import { watchBurden } from "./burden.ts";
import { aboutToMove, watchHands } from "./hands.ts";
import {
	type Activation,
	type Clock,
	type FrameElement,
	type FrameMessage,
	type PageWindow,
	realClock,
} from "./page.ts";
import { type FramePass, isPass } from "./trial.ts";
import { type Asked, type WriteOptions, writeDesk } from "./writes.ts";

/**
 * What the `<iframe>` of a part has to carry. `hostPart` throws where one of them is missing, and
 * where there is an attribute that is neither of them nor in `BESIDE`.
 */
export const FRAME_PROPS = {
	sandbox: "allow-scripts",
	/** Else the code reads the page's address as its `document.referrer`. */
	referrerPolicy: "no-referrer",
} as const;
/** What may stand beside them: the code reads none of it, as it would a `name`, nor gains by it. */
const BESIDE = ["src", "title", "id", "class", "style"];

/**
 * A message on the port. Chromium vouches for its sender: `userActivation` says whether a person
 * did something in that very frame, and is null when the sender left it out.
 */
interface PortMessage {
	readonly data: unknown;
	readonly userActivation?: Activation | null;
}

/**
 * Why a part ended. `silent`: no `ready` in time. `stuck`: no answer to a ping. `moved`: another
 * document took its place, or it changed its own address. `message`: it said something no part
 * says. `flood`: it said too much. `data`: what the page had for it is too large, or is no answer
 * of a query. `focus`: it took the focus from the page. `heavy`: it kept the page waiting for most
 * of ten seconds.
 */
export type EndReason =
	| "silent"
	| "stuck"
	| "moved"
	| "message"
	| "flood"
	| "data"
	| "focus"
	| "heavy";

export interface HostedPartOptions extends WriteOptions {
	/** That this browser holds a frame, from `tryFrames`. Without it nothing is given to any. */
	pass: FramePass;
	frame: FrameElement;
	page: PageWindow;
	/** What the part is given at its start, read when it is ready. */
	start(): {
		data: FrameData;
		look: Look;
		can: { add: boolean; change: boolean };
		kept?: string;
	};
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

export interface HostedPart {
	/** New answers of the queries it reads. */
	data(data: FrameData): void;
	look(look: Look): void;
	/** Whether the part is on a visible page: only then does it have to answer in time. */
	visible(visible: boolean): void;
	/** Ends the bridge without a reason, for a page that goes away. */
	close(): void;
}

/**
 * The page's side of one custom part: the handshake, the checks and the clock, without a view.
 * Attach it before the frame loads. It trusts nothing the frame says beyond `readFromFrame`, and
 * throws without a pass of this page, or when the `<iframe>` does not carry `FRAME_PROPS` or
 * carries something foreign: then there is nothing to host.
 */
export function hostPart(options: HostedPartOptions): HostedPart {
	const { frame, page } = options;
	if (!isPass(options.pass))
		throw new Error("no frame was shown to hold in this browser");
	const known = new Set(BESIDE);
	for (const [prop, value] of Object.entries(FRAME_PROPS)) {
		const name = prop.toLowerCase();
		if (frame.getAttribute(name) !== value)
			throw new Error(`the <iframe> of a part needs ${name}="${value}"`);
		known.add(name);
	}
	for (const name of frame.getAttributeNames())
		if (!known.has(name))
			throw new Error(`the <iframe> of a part may not have "${name}"`);
	const clock = options.clock ?? realClock;
	const rate = rateLimit(FRAME_LIMITS, clock.now);
	/** What the frame's boot signs with; the part's code never sees it. */
	const secret = [...crypto.getRandomValues(new Uint8Array(18))]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
	let port: MessagePort | undefined;
	let state: "waiting" | "ready" | "live" | "over" = "waiting";
	let loads = 0;
	let shown = true;
	let height: number | undefined;
	let pings = 0;
	let asked = false;
	let cancelTimer = clock.after(FRAME_LIMITS.readyMs, () => end("silent"));
	const hands = watchHands({ frame, page, clock, onTheft: () => end("focus") });
	const burden = watchBurden(page, clock.now, () => {
		if (shown) end("heavy");
	});
	/** Whether the browser vouches for the message that is read now. */
	let vouched = false;
	const desk = {
		can: { add: false, change: false },
		given: {} as FrameData,
		spend: () => hands.spend(vouched),
		asking: hands.asking,
		live: () => state === "live",
	};
	const write = writeDesk(options, desk);

	function stop(): void {
		state = "over";
		cancelTimer();
		hands.stop();
		burden.stop();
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
		desk.given = message.data;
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
		desk.can = init.can;
		const sent = give({ t: "init", ...init, hand: secret }, (text) => {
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
		const read = readFromFrame(data);
		// A person can do no more than that: what the boot says of him is no flood, however quick he is.
		const his = read.ok && isHis(read.message);
		vouched = !!userActivation?.isActive;
		if (!his && !rate.take()) end("flood");
		else if (read.ok) onMessage(read.message);
		else end("message");
	}
	const isHis = (message: FromFrame) =>
		message.t === "hand" && message.hand === secret;
	function onMessage(message: FromFrame): void {
		if (message.t === "height") onHeight(clampHeight(message.px));
		else if (message.t === "keep") options.onKeep(message.text);
		else if (message.t === "error")
			options.onError?.(message.text, message.line);
		else if (message.t === "escape") options.onEscape?.();
		else if (message.t === "pong") onPong(message.n);
		else if (message.t === "busy") burden.busy(message.ms);
		// It can only fill the tab's history with it, and take the focus.
		else if (message.t === "moved") end("moved");
		else if (message.t !== "hand") void answer(message);
		else if (isHis(message)) hands.did(message.did);
		else end("message");
	}
	function onHeight(px: number): void {
		if (px === height) return;
		height = px;
		aboutToMove();
		options.onHeight(px);
	}
	function onPong(n: number): void {
		if (n > pings) end("message");
		// A late answer to an older question says nothing about now.
		if (n !== pings || !asked) return;
		asked = false;
		pingLater();
	}

	async function answer(message: Asked): Promise<void> {
		const done = await write(message);
		if (state !== "live") return;
		const say = done.ok ? "" : done.say?.slice(0, FRAME_LIMITS.errorChars);
		const { id } = message;
		send({ t: "done", id, ok: done.ok, ...(say ? { say } : {}) });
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
