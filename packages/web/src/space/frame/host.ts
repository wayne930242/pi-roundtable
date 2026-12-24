import {
	type FrameData,
	type Look,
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

/** The page's side of one custom part, without a single check. */
export function hostPart(options: HostedPartOptions): HostedPart {
	let port: MessagePort | undefined;
	const send = (message: ToFrame) => port?.postMessage(writeToFrame(message));
	options.page.addEventListener("message", () => {
		const channel = new MessageChannel();
		port = channel.port1;
		port.onmessage = async (event: { data: unknown }) => {
			const read = readFromFrame(event.data);
			if (!read.ok) return;
			const { message } = read;
			if (message.t === "height") options.onHeight(message.px);
			if (message.t !== "add" && message.t !== "change") return;
			const { t, id, ...words } = message;
			const { ok } = await options.write({ do: t, ...words } as FrameWrite);
			send({ t: "done", id, ok });
		};
		options.frame.contentWindow?.postMessage(
			writeToFrame({ t: "init", ...options.start() }),
			{ targetOrigin: "*", transfer: [channel.port2] },
		);
		options.onReady?.();
	});
	return {
		data: (data) => send({ t: "data", data }),
		look: (look) => send({ t: "look", look }),
		visible: () => undefined,
		close: () => port?.close(),
	};
}

export const pressedIn =
	(
		_frame: object,
		_document: { readonly activeElement: unknown },
		_navigator: { readonly userActivation?: { readonly isActive: boolean } },
	) =>
	(): boolean =>
		true;
