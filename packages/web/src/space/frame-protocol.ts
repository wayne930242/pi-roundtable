import type { Id, QueryAnswer, Vals } from "./types.ts";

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
			/** What the frame's boot names in each `hand`; it keeps it from the part's code. */
			hand: string;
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
	/**
	 * What a person did in the frame, as the boot saw it before any code: a pointer went `down` or
	 * `up`, or `key`, which is Enter or Space on a control. A `click` is one that neither explains: a
	 * reader of the screen pressed. `tab` led the focus out. `lost`: the focus left without one while
	 * he typed there, or had just pressed on a text. `hand` is the word from `init`.
	 */
	| { t: "hand"; hand: string; did: HandAct }
	/** The code was at work for so long since the last word of this kind. */
	| { t: "busy"; ms: number }
	/** The document's address changed. The code did that, and nobody else could. */
	| { t: "moved" }
	/** Escape was pressed and the code had no use for it. */
	| { t: "escape" }
	| { t: "pong"; n: number };

/** `late` is a pointer that went down while the frame was busy: true, and no word about now. */
export type HandAct = "down" | "late" | "up" | "key" | "click" | "tab" | "lost";

/** The one message sent to the window, and not over the port: the code's document stands. */
export const READY = '{"t":"ready"}';

export const FRAME_LIMITS = {
	/** What a frame may send: one message in UTF-8 bytes, and how many a second in the long run. */
	messageBytes: 64 * 1024,
	perSecond: 20,
	/** So many may come at once: those of some seconds in which the page did not get to read them. */
	burst: 100,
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

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).byteLength;
/** Longer than the limit in UTF-16 units is longer in UTF-8 too, and needs no encoding. */
const over = (text: string, limit: number) =>
	text.length > limit || bytes(text) > limit;

type Shape = Record<string, unknown>;
const isShape = (value: unknown): value is Shape =>
	typeof value === "object" && value !== null && !Array.isArray(value);
/** Exactly these keys, besides `t`; those with `?` may be missing. */
function keysAre(value: Shape, keys: readonly string[]): boolean {
	const allowed = new Set(["t", ...keys.map((key) => key.replace("?", ""))]);
	return (
		Object.keys(value).every((key) => allowed.has(key)) &&
		keys.every((key) => key.endsWith("?") || Object.hasOwn(value, key))
	);
}
const HAND_ACTS: readonly HandAct[] = [
	"down",
	"late",
	"up",
	"key",
	"click",
	"tab",
	"lost",
];
const isHand = (value: unknown): value is string =>
	typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);
const isCount = (value: unknown): value is number =>
	Number.isSafeInteger(value) && (value as number) >= 0;
const isId = (value: unknown): value is Id =>
	typeof value === "string" && /^[a-z][a-z0-9_]{0,31}$/.test(value);

function isVals(value: unknown): value is Vals {
	if (!isShape(value)) return false;
	const entries = Object.entries(value);
	return (
		entries.length <= FRAME_LIMITS.vals &&
		entries.every(
			([key, one]) =>
				isId(key) &&
				(typeof one === "string" ||
					typeof one === "boolean" ||
					(typeof one === "number" && Number.isFinite(one))),
		) &&
		!over(JSON.stringify(value), FRAME_LIMITS.valsBytes)
	);
}

const FROM_FRAME: Record<FromFrame["t"], (value: Shape) => boolean> = {
	height: (m) => keysAre(m, ["px"]) && isCount(m.px),
	keep: (m) =>
		keysAre(m, ["text"]) &&
		typeof m.text === "string" &&
		!over(m.text, FRAME_LIMITS.keepBytes),
	add: (m) =>
		keysAre(m, ["id", "kind", "vals"]) &&
		isCount(m.id) &&
		isId(m.kind) &&
		isVals(m.vals),
	change: (m) =>
		keysAre(m, ["id", "record", "version", "vals"]) &&
		isCount(m.id) &&
		typeof m.record === "string" &&
		/^[0-9a-zA-Z-]{1,64}$/.test(m.record) &&
		isCount(m.version) &&
		isVals(m.vals),
	error: (m) =>
		keysAre(m, ["text", "line?"]) &&
		typeof m.text === "string" &&
		m.text.length <= FRAME_LIMITS.errorChars &&
		(m.line === undefined || isCount(m.line)),
	hand: (m) =>
		keysAre(m, ["hand", "did"]) &&
		isHand(m.hand) &&
		HAND_ACTS.some((act) => act === m.did),
	busy: (m) => keysAre(m, ["ms"]) && isCount(m.ms),
	moved: (m) => keysAre(m, []),
	escape: (m) => keysAre(m, []),
	pong: (m) => keysAre(m, ["n"]) && isCount(m.n),
};

