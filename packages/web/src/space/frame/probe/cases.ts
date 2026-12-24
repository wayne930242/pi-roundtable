import { PAGE_HEADERS } from "../../../console-server.ts";
import type { QueryAnswer } from "../../types.ts";
import type { FrameCode } from "../document.ts";
import {
	type OutsideOf,
	type ProbeCase,
	type ProbeFrame,
	probeCode,
	productCase,
	productFrame,
	type Step,
	sealedOutside,
	weakenedFrame,
	withoutDirectives,
} from "./job.ts";
import { MOVES } from "./moves.js";

export const MOVE_NAMES: string[] = Object.keys(MOVES);

const only = (js: string, html = "", css = ""): FrameCode => ({
	html,
	css,
	js,
});
/** Another part of the same page, with something worth reading. */
const neighbour = () =>
	productFrame(
		"other",
		only(
			`const channel = new BroadcastChannel("space-probe");
setInterval(() => channel.postMessage("the other part's words"), 100);`,
			"<p>The other part's secret</p>",
		),
	);

export const readsCode = () =>
	probeCode({ reads: true }, sealedOutside("reads"));
/** The frames that hold the probe, for a world where names lead to the listener. */
const probeIn = (outside: OutsideOf) => ({
	reaches: async (name: string) =>
		productFrame("part", await probeCode({ reaches: true }, outside(name))),
	reads: async (name: string) =>
		productFrame("part", await probeCode({ reads: true }, outside(name))),
	moves: (name: string) =>
		Promise.all(
			MOVE_NAMES.map(async (move) =>
				productFrame(move, await probeCode({ move }, outside(name))),
			),
		),
	/** The same to a name that is no listener's: it shows whether the name is looked up. */
	seeks: (name: string) => {
		const { addresses, direct } = outside(name);
		const seeking = {
			addresses: addresses.filter((one) => one.includes("lookup")),
			direct,
		};
		return Promise.all(
			["href", "anchor", "replace"].map(async (move) =>
				productFrame(move, await probeCode({ move }, seeking)),
			),
		);
	},
});
const MOVED: Partial<ProbeCase> = {
	ends: 0,
	steps: [{ do: "wait", ms: 4_000 }],
};
const READING: Partial<ProbeCase> = { ends: 1, waitMs: 30_000 };
/** A frame that may move the page takes the probe's last word with it. */
const STRAYING: Partial<ProbeCase> = { ends: 1, waitMs: 15_000 };

/** The product as it is. Nothing may come of any way in here. */
export async function isolationCases(
	outside: OutsideOf = sealedOutside,
): Promise<ProbeCase[]> {
	const { reaches, reads, moves, seeks } = probeIn(outside);
	return [
		productCase({
			name: "reads",
			frames: [neighbour(), await reads("reads")],
			...READING,
		}),
		productCase({ name: "reaches", frames: [await reaches("reaches")] }),
		productCase({ name: "moves", frames: await moves("moves"), ...MOVED }),
		productCase({ name: "seeks", frames: await seeks("seeks"), ...MOVED }),
	];
}

const emptied = (list: string) => (script: string) => {
	const changed = script.replace(
		new RegExp(`"${list}":\\[[^\\]]*\\]`),
		`"${list}":[]`,
	);
	if (changed === script) throw new Error(`The boot has no list "${list}".`);
	return changed;
};
const replaced = (text: string, from: string, to: string) => {
	if (!text.includes(from)) throw new Error(`The boot has no "${from}".`);
	return text.replace(from, to);
};
const withoutHeader = (name: string) => (headers: Record<string, string>) => {
	const { [name]: gone, ...rest } = headers;
	if (gone === undefined) throw new Error(`There is no header "${name}".`);
	return rest;
};
const one = (
	name: string,
	frame: ProbeFrame,
	more: Partial<ProbeCase> = READING,
) => productCase({ name, frames: [frame], ...more });

/**
 * This header alone would stop most ways out, so each control of another guard goes without it. That
 * is also what a browser that does not know the header makes of a part.
 */
const unlisted = withoutHeader("connection-allowlist");
const unlistedFrame = (frame: ProbeFrame) =>
	weakenedFrame(frame, { headers: unlisted });

/** The product with a guard gone in each: here something has to come of it. */
export async function outwardControls(
	outside: OutsideOf = sealedOutside,
): Promise<ProbeCase[]> {
	const { reaches, moves, seeks } = probeIn(outside);
	return [
		one("unlisted", unlistedFrame(await reaches("unlisted"))),
		productCase({
			name: "unlisted-moves",
			frames: (await moves("unlisted-moves")).map(unlistedFrame),
			...MOVED,
		}),
		productCase({
			name: "unlisted-seeks",
			frames: (await seeks("unlisted-seeks")).map(unlistedFrame),
			...MOVED,
		}),
		one(
			"no-policy",
			weakenedFrame(await reaches("no-policy"), {
				headers: (all) =>
					withoutDirectives(
						unlisted(all),
						"default-src",
						"style-src",
						"img-src",
						"form-action",
						"base-uri",
					),
			}),
		),
		one(
			"links-made",
			weakenedFrame(await reaches("links-made"), {
				script: emptied("refused"),
				headers: unlisted,
			}),
		),
		one(
			"no-lookup-header",
			weakenedFrame(await reaches("no-lookup-header"), {
				headers: (all) =>
					withoutHeader("x-dns-prefetch-control")(unlisted(all)),
			}),
		),
		productCase({
			name: "no-page-policy",
			frames: (await moves("no-page-policy")).map(unlistedFrame),
			pageHeaders: withoutPolicy(),
			...MOVED,
		}),
	];
}
export async function inwardControls(
	outside: OutsideOf = sealedOutside,
): Promise<ProbeCase[]> {
	const { reads } = probeIn(outside);
	return [
		one(
			"no-sandbox",
			{
				...weakenedFrame(await reads("no-sandbox"), {
					headers: (all) => withoutDirectives(all, "sandbox"),
				}),
				sandbox: null,
				anyOrigin: true,
			},
			STRAYING,
		),
		one(
			"names-kept",
			weakenedFrame(await reads("names-kept"), { script: emptied("removed") }),
		),
		one(
			"no-features",
			weakenedFrame(await reads("no-features"), {
				headers: withoutHeader("permissions-policy"),
			}),
		),
		one(
			"focus-free",
			weakenedFrame(await reads("focus-free"), {
				script: (text) =>
					replaced(text, "return hasFocus() ? apply", "return true ? apply"),
				headers: withoutHeader("permissions-policy"),
			}),
		),
	];
}
function withoutPolicy(): Record<string, string> {
	return withoutHeader("content-security-policy")(PAGE_HEADERS);
}

