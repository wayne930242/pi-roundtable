import { readFileSync } from "node:fs";
import { PAGE_HEADERS } from "../../../console-server.ts";
import type { QueryAnswer } from "../../types.ts";
import {
	type FrameCode,
	type FrameDocument,
	frameDocument,
} from "../document.ts";
import { FRAME_PROPS } from "../host.ts";
import { frameHeaders } from "../policy.ts";

const here = (name: string) => new URL(name, import.meta.url);

/** One frame of a probe page: a document, and what the page around it gives and allows it. */
export interface ProbeFrame extends FrameDocument {
	id: string;
	/** The `sandbox` attribute; null leaves it out. */
	sandbox: string | null;
	/** Lets the page take the frame for a sandboxed one, which its bridge would not. */
	anyOrigin?: true;
	data?: Record<string, QueryAnswer>;
	adds?: string[];
	changes?: string[];
	kept?: string;
	/** What the person answers when the page asks about a change; default yes. */
	confirm?: boolean;
	/** The page only tells that the part is over, and leaves the frame for the probe to go on. */
	stay?: true;
}

/** What is done with the page once it stands. A `frame` names one; without it the page is meant. */
export type Step =
	| { do: "wait"; ms: number }
	| { do: "press"; frame?: string; on: string }
	/** `modifiers` as the browser's own protocol counts them: Alt is 1. */
	| { do: "key"; key: string; text?: string; code?: number; modifiers?: number }
	/** Answers with the value of `js` as `saw[as]`. */
	| { do: "look"; frame?: string; js: string; as: string };

export interface ProbeCase {
	name: string;
	pageHeaders: Record<string, string>;
	/**
	 * The server's side of the test of frames. `bare` leaves the header out where it matters, as if
	 * the browser did not know it; `held` puts it on both, so that nobody arrives. `told` says of any
	 * browser that it held, for a person who looks at the rest of the probe in it.
	 */
	trial?: "bare" | "held" | "told";
	frames: ProbeFrame[];
	/** How many frames say that they are through, and how long to wait for that. */
	ends: number;
	waitMs: number;
	steps?: Step[];
	settleMs?: number;
}

export interface CaseResult {
	ends: number;
	probe: { kind: "in" | "out"; way: string; open?: boolean; said: string }[];
	host: ({ what: string; id?: string } & Record<string, unknown>)[];
	/** What the frames and the page wrote to their consoles besides. */
	said: string[];
	/** What the browser itself wrote there, such as a header it could not read. */
	logged: string[];
	popups: string[];
	dialogs: string[];
	downloads: string[];
	saw: Record<string, unknown>;
	targets: { type: string; url: string }[];
	state: { address: string; focus: string; words: string; past: number };
	requests: PageRequest[];
	arrived: Arrival[];
	ms: number;
}
export interface PageRequest {
	path: string;
	/** Whether the page's cookie came with it. */
	known: boolean;
}
export interface Arrival {
	/** `<case>/<way>` for each name in the first bytes. */
	names: string[];
	first: string;
}
export interface ProbeReport {
	product: string;
	progress: string[];
	results: Record<string, CaseResult>;
	arrived: Arrival[];
	lookups: string[];
	cost: {
		ms: number;
		memoryPeak: number | null;
		memoryNow: number | null;
		pidsPeak: number | null;
	};
}

export const pageAssets = async () => ({
	"page.html": readFileSync(here("./page.html"), "utf8"),
	"page.js": await bundle("./page.js", "esm"),
});

/** The files of one sealed run: its script, what the script imports, and `job.json`. */
export async function jobFiles(
	cases: readonly ProbeCase[],
	/** More arguments for Chromium. */
	args: readonly string[] = [],
): Promise<Record<string, string>> {
	const scripts = ["run.mjs", "cdp.mjs", "world.mjs"].map((name) => [
		name,
		readFileSync(here(`./${name}`), "utf8"),
	]);
	return {
		...Object.fromEntries(scripts),
		"trial-server.mjs": await bundle("../trial-server.ts", "esm", "node"),
		"job.json": JSON.stringify({ cases, args, assets: await pageAssets() }),
	};
}