function parse(text: unknown, limit: number): Read<Shape> {
	if (typeof text !== "string") return { ok: false, bad: "not_text" };
	if (over(text, limit)) return { ok: false, bad: "too_large" };
	try {
		const message: unknown = JSON.parse(text);
		return isShape(message)
			? { ok: true, message }
			: { ok: false, bad: "bad_shape" };
	} catch {
		return { ok: false, bad: "bad_json" };
	}
}

/** Reads what arrived on the port from the frame. */
export function readFromFrame(text: unknown): Read<FromFrame> {
	const read = parse(text, FRAME_LIMITS.messageBytes);
	if (!read.ok) return read;
	const { t } = read.message;
	return typeof t === "string" &&
		Object.hasOwn(FROM_FRAME, t) &&
		FROM_FRAME[t as FromFrame["t"]](read.message)
		? { ok: true, message: read.message as unknown as FromFrame }
		: { ok: false, bad: "bad_shape" };
}

const isText = (value: unknown, limit: number): value is string =>
	typeof value === "string" && value.length <= limit;

/** A token ends up in a style sheet: no value may load an address or leave its declaration. */
const isTokenValue = (value: unknown) =>
	isText(value, 300) && !/[;{}<>\\]|url|image|\/\*/i.test(value);

const isLook = (value: unknown): value is Look =>
	isShape(value) &&
	keysAre({ ...value, t: 0 }, ["night", "width", "lang", "tokens"]) &&
	typeof value.night === "boolean" &&
	isCount(value.width) &&
	isText(value.lang, 35) &&
	isShape(value.tokens) &&
	Object.entries(value.tokens).every(
		([name, token]) =>
			(LOOK_TOKENS as readonly string[]).includes(name) && isTokenValue(token),
	);

const isData = (value: unknown): value is FrameData =>
	isShape(value) &&
	Object.entries(value).every(
		([id, answer]) =>
			isId(id) &&
			isShape(answer) &&
			typeof answer.text === "string" &&
			Array.isArray(answer.rows),
	);

const TO_FRAME: Record<ToFrame["t"], (value: Shape) => boolean> = {
	init: (m) =>
		keysAre(m, ["data", "look", "can", "kept?", "hand"]) &&
		isHand(m.hand) &&
		isData(m.data) &&
		isLook(m.look) &&
		isShape(m.can) &&
		typeof m.can.add === "boolean" &&
		typeof m.can.change === "boolean" &&
		(m.kept === undefined ||
			(typeof m.kept === "string" && !over(m.kept, FRAME_LIMITS.keepBytes))),
	data: (m) => keysAre(m, ["data"]) && isData(m.data),
	look: (m) => keysAre(m, ["look"]) && isLook(m.look),
	done: (m) =>
		keysAre(m, ["id", "ok", "say?"]) &&
		isCount(m.id) &&
		typeof m.ok === "boolean" &&
		(m.say === undefined || isText(m.say, FRAME_LIMITS.errorChars)),
	ping: (m) => keysAre(m, ["n"]) && isCount(m.n),
};

/** Reads what the page sent; the tests of both sides and the check runner go by it. */
export function readToFrame(text: unknown): Read<ToFrame> {
	const read = parse(text, FRAME_LIMITS.dataBytes);
	if (!read.ok) return read;
	const { t } = read.message;
	return typeof t === "string" &&
		Object.hasOwn(TO_FRAME, t) &&
		TO_FRAME[t as ToFrame["t"]](read.message)
		? { ok: true, message: read.message as unknown as ToFrame }
		: { ok: false, bad: "bad_shape" };
}

/** The page's words as they go out. Throws on a message the frame would not take. */
export function writeToFrame(message: ToFrame): string {
	const text = JSON.stringify(message);
	const read = readToFrame(text);
	if (!read.ok) throw new FrameMessageError(read.bad, message.t);
	return text;
}

export class FrameMessageError extends Error {
	override readonly name = "FrameMessageError";
	constructor(
		readonly bad: BadMessage,
		kind: string,
	) {
		super(`the page made a "${kind}" message a frame would not take: ${bad}`);
	}
}

/**
 * Counts messages: `take()` is false once more came than `perSecond` allows for in the long run and
 * `burst` at once. The page counts them when it reads them, and may read those of a while together.
 */
export function rateLimit(
	{ perSecond, burst }: { perSecond: number; burst: number },
	now: () => number,
): { take(): boolean } {
	let left = burst;
	let last = now();
	return {
		take() {
			const at = now();
			left = Math.min(burst, left + ((at - last) / 1_000) * perSecond);
			last = at;
			if (left < 1) return false;
			left -= 1;
			return true;
		},
	};
}

/** The height the page gives a part, whatever the frame asks for; the rest scrolls inside. */
export const clampHeight = (px: number): number =>
	Math.min(
		FRAME_LIMITS.height.max,
		Math.max(FRAME_LIMITS.height.min, Math.ceil(px)),
	);