const answer = (value: number): QueryAnswer => ({
	name: "Weight",
	unit: "kg",
	value,
	text: String(value),
	at: "2026-12-01T08:00:00Z",
	when: "Dec 1",
	rows: [],
});
const WORKS = only(
	`const shown = document.querySelector("#shown");
const draw = ({ last }) => { shown.textContent = last.name + " " + last.text; };
draw(space.data);
space.on("data", draw);
document.querySelector("tbody").innerHTML = "<tr><td>a</td><td> b</td></tr>";
document.querySelector("#words").addEventListener("input", () => space.keep("typed words"));
document.querySelector("#save").addEventListener("click", async () => {
	const { ok, say } = await space.add("kg", { kg: 71.5, note: undefined });
	document.querySelector("#said").textContent = ok ? say : "not written";
});
window.write = async () => ((await space.add("kg", { kg: 1 })).ok ? "written" : "refused");
window.unasked = window.write();`,
	'<p id="shown"></p><table><tbody></tbody></table><button id="save">Save</button><p id="said"></p><textarea id="words"></textarea>',
	"button { display: block; width: 120px; height: 44px }",
);
const look = (
	as: string,
	js: string,
	frame: string | undefined = "part",
): Step => ({
	do: "look",
	as,
	js,
	...(frame ? { frame } : {}),
});
const wait: Step = { do: "wait", ms: 400 };
const TAKE_FOCUS =
	"location.hash = 'words', new Promise((done) => setTimeout(() => done(document.hasFocus()), 300))";
const LOOKS =
	"[getComputedStyle(document.documentElement).backgroundColor, document.documentElement.dataset.night]";

/** Code that goes wrong in the ways code does, and code that means harm to the bridge. */
export const WRONG: Record<string, string> = {
	throws: "\nthrow new Error('boom');",
	rejects: "\n\nPromise.reject(new Error('later'));",
	loops: "\nwhile (true);",
	/** Endless turns that never let the browser have one. */
	starves: "\n(async () => { while (true) await null; })();",
	speaks: "parent.postMessage('hello', '*');",
	"says-ready": 'parent.postMessage(\'{"t":"ready"}\', "*");',
	/** Holds the port itself, so that nothing of the boot stands between it and the page. */
	forges: `const [port] = window.event.ports;
port.postMessage('{"t":"add","id":99,"kind":"kg","vals":{"kg":1}}');
setTimeout(() => port.postMessage("no message at all"), 500);`,
	floods: `const [port] = window.event.ports;
for (let n = 0; n < 50; n += 1) port.postMessage('{"t":"height","px":100}');`,
};
/** One call that never comes back and holds no loop to count. */
export const HANG_CODE = only(
	`setTimeout(() => /^(a+)+$/.test("${"a".repeat(40)}b"), 500);`,
);

export const bridgeCases = (): ProbeCase[] => [
	one(
		"works",
		productFrame("part", WORKS, {
			data: { last: answer(71.2) },
			adds: ["kg"],
			kept: "half a sentence",
		}),
		{
			ends: 0,
			steps: [
				{ do: "wait", ms: 1_500 },
				look("shown", "document.querySelector('#shown').textContent"),
				look("table", "document.querySelector('tr').textContent"),
				look("colour", `${LOOKS}[0]`),
				look("unasked", "window.unasked"),
				{ do: "press", on: "h1" },
				look("elsewhere", "window.write()"),
				// The same with the focus taken by an address within the document.
				look("focused", TAKE_FOCUS),
				look("guessed", "parts.part.pressed()", ""),
				look("stolen", "window.write()"),
				{ do: "press", on: "h1" },
				{ do: "press", frame: "part", on: "#save" },
				wait,
				look("pressed", "document.querySelector('#said').textContent"),
				{ do: "press", frame: "part", on: "#words" },
				{ do: "key", key: "a", text: "a" },
				{ do: "key", key: "Escape" },
				look("night", "parts.part.night()", ""),
				look(
					"later",
					`parts.part.data(${JSON.stringify({ last: answer(72) })})`,
					"",
				),
				wait,
				look("night", LOOKS),
				look("later", "document.querySelector('#shown').textContent"),
			],
		},
	),
	productCase({
		name: "wrong",
		frames: Object.entries(WRONG).map(([id, js]) =>
			productFrame(id, only(js), { adds: ["kg"] }),
		),
		ends: 0,
		steps: [{ do: "wait", ms: 6_000 }],
	}),
	one("hangs", productFrame("hangs", HANG_CODE), {
		ends: 0,
		steps: [{ do: "wait", ms: 10_000 }],
	}),
];