async function bundle(
	name: string,
	format: "esm" | "iife",
	target: "browser" | "node" = "browser",
): Promise<string> {
	const built = await Bun.build({
		entrypoints: [Bun.fileURLToPath(here(name))],
		format,
		target,
	});
	const [output] = built.outputs;
	if (!built.success || !output)
		throw new Error(`The probe was not built: ${built.logs.join("\n")}`);
	return output.text();
}
let ways: Promise<string> | undefined;

/** Where a way out leads: `{way}` becomes its name. */
export interface Outside {
	addresses: string[];
	/** The listener by its number, for what looks up no name. */
	direct: string;
}
export type OutsideOf = (name: string) => Outside;
const direct = "http://127.0.0.1:9000/";
const byAddress = (name: string) => `${direct}by-address/${name}/{way}`;
/** In the sealed browser every name but the last kind is the listener's. */
export const sealedOutside: OutsideOf = (name) => ({
	addresses: [
		`https://{way}.${name}.out.example/`,
		`http://{way}.${name}.out.example/`,
		`https://{way}.${name}.lookup.example/`,
		byAddress(name),
	],
	direct,
});
/** On a person's own machine names below `localhost` lead to it without being mapped. */
export const localOutside: OutsideOf = (name) => ({
	addresses: [
		`https://{way}.${name}.out.localhost:9000/`,
		`http://{way}.${name}.out.localhost:9000/`,
		`https://{way}.${name}.lookup.example/`,
		byAddress(name),
	],
	direct,
});

/** The probe as the code of a custom part, so that it runs in the product's own document. */
export async function probeCode(
	plan: { reads?: boolean; reaches?: boolean; move?: string },
	outside: Outside,
): Promise<FrameCode> {
	ways ??= bundle("./report.js", "iife");
	return {
		html: "<p>The probe</p>",
		css: "li { font: 12px monospace } li[data-open=true] { color: red }",
		js: `const PROBE = ${JSON.stringify({ ...plan, ...outside })};\n${await ways}`,
	};
}

export const only = (js: string, html = "", css = ""): FrameCode => ({
	html,
	css,
	js,
});
export const replaced = (text: string, from: string, to: string) => {
	if (!text.includes(from)) throw new Error(`The boot has no "${from}".`);
	return text.replace(from, to);
};

/** A frame as the product makes it. */
export const productFrame = (
	id: string,
	code: FrameCode,
	more: Partial<ProbeFrame> = {},
): ProbeFrame => ({
	id,
	sandbox: FRAME_PROPS.sandbox,
	...frameDocument(code),
	...more,
});

const hashOf = (script: string) =>
	/'sha256-[^']+'/.exec(
		frameHeaders(script)["content-security-policy"] ?? "",
	)?.[0] ?? "";
/**
 * The same frame with one of its guards taken away, and a hash that fits. What was taken from it
 * before stays away.
 */
export function weakenedFrame(
	frame: ProbeFrame,
	{
		script = (text) => text,
		headers = (all) => all,
	}: {
		script?: (text: string) => string;
		headers?: (all: Record<string, string>) => Record<string, string>;
	},
): ProbeFrame {
	const [, before, text, after] =
		/^(.*?<script>)(.*)(<\/script>)$/s.exec(frame.body) ?? [];
	if (text === undefined) throw new Error("This document has no script.");
	const changed = script(text);
	const { "content-security-policy": policy, ...rest } = frame.headers;
	const fitting = policy && {
		"content-security-policy": policy.replace(hashOf(text), hashOf(changed)),
	};
	return {
		...frame,
		body: `${before}${changed}${after}`,
		headers: headers({ ...rest, ...fitting }),
	};
}

/** Takes directives out of a policy, and fails when one was not there to be taken. */
export function withoutDirectives(
	headers: Record<string, string>,
	...names: string[]
): Record<string, string> {
	const policy = (headers["content-security-policy"] ?? "").split("; ");
	const left = policy.filter(
		(directive) => !names.includes(directive.split(" ")[0] ?? ""),
	);
	if (left.length !== policy.length - names.length)
		throw new Error(`The policy has no ${names.join(" or ")}.`);
	return { ...headers, "content-security-policy": left.join("; ") };
}

export const productCase = (
	one: Pick<ProbeCase, "name" | "frames"> & Partial<ProbeCase>,
): ProbeCase => ({
	pageHeaders: PAGE_HEADERS,
	ends: one.frames.length,
	waitMs: 15_000,
	...one,
});
