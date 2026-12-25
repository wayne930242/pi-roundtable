import type { CheckStep } from "../src/space/check/types.ts";
import { hashOfCode } from "../src/space/code.ts";
import type { FrameCode } from "../src/space/frame/document.ts";
import type { SpaceDef } from "../src/space/types.ts";
import type { SeedRecord } from "../src/testing/space-seed.ts";

/**
 * A balcony with four pots, and when each had water: a plan of a place, which no part of the catalog
 * draws. It is a Space with a custom part as an honest one is written. All of it is invented.
 */

export const balconyName = "陽台";
export const POTS = ["番茄", "羅勒", "薄荷", "辣椒"] as const;
export const LITRES = "公升";

const html = `<div id="plan" role="group" aria-label="陽台上的四盆"></div>
<p id="chosen"></p>
<label id="words">備註<textarea id="note" rows="2"></textarea></label>
<div id="acts"><button id="add">澆 1 公升</button><button id="twice">其實是兩倍</button></div>
<p id="said" role="status"></p>`;

const css = `#plan { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; padding: 14px 10px; border: 1.5px solid var(--border); border-radius: var(--radius) }
#plan button { aspect-ratio: 1; min-width: 0; border: 3px solid var(--border); border-radius: 50%; background: var(--surface); color: var(--text); font: 600 14px var(--font) }
#plan button[data-dry] { border-style: dashed; border-color: var(--danger) }
#plan button[data-wet] { border-color: var(--success) }
#plan button[aria-pressed=true] { outline: 3px solid var(--accent); outline-offset: 2px }
p { margin: 12px 0 }
label { color: var(--muted); font-size: 14px }
textarea { display: block; width: 100%; font: 16px var(--font); color: inherit; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 8px }
#acts { display: flex; gap: 8px; margin-top: 12px }
#acts button { flex: 1; min-height: 44px; border: 0; border-radius: 10px; font: 600 16px var(--font); background: var(--accent); color: var(--on-accent) }
#acts #twice { background: var(--surface); color: var(--text); box-shadow: inset 0 0 0 1px var(--border) }`;

const js = `const DAY = 86400000;
const at = (id) => document.getElementById(id);
const plan = at("plan");
const note = at("note");
let chosen = ${JSON.stringify(POTS[0])};
const newest = (pot) => space.data.waters?.rows.find((row) => row.vals.pot === pot);

for (const pot of ${JSON.stringify(POTS)}) {
	const button = document.createElement("button");
	button.textContent = pot;
	button.addEventListener("click", () => {
		chosen = pot;
		draw();
	});
	plan.append(button);
}

function draw() {
	for (const button of plan.children) {
		const last = newest(button.textContent);
		const days = last ? (Date.now() - Date.parse(last.at)) / DAY : 99;
		button.toggleAttribute("data-dry", days > 3);
		button.toggleAttribute("data-wet", days < 1);
		button.setAttribute("aria-pressed", String(button.textContent === chosen));
	}
	const last = newest(chosen);
	at("chosen").textContent = last
		? chosen + "：上次 " + last.when + "，" + last.vals.litres + " 公升"
		: chosen + "：還沒澆過";
	at("add").hidden = !space.can.add;
	at("words").hidden = !space.can.add;
	at("twice").hidden = !space.can.change || !last;
}

note.value = space.kept ?? "";
note.addEventListener("input", () => space.keep(note.value));
at("add").addEventListener("click", async () => {
	const words = note.value.trim();
	const { ok, say } = await space.add("water", {
		pot: chosen,
		litres: 1,
		...(words && { note: words }),
	});
	at("said").textContent = ok ? "" : (say ?? "沒有記下來。");
	if (!ok) return;
	note.value = "";
	space.keep("");
});
at("twice").addEventListener("click", async () => {
	const last = newest(chosen);
	const { ok, say } = await space.change(last.id, last.version, {
		litres: last.vals.litres * 2,
	});
	at("said").textContent = ok ? "" : (say ?? "");
});
space.on("data", draw);
draw();`;

export const balconyCode: FrameCode = { html, css, js };

/** What a test of that code does, as the Builder writes one. */
export const balconySteps: CheckStep[] = [
	{ press: { role: "button", name: "羅勒" } },
	{ see: "羅勒：上次" },
	{ type: "早上澆的", into: { role: "textbox", name: "備註" } },
	{ press: { role: "button", name: "澆 1 公升" } },
	{
		recorded: {
			do: "add",
			kind: "water",
			vals: { pot: "羅勒", litres: 1, note: "早上澆的" },
		},
	},
	{ press: { role: "button", name: "其實是兩倍" } },
	{ recorded: { do: "change", kind: "water", vals: { litres: 2 } } },
];

/** The same Space with other code in its part. */
export const balconyWith = (code: FrameCode): SpaceDef => ({
	v: 1,
	kinds: [
		{
			id: "water",
			name: "澆水",
			show: "{pot} {litres} 公升",
			fields: [
				{ id: "pot", name: "哪一盆", type: "choice", choices: [...POTS] },
				{
					id: "litres",
					name: "多少水",
					type: "number",
					min: 0,
					max: 40,
					unit: LITRES,
				},
				{ id: "note", name: "備註", type: "text", optional: true },
			],
		},
	],
	queries: {
		waters: { from: "water", pick: "rows", limit: 60 },
		week: {
			name: "這七天澆了",
			from: "water",
			days: 7,
			pick: "sum",
			of: "litres",
		},
	},
	pages: [
		{
			id: "pots",
			name: "盆栽",
			main: ["plan"],
			side: ["week", "log"],
			els: {
				plan: {
					type: "Custom",
					props: {
						title: "哪一盆該澆水",
						code: hashOfCode(code),
						height: 330,
						reads: ["waters"],
						adds: ["water"],
						changes: ["water"],
					},
				},
				week: { type: "Numbers", props: { lead: "week", rest: [] } },
				log: {
					type: "Table",
					props: { queries: ["waters"], columns: ["when", "text", "note"] },
				},
			},
		},
	],
});
export const balcony = balconyWith(balconyCode);

const DAY = 86_400_000;
/** Every pot at some time in the last days; the peppers have waited longest. */
export const balconyRecords = (now = Date.now()): SeedRecord[] =>
	[
		["番茄", 1, 0.4],
		["羅勒", 1, 1.6],
		["薄荷", 2, 2.2],
		["番茄", 2, 3.1],
		["辣椒", 1, 5.3],
	].map(([pot = "", litres = 0, days]) => ({
		kind: "water",
		at: new Date(now - Number(days) * DAY).toISOString(),
		vals: { pot, litres },
	}));
