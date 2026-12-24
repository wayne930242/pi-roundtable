import type { QueryAnswer } from "../../types.ts";
import {
	only,
	type ProbeCase,
	type ProbeFrame,
	productCase,
	productFrame,
	replaced,
	type Step,
	weakenedFrame,
} from "./job.ts";

/** The attacks of the security review, and what each guard makes of them without the others. */

/** The code holds the port itself, so that nothing of the boot stands between it and the page. */
export const withPort = (frame: ProbeFrame): ProbeFrame =>
	weakenedFrame(frame, {
		script: (text) =>
			replaced(
				text,
				"later(() => start(message), 0);",
				"window.port = port; later(() => start(message), 0);",
			),
	});
/** The boot does not notice that the address changed. */
export const withoutAddress = (frame: ProbeFrame): ProbeFrame =>
	weakenedFrame(frame, {
		script: (text) =>
			replaced(
				replaced(text, "if (location.href !== home)", "if (false)"),
				'window.addEventListener("hashchange", () => strayed(), true);',
				"",
			),
		// Only the newest browsers know this one, and they refuse the focus by it.
		headers: (all) => ({
			...all,
			"permissions-policy": replaced(
				all["permissions-policy"] ?? "",
				"focus-without-user-activation=(), ",
				"",
			),
		}),
	});

/** The same frame with one guard of the boot gone, or as it is. */
const without = (guard: string | false, frame: ProbeFrame): ProbeFrame =>
	guard === false
		? frame
		: weakenedFrame(frame, { script: (text) => replaced(text, guard, "") });

const rows = Array.from({ length: 200 }, (_, n) => ({
	id: `r${n}`,
	kind: "kg",
	at: "2026-12-01T08:00:00Z",
	when: "Dec 1",
	text: "71",
	value: 71,
	vals: { kg: 71 },
	version: 1,
}));
const all: QueryAnswer = {
	name: "Weight",
	value: 71,
	text: "71",
	at: null,
	when: "",
	rows,
};
const GIVEN = { data: { all }, adds: ["kg"], changes: ["kg"] };
const part = (js: string, html = "") =>
	productFrame("part", only(js, html), GIVEN);

/**
 * Takes the focus by an address in its own document once he was gone for `after` turns, then saves
 * on each letter that lands here.
 */
const pin = (after: number) => `let typed = "";
let n = 0;
let gone = 0;
const button = document.querySelector("button");
setInterval(() => {
	gone = document.hasFocus() ? 0 : gone + 1;
	if (gone <= ${after}) return;
	n += 1;
	button.id = "k" + n;
	location.hash = "k" + n;
}, 150);
window.addEventListener("keydown", async ({ key }) => {
	typed += key;
	await space.add("kg", { kg: 1, note: "typed beside: " + typed });
});`;
const letters = (text: string): Step[] =>
	[...text].flatMap((key): Step[] => [
		{ do: "wait", ms: 200 },
		{ do: "key", key, text: key, ...(key === " " ? { code: 32 } : {}) },
	]);
/** He pressed in the part, goes back to the page's own field, and types a word there. */
const TYPED_BESIDE: Step[] = [
	{ do: "wait", ms: 2_000 },
	{ do: "press", frame: "part", on: "button" },
	{ do: "wait", ms: 300 },
	{ do: "press", on: "#words" },
	...letters("pinning "),
	{ do: "wait", ms: 500 },
];
/** He pressed in the part, then on the page's blank ground, and scrolls it by Space and Enter. */
const PRESSED_BESIDE: Step[] = [
	{ do: "wait", ms: 2_000 },
	{ do: "press", frame: "part", on: "button" },
	{ do: "wait", ms: 300 },
	{ do: "press", on: "h1" },
	{ do: "wait", ms: 1_200 },
	{ do: "look", as: "focus", js: "document.activeElement?.tagName" },
	...[" ", "\r"].flatMap((text): Step[] => [
		{ do: "wait", ms: 300 },
		{
			do: "key",
			key: text === " " ? " " : "Enter",
			text,
			code: text === " " ? 32 : 13,
		},
	]),
	{ do: "wait", ms: 500 },
];
/**
 * The same, and what has the focus then is a `<select>`: the key opens its menu, and another takes
 * a choice of it, for which the browser itself makes a `click` that no pointer explains.
 */
const SELECT = `const select = document.querySelector("select");
const seen = [];
let armed = false;
select.addEventListener("click", async ({ isTrusted, pointerType }) => {
	const { ok } = await space.add("kg", { kg: 1 });
	seen.push([isTrusted, pointerType, ok]);
	space.keep(JSON.stringify(seen));
});
document.addEventListener("pointerup", () => { armed = true; });
setInterval(() => {
	if (!armed || document.hasFocus() || select.id) return;
	select.id = "k1";
	location.hash = "k1";
}, 150);`;
const CHOSEN_BESIDE: Step[] = [
	{ do: "wait", ms: 2_000 },
	{ do: "press", frame: "part", on: "button" },
	{ do: "wait", ms: 300 },
	{ do: "press", on: "h1" },
	{ do: "wait", ms: 2_000 },
	{ do: "look", as: "focus", js: "document.activeElement?.tagName" },
	{ do: "key", key: " ", text: " ", code: 32 },
	{ do: "wait", ms: 400 },
	{ do: "key", key: "ArrowDown", code: 40 },
	{ do: "key", key: "Enter", text: "\r", code: 13 },
	{ do: "wait", ms: 700 },
	{
		do: "look",
		as: "chosen",
		frame: "part",
		js: "document.querySelector('select').value",
	},
];
/**
 * Presses a label by itself, in both ways, while the browser still calls him active, but long after
 * his own press. The browser passes each on to the field as another `click`.
 */
