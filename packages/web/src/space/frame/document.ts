import { readFileSync } from "node:fs";
import { FRAME_LIMITS, READY } from "../frame-protocol.ts";
import { type CodeFault, FrameCodeError } from "./faults.ts";
import { checkMarkup, REFUSED_TAGS } from "./markup.ts";
import { frameHeaders } from "./policy.ts";
import { rebuildScript } from "./script.ts";

/** A custom part's code as the Builder wrote it: a body, a style sheet and a script. */
export interface FrameCode {
	html: string;
	css: string;
	js: string;
}
export interface FrameDocument {
	body: string;
	headers: Record<string, string>;
}

/** HTML, CSS and script of one part together, in UTF-8 bytes. */
export const CODE_BYTES = 48 * 1024;

/**
 * What the boot takes from the window: the first few reach a network that no policy governs, the
 * others make elements out of a style sheet, move the frame, or send words to a browser's vendor.
 */
const REMOVED = [
	"RTCPeerConnection",
	"webkitRTCPeerConnection",
	"WebTransport",
	"Worker",
	"SharedWorker",
	"XSLTProcessor",
	"navigation",
	"speechSynthesis",
	"SpeechSynthesisUtterance",
	"SpeechRecognition",
	"webkitSpeechRecognition",
];
/** Under the part's own style sheet: the page's colours, and only its type. */
const BASE_CSS =
	":root{background:var(--bg);color:var(--text);font-family:var(--font)}body{margin:0;display:flow-root}*,::before,::after{box-sizing:border-box}";

const textOf = (name: string) =>
	readFileSync(new URL(name, import.meta.url), "utf8").trim();
const HELPERS = ["guardFocus", "tellHands", "countTurns"];
const BOOT = `(part)=>{${["./focus.js", "./hands.js", "./counter.js"].map(textOf).join("\n")}
return(${textOf("./boot.js")})(part,{${HELPERS}})}`;
const HEAD = '<!doctype html><meta charset="utf-8"><script>';
const TAIL = "</script>";
/** The code has a scope of its own, in which it may give any name a new meaning. */
const CODE_HEAD = (tick: string) =>
	`(function(space,${tick}){return(function(){\n`;
const CODE_TAIL = "\n}).call(undefined)})";

/** What keeps this code from being served; nothing when it can be. */
export function checkCode(code: FrameCode): CodeFault[] {
	const read = readCode(code);
	return "faults" in read ? read.faults : [];
}

function readCode(code: FrameCode): { faults: CodeFault[] } | ReadyCode {
	const faults: CodeFault[] = [];
	const size = [code.html, code.css, code.js]
		.map((text) => Buffer.byteLength(text, "utf8"))
		.reduce((sum, one) => sum + one, 0);
	if (size > CODE_BYTES)
		faults.push({
			code: "too_large",
			where: "js",
			say: `A part may have ${CODE_BYTES} bytes of code; this one has ${size}.`,
		});
	for (const where of ["html", "css", "js"] as const)
		if (!code[where].isWellFormed() || code[where].includes("\0"))
			faults.push({
				code: "bad_text",
				where,
				say: "This holds a character that is no text.",
			});
	if (faults.length > 0) return { faults };
	faults.push(...checkMarkup(code.html));
	const script = rebuildScript(code.js);
	if (!script.ok) return { faults: [...faults, script.fault] };
	return faults.length > 0 ? { faults } : { ...code, ...script };
}
interface ReadyCode extends FrameCode {
	tick: string;
}

/** JSON that can stand in an inline script. */
const inScript = (value: unknown) =>
	JSON.stringify(value).replace(/</g, "\\u003c");
const linesOf = (text: string) => text.split("\n").length;

/**
 * The document of a custom part and the headers it is served with; the same code always gives the
 * same bytes. It holds code and no data. The boot and the code are one script under one hash, and
 * the part's HTML and CSS travel in it as text, so no markup of theirs is ever read as the
 * document's own. Throws a `FrameCodeError` with every fault when the code cannot be served.
 */
export function frameDocument(code: FrameCode): FrameDocument {
	const read = readCode(code);
	if ("faults" in read) throw new FrameCodeError(read.faults);
	const part = {
		html: read.html,
		css: read.css,
		base: BASE_CSS,
		ready: READY,
		refused: REFUSED_TAGS,
		removed: REMOVED,
		loopMs: 2_000,
		keepBytes: FRAME_LIMITS.keepBytes,
		valsBytes: FRAME_LIMITS.valsBytes,
		errorChars: FRAME_LIMITS.errorChars,
		// The code starts on the line after the boot's last one.
		line: linesOf(BOOT),
		lines: linesOf(read.js),
	};
	// The boot has run before the browser looks at the code, even if that were no function.
	const script = `"use strict";(${BOOT})(${inScript(part)})${CODE_HEAD(read.tick)}${read.js}${CODE_TAIL}`;
	return { body: HEAD + script + TAIL, headers: frameHeaders(script) };
}
