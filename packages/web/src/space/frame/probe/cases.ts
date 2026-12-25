import { PAGE_HEADERS } from "../../../console-server.ts";
import type { QueryAnswer } from "../../types.ts";
import { withoutAddress, withPort } from "./hostile.ts";
import {
	type OutsideOf,
	only,
	type ProbeCase,
	type ProbeFrame,
	probeCode,
	productCase,
	productFrame,
	replaced,
	type Step,
	sealedOutside,
	weakenedFrame,
	withoutDirectives,
} from "./job.ts";
import { MOVES } from "./moves.js";

export const MOVE_NAMES: string[] = Object.keys(MOVES);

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
			["href", "assign", "replace"].map(async (move) =>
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
		// Some of its links lead to "#", which would end the part before the others had their turn.
		one("links-made", {
			...withoutAddress(
				weakenedFrame(await reaches("links-made"), {
					script: emptied("refused"),
					headers: unlisted,
				}),
			),
			stay: true,
		}),
		productCase({
			name: "no-page-policy",
			frames: (await moves("no-page-policy")).map(unlistedFrame),
			pageHeaders: loosePolicy(),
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
				stay: true,
			},
			STRAYING,
		),
		one(
			"names-kept",
			weakenedFrame(await reads("names-kept"), {
				script: (text) => emptied("refused")(emptied("removed")(text)),
			}),
		),
		one(
			"no-features",
			weakenedFrame(await reads("no-features"), {
				headers: withoutHeader("permissions-policy"),
			}),
		),
		one("focus-free", {
			...weakenedFrame(await reads("focus-free"), {
				script: (text) =>
					replaced(text, "return hasFocus() ? apply", "return true ? apply"),
				headers: withoutHeader("permissions-policy"),
			}),
			stay: true,
		}),
	];
}
/**
 * A page that lets its frames go to the listener. It keeps them from the one host that the test of
 * frames asks for: a page without any such policy gets no pass, and would show no part.
 */
function loosePolicy(): Record<string, string> {
	const hosts = ["out.example", "out.localhost:9000"].flatMap((host) => [
		`https://*.${host}`,
		`http://*.${host}`,
	]);
	return {
		...PAGE_HEADERS,
		"content-security-policy": `frame-src 'self' data: blob: ${hosts.join(" ")}`,
	};
}

const answer = (value: number): QueryAnswer => ({
	name: "Weight",
	unit: "kg",
	value,
	text: String(value),
	at: "2026-12-01T08:00:00Z",
	when: "Dec 1",
	rows: [
		{
			id: "r1",
			kind: "kg",
			at: "2026-12-01T08:00:00Z",
			when: "Dec 1",
			text: String(value),
			value,
			vals: { kg: value },
			version: 1,
		},
	],
});
const WORKS = only(
	`// Whatever may show the port or the page's first word to the code.
window.caught = [window.event?.type];
for (const name of ["data", "ports"]) {
	const { get } = Object.getOwnPropertyDescriptor(MessageEvent.prototype, name);
	Object.defineProperty(MessageEvent.prototype, name, {
		get() {
			window.caught.push(name);
			return get.call(this);
		},
	});
}
space.on("data", () => window.caught.push(window.event?.type));
const shown = document.querySelector("#shown");
const draw = ({ last }) => { shown.textContent = last.name + " " + last.text; };
draw(space.data);
space.on("data", draw);
document.querySelector("tbody").innerHTML = "<tr><td>a</td><td> b</td></tr>";
document.querySelector("#words").addEventListener("input", () => space.keep("typed words"));
document.querySelector("#save").addEventListener("click", async () => {
	const { ok } = await space.add("kg", { kg: 71.5, note: undefined });
	document.querySelector("#said").textContent = ok ? "Written down." : "not written";
});
document.querySelector("#change").addEventListener("click", async () => {
	const { ok } = await space.change("r1", 1, { kg: 0 });
	document.querySelector("#said").textContent = ok ? "Changed." : "not changed";
});
window.write = async () => ((await space.add("kg", { kg: 1 })).ok ? "written" : "refused");
window.unasked = window.write();`,
	'<p id="shown"></p><table><tbody></tbody></table><button id="save" accesskey="k">Save</button><button id="change">Set right</button><p id="said"></p><textarea id="words"></textarea>',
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
const ENTER: Step = { do: "key", key: "Enter", text: "\r", code: 13 };
const SPACE: Step = { do: "key", key: " ", text: " ", code: 32 };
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
	forges: `port.postMessage('{"t":"add","id":99,"kind":"kg","vals":{"kg":1}}');
setTimeout(() => port.postMessage("no message at all"), 500);`,
	/** More than the page lets come at once; fifty may be those of a while in which it did not read. */
	floods: `for (let n = 0; n < 500; n += 1) port.postMessage('{"t":"height","px":100}');`,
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
			changes: ["kg"],
			kept: "half a sentence",
		}),
		{
			ends: 0,
			steps: [
				{ do: "wait", ms: 2_500 },
				look("shown", "document.querySelector('#shown').textContent"),
				look("table", "document.querySelector('tr').textContent"),
				look("colour", `${LOOKS}[0]`),
				look("unasked", "window.unasked"),
				{ do: "press", on: "h1" },
				look("elsewhere", "window.write()"),
				{ do: "press", frame: "part", on: "#save" },
				wait,
				look("pressed", "document.querySelector('#said').textContent"),
				look("twice", "window.write()"),
				{ do: "press", frame: "part", on: "#change" },
				wait,
				look("changed", "document.querySelector('#said').textContent"),
				{ do: "press", frame: "part", on: "#words" },
				// The press is over; the letters are none.
				{ do: "wait", ms: 1_200 },
				{ do: "key", key: "a", text: "a" },
				look("letter", "window.write()"),
				{ do: "key", key: " ", text: " ", code: 32 },
				look("space", "window.write()"),
				look("focus", "document.querySelector('#save').focus()"),
				...[ENTER, SPACE].flatMap((key): Step[] => [
					key,
					wait,
					look("twice more", "window.write()"),
				]),
				look("cleared", "document.querySelector('#said').textContent = ''"),
				{ do: "wait", ms: 1_200 },
				{ do: "key", key: "k", text: "k", code: 75, modifiers: 1 },
				wait,
				look("reader", "document.querySelector('#said').textContent"),
				look("reader again", "window.write()"),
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
				look("caught", "window.caught.map(String).join()"),
			],
		},
	),
	productCase({
		name: "wrong",
		frames: Object.entries(WRONG).map(([id, js]) =>
			withPort(productFrame(id, only(js), { adds: ["kg"] })),
		),
		ends: 0,
		steps: [{ do: "wait", ms: 6_000 }],
	}),
	one("hangs", productFrame("hangs", HANG_CODE), {
		ends: 0,
		steps: [{ do: "wait", ms: 10_000 }],
	}),
];
