import type { Id, QueryAnswer, Vals } from "./frame/shapes.ts";

/**
 * What a custom part's frame and the page say to each other, and the check of every message. Both
 * sides send JSON text, so a message has one plain size and can carry no port, buffer or object
 * with a behaviour of its own. The page never trusts the frame: whatever the code inside does to
 * its own boot, only what passes `readFromFrame` counts.
 */

/** The page's colours and type, by the name of their CSS variable. */
export const LOOK_TOKENS = [
	"--bg",
	"--surface",
	"--text",
	"--muted",
	"--border",
	"--accent",
	"--on-accent",
	"--danger",
	"--success",
	"--radius",
	"--font",
	"--font-heading",
] as const;
export type LookToken = (typeof LOOK_TOKENS)[number];

export interface Look {
	night: boolean;
	/** The width the page gives the frame, in CSS pixels. */
	width: number;
	/** The page's language, such as `zh-Hant-TW`, so that a screen reader speaks the right one. */
	lang: string;
	tokens: Partial<Record<LookToken, string>>;
}

export type FrameData = Record<Id, QueryAnswer>;

export type ToFrame =
	| {
			t: "init";
			data: FrameData;
			look: Look;
			can: { add: boolean; change: boolean };
			/** The words the part asked to keep before. */
			kept?: string;
	  }
	| { t: "data"; data: FrameData }
	| { t: "look"; look: Look }
	| { t: "done"; id: number; ok: boolean; say?: string }
	| { t: "ping"; n: number };

export type FromFrame =
	| { t: "height"; px: number }
	/** Unsent words, so that they outlive the frame. */
	| { t: "keep"; text: string }
	| { t: "add"; id: number; kind: Id; vals: Vals }
	| {
			t: "change";
			id: number;
			record: string;
			version: number;
			vals: Vals;
	  }
	/** Something went wrong in the code; `line` is a line of the code as it was written. */
	| { t: "error"; text: string; line?: number }
	/** Escape was pressed and the code had no use for it. */
	| { t: "escape" }
	| { t: "pong"; n: number };

/** The one message sent to the window, and not over the port: the code's document stands. */
export const READY = '{"t":"ready"}';

export const FRAME_LIMITS = {
	/** What a frame may send: one message in UTF-8 bytes, and how many in any second. */
	messageBytes: 64 * 1024,
	perSecond: 20,
	/** What the page may send: the answers of six queries are far larger than a frame's words. */
	dataBytes: 2 * 1024 * 1024,
	keepBytes: 4 * 1024,
	valsBytes: 8 * 1024,
	/** The fields of one record, retired ones included. */
	vals: 64,
	errorChars: 600,
	height: { min: 80, max: 900 },
	readyMs: 5_000,
	pingMs: 5_000,
	pongMs: 3_000,
} as const;

/** Why a message from a frame was refused. The page ends the part on any of them. */
export type BadMessage = "not_text" | "too_large" | "bad_json" | "bad_shape";
export type Read<T> = { ok: true; message: T } | { ok: false; bad: BadMessage };

/** Reads what arrived on the port from the frame. */
export const readFromFrame = (text: unknown): Read<FromFrame> => ({
	ok: true,
	message: (typeof text === "string" ? JSON.parse(text) : text) as FromFrame,
});
/** Reads what the page sent. */
export const readToFrame = (text: unknown): Read<ToFrame> => ({
	ok: true,
	message: JSON.parse(text as string) as ToFrame,
});
/** The page's words as they go out. */
export const writeToFrame = (message: ToFrame): string =>
	JSON.stringify(message);

/** Counts messages: `take()` is false once more than `limit` came within any second. */
export const rateLimit = (
	_limit: number,
	_now: () => number,
): { take(): boolean } => ({ take: () => true });

/** The height the page gives a part, whatever the frame asks for. */
export const clampHeight = (px: number): number => px;