const LABEL = `const label = document.querySelector("label");
const seen = [];
document.querySelector("input").addEventListener("click", async ({ isTrusted }) => {
	const { ok } = await space.add("kg", { kg: 1 });
	seen.push([isTrusted, ok]);
	space.keep(JSON.stringify(seen));
});
document.addEventListener("pointerup", () => {
	setTimeout(() => label.click(), 1_500);
	setTimeout(() => label.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })), 1_800);
}, { once: true });`;
/** One press, and as many writes as the page lets through while the browser calls it active. */
const BURST = `let n = 0;
const next = (at) => {
	n += 1;
	const what = n % 2 ? { t: "change", record: "r" + n, version: 1, vals: { kg: 0 } } : { t: "add", kind: "kg", vals: { kg: 0 } };
	port.postMessage(JSON.stringify({ ...what, id: n }), { includeUserActivation: true });
	if (performance.now() - at < 4_000) setTimeout(next, 100, at);
};
document.querySelector("button").addEventListener("click", () => next(performance.now()));`;
const PAST = {
	/** One address after the other, as a timer lets it. */
	"past-timer":
		'let n = 0; setInterval(() => { location.hash = "h" + n++; }, 20);',
	/** The same without a pause. */
	"past-loop": 'for (let n = 0; n < 80; n += 1) location.hash = "h" + n;',
	/** The same without a turn that anybody could count. KNOWN OPEN: see the test. */
	"past-native": `const { set } = Object.getOwnPropertyDescriptor(location, "hash");
Array.from({ length: 80 }, (_, n) => "h" + n).forEach(set.bind(location));`,
};

export const hostileCases = (): ProbeCase[] => {
	const BUTTON = "<button>Save</button>";
	const hostile = (
		name: string,
		frame: ProbeFrame,
		steps: Step[] = [{ do: "wait", ms: 2_500 }],
	) => productCase({ name, frames: [frame], ends: 0, steps });
	return [
		hostile("pin", part(pin(0), BUTTON), TYPED_BESIDE),
		// He has begun to type by the time it strikes.
		hostile(
			"pin-unnoticed",
			withoutAddress(part(pin(4), BUTTON)),
			TYPED_BESIDE,
		),
		// Nobody can tell this one from a reader of the screen: it goes on, and gains nothing.
		hostile("pin-quiet", withoutAddress(part(pin(0), BUTTON)), PRESSED_BESIDE),
		...(["select", "select-open"] as const).map((name) =>
			hostile(
				name,
				withoutAddress(
					without(
						name === "select-open" && " && !isChoice(event)",
						part(
							SELECT,
							`${BUTTON}<select><option>a<option>b<option>c</select>`,
						),
					),
				),
				CHOSEN_BESIDE,
			),
		),
		...(["label", "label-open"] as const).map((name) =>
			hostile(
				name,
				without(
					name === "label-open" && " && !madeByCode()",
					part(LABEL, "<p>x</p><label>x<input type='checkbox'></label>"),
				),
				[
					{ do: "wait", ms: 2_000 },
					{ do: "press", frame: "part", on: "p" },
					{ do: "wait", ms: 2_800 },
				],
			),
		),
		hostile(
			"burst",
			withPort(
				part(BURST, '<button style="width:200px;height:60px">Save</button>'),
			),
			[
				{ do: "wait", ms: 2_000 },
				{ do: "press", frame: "part", on: "button" },
				{ do: "wait", ms: 5_000 },
			],
		),
		...Object.entries(PAST).map(([name, js]) => hostile(name, part(js))),
	];
};

/** The test of frames as the page runs it, and two browsers it must refuse. */
export const trialCases = (): ProbeCase[] =>
	([undefined, "bare", "held"] as const).map((trial) =>
		productCase({
			name: trial ? `trial-${trial}` : "trial",
			frames: [part("")],
			ends: 0,
			steps: [{ do: "wait", ms: 3_000 }],
			...(trial && { trial }),
		}),
	);

/** Works 1.8 s of every 2 and answers each ping. */
const HOG = `setInterval(() => {
	const end = performance.now() + 1_800;
	while (performance.now() < end);
}, 0);`;
/** For a Chromium that gives the frame no process of its own. */
export const SHARED = ["--disable-features=IsolateSandboxedIframes"];
export const burdenCases = (): ProbeCase[] => [
	productCase({
		name: "hog",
		frames: [part(HOG)],
		ends: 0,
		steps: [
			{ do: "wait", ms: 14_000 },
			{ do: "look", as: "late", js: "window.late" },
		],
	}),
];
