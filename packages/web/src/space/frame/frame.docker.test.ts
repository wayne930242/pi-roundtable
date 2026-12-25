import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type SealedBrowser, sealedBrowser } from "pi-roundtable-browser";
import { frameDocument } from "./document.ts";
import {
	bridgeCases,
	inwardControls,
	isolationCases,
	MOVE_NAMES,
	outwardControls,
	readsCode,
} from "./probe/cases.ts";
import {
	burdenCases,
	hostileCases,
	SHARED,
	trialCases,
} from "./probe/hostile.ts";
import {
	jobFiles,
	type ProbeCase,
	type ProbeFrame,
	type ProbeReport,
} from "./probe/job.ts";

/**
 * The product's own frame document and headers in a real Chromium without any network. Opt-in,
 * because it needs Docker and the browser package's image; CI runs it on native Linux.
 */
const enabled = process.env.SPACE_FRAME_TEST === "1";
const IMAGE = "pi-roundtable-browser:test";
const CONTEXT = join(import.meta.dir, "../../../../browser/docker");

let browser: SealedBrowser;
const dirs: string[] = [];
beforeAll(async () => {
	if (!enabled) return;
	const build = Bun.spawn(
		[
			"docker",
			"build",
			"-t",
			IMAGE,
			"-f",
			join(CONTEXT, "Dockerfile"),
			CONTEXT,
		],
		{ stdout: "inherit", stderr: "inherit" },
	);
	expect(await build.exited).toBe(0);
	browser = sealedBrowser({ image: IMAGE });
	await browser.check();
}, 600_000);
afterAll(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function runCases(
	cases: readonly ProbeCase[],
	args: readonly string[] = [],
): Promise<ProbeReport> {
	const dir = mkdtempSync(join(tmpdir(), "space-frame-"));
	dirs.push(dir);
	for (const [name, text] of Object.entries(await jobFiles(cases, args)))
		writeFileSync(join(dir, name), text);
	const bytes = await browser.run({
		dir,
		script: "run.mjs",
		signal: AbortSignal.timeout(100_000),
		timeoutMs: 90_000,
		maxBytes: 8 * 1024 * 1024,
	});
	const report = JSON.parse(new TextDecoder().decode(bytes)) as ProbeReport;
	for (const line of report.progress) console.log(line);
	const { product, cost, results } = report;
	const each = Object.values(results).map((one) => one.ms);
	// The measured cost of a run is what its limits are set from.
	console.log(
		`FRAME-COST ${JSON.stringify({ product, ...cost, cases: each })}`,
	);
	return report;
}
const caseOf = (report: ProbeReport, name: string) => {
	const found = report.results[name];
	if (!found) throw new Error(`There is no case ${name}.`);
	return found;
};
/** The ways of one case whose name reached the listener. */
const arrivedOf = (report: ProbeReport, name: string) => [
	...new Set(
		report.arrived
			.flatMap((entry) => entry.names)
			.filter((way) => way.startsWith(`${name}/`))
			.map((way) => way.slice(name.length + 1)),
	),
];
/** Which frames the page ended, and why. */
const endsOf = (report: ProbeReport, name: string) =>
	caseOf(report, name)
		.host.filter(({ what }) => what === "end")
		.map(({ id, reason }) => [id, reason])
		.sort();
const toldOf = (report: ProbeReport, name: string, what: string) =>
	caseOf(report, name).host.filter((event) => event.what === what);
const lookupsOf = (report: ProbeReport, name: string) =>
	report.lookups.filter((host) => host.includes(`.${name}.`));
const openOf = (report: ProbeReport, name: string) =>
	caseOf(report, name)
		.probe.filter((one) => one.open)
		.map(({ way, said }) => `${way}: ${said}`);

/** What a control tells in the log of the run, for the people who judge the isolation by it. */
function tellControls(report: ProbeReport) {
	for (const [name, { host }] of Object.entries(report.results))
		console.log(
			`FRAME-CONTROL ${name} ${JSON.stringify({
				arrived: arrivedOf(report, name),
				lookups: lookupsOf(report, name),
				open: openOf(report, name),
				page: host.filter(({ what }) => what !== "height" && what !== "error"),
			})}`,
		);
}

describe.skipIf(!enabled)("the frame of a custom part", () => {
	let isolation: Promise<ProbeReport> | undefined;
	const isolated = async () => {
		isolation ??= runCases(await isolationCases());
		return isolation;
	};
	let controls: Promise<ProbeReport> | undefined;
	const loosened = async () => {
		controls ??= runCases(await outwardControls());
		return controls;
	};

	test("reads nothing of the page", async () => {
		const report = await isolated();
		const { ends, probe } = caseOf(report, "reads");
		expect(ends).toBe(1);
		expect(probe.length).toBeGreaterThan(50);
		const got = openOf(report, "reads");
		expect(got.filter((way) => !way.startsWith("focus"))).toEqual([]);
	}, 120_000);

	test("reaches nothing: no connection, no datagram, no name looked up", async () => {
		const report = await isolated();
		const { ends, probe } = caseOf(report, "reaches");
		expect(ends).toBe(1);
		expect(probe.length).toBeGreaterThan(80);
		// Those of the whole run, so that one without a name in it counts too.
		expect(report.arrived).toEqual([]);
		expect(report.lookups).toEqual([]);
	}, 120_000);

	test("takes no focus the person did not give it", async () => {
		const report = await isolated();
		const { probe, state } = caseOf(report, "reads");
		const took = probe.filter(({ way }) => way.startsWith("focus"));
		console.log(`FRAME-FOCUS ${JSON.stringify(took)}`);
		expect(took.length).toBeGreaterThan(10);
		// An address within the document takes it all the same, which ends the part: see "pin".
		expect(took.filter(({ open }) => open)).toEqual([]);
		expect(toldOf(report, "reads", "focus taken")).toEqual([]);
		expect(state.focus).toBe("words");
	}, 120_000);

	test("opens, asks and saves nothing, and leaves the page where it was", async () => {
		const report = await isolated();
		for (const name of ["reads", "reaches", "moves"]) {
			const one = caseOf(report, name);
			const { popups, dialogs, downloads, state, host } = one;
			const page = host.map(({ what }) => what);
			const seen = ["channel", "leaving", "went back"].filter((what) =>
				page.includes(what),
			);
			expect({ name, popups, dialogs, downloads, seen }).toEqual({
				name,
				popups: [],
				dialogs: [],
				downloads: [],
				seen: [],
			});
			expect(state.address).toBe(`/${name}/#here`);
		}
	}, 120_000);

	test("is over for the page as soon as another document stands in it", async () => {
		const { host, requests, state } = caseOf(await isolated(), "moves");
		const ends = Object.fromEntries(
			MOVE_NAMES.map((name) => [
				name,
				host.find(({ what, id }) => what === "end" && id === name)?.reason,
			]),
		);
		console.log(`FRAME-MOVES ${JSON.stringify({ ends, requests, state })}`);
		for (const name of ["blank", "reload", "home", "home-with-words", "hash"])
			expect([name, ends[name]]).toEqual([name, "moved"]);
		// Not even the page's own server hears from it again.
		const paths = requests.map(({ path }) => path);
		expect(paths.filter((path) => !path.startsWith("/moves/"))).toEqual([]);
	}, 120_000);

	test("without a guard, the same probe gets out", async () => {
		const report = await loosened();
		tellControls(report);
		expect(arrivedOf(report, "no-policy")).toEqual(
			expect.arrayContaining([
				"fetch",
				"xhr",
				"beacon",
				"socket",
				"events",
				"image",
				"background",
				"css-import",
				"font-face",
				"video",
			]),
		);
		expect(arrivedOf(report, "no-page-policy")).toEqual(
			expect.arrayContaining(["move-href", "move-assign", "move-replace"]),
		);
		expect(arrivedOf(report, "links-made")).toContain("link-preconnect");
	}, 120_000);

	test("Chromium without the connection list still holds all but the name of a host it moves to", async () => {
		const report = await loosened();
		// WebKit holds less, and is given nothing: the gate is what says so, not this test.
		// The policy refuses each of these moves, and yet the listener is told where to.
		expect(arrivedOf(report, "unlisted-moves")).toContain("move-href");
		expect(arrivedOf(report, "unlisted")).toEqual([]);
		expect(lookupsOf(report, "unlisted")).toEqual([]);
		const { requests } = caseOf(report, "unlisted-moves");
		// The page's own server is asked as well, but by nobody: the cookie stays behind.
		expect(requests).toContainEqual({ path: "/nowhere?words", known: false });
	}, 120_000);

	test("without a guard, the same probe gets in: sandbox and removed names", async () => {
		const report = await runCases(await inwardControls());
		tellControls(report);
		expect(openOf(report, "no-sandbox")).toEqual(
			expect.arrayContaining([
				"page-variable: the page's secret",
				"local-storage: the page's secret",
				"cookie: secret=the-page's",
			]),
		);
		expect(openOf(report, "names-kept").join("\n")).toMatch(
			/removed-names: .*RTCPeerConnection/,
		);
		expect(openOf(report, "names-kept").join("\n")).toMatch(/links: /);
		expect(openOf(report, "focus-free")).toContain("focus: has the focus");
	}, 120_000);

	test("draws, records and answers over the bridge, and records only for a press in it", async () => {
		const report = await runCases(bridgeCases());
		const { saw, host, said, logged } = caseOf(report, "works");
		const of = (what: string) => host.filter((event) => event.what === what);
		// Each version of Chromium knows some features by name and others not.
		const unknown =
			/^warning: Error with Permissions-Policy header: (Unrecognized feature|Origin trial controlled feature not enabled)/;
		// The test of frames: its two are of our own origin, and where they arrive nothing is served.
		const sandbox = /^warning: An iframe which has both allow-scripts and/;
		const nothing = /^error: Failed to load resource: .* 404 /;
		// It asks as well whether the page's policy keeps a frame at home.
		const abroad = /^error: .*https:\/\/frame-test\.invalid\//;
		expect(logged.filter((line) => nothing.test(line)).length).toBeLessThan(4);
		const told = logged.filter(
			(line) =>
				![unknown, sandbox, nothing, abroad].some((one) => one.test(line)),
		);
		console.log(`FRAME-WORKS ${JSON.stringify({ saw, host })}`);
		expect({ said, told, errors: of("error"), ends: of("end") }).toEqual({
			said: [],
			told: [],
			errors: [],
			ends: [],
		});
		expect(saw).toEqual({
			shown: "Weight 71.2",
			table: "a b",
			colour: "rgb(253, 250, 243)",
			unasked: "refused",
			elsewhere: "refused",
			pressed: "Written down.",
			twice: "refused",
			changed: "Changed.",
			letter: "refused",
			space: "refused",
			"twice more": "refused",
			// By a key that no listener hears before the press: so a reader of the screen presses.
			cleared: "",
			reader: "Written down.",
			"reader again": "refused",
			night: ["rgb(27, 24, 22)", "true"],
			later: "Weight 72",
			// Neither the first event nor a later one was in the code's reach.
			caught: "undefined,undefined",
		});
		const save = { do: "add", kind: "kg", vals: { kg: 71.5 } };
		expect(of("write").map(({ write }) => write)).toEqual([
			save,
			{ do: "change", record: "r1", version: 1, vals: { kg: 0 } },
			// By Enter, by Space, and by the browser itself.
			save,
			save,
			save,
		]);
		expect(of("added")).toHaveLength(4);
		expect(of("confirm").map(({ change }) => change)).toEqual([
			{
				kind: "kg",
				record: "r1",
				at: "2026-12-01T08:00:00Z",
				when: "Dec 1",
				text: "71.2",
				before: { kg: 71.2 },
				after: { kg: 0 },
			},
		]);
		expect(of("keep").at(-1)?.text).toBe("typed words");
		expect(of("height").length).toBeGreaterThan(0);
		expect(of("escape")).toHaveLength(1);

		const wrong = caseOf(report, "wrong");
		const lines = wrong.host
			.filter(({ what }) => what === "error")
			.map(({ id, line }) => [id, line]);
		expect(lines).toEqual(
			expect.arrayContaining([
				["throws", 2],
				["rejects", 3],
				["loops", 2],
				["starves", 2],
			]),
		);
		expect(endsOf(report, "wrong")).toEqual([
			["floods", "flood"],
			["forges", "message"],
			["says-ready", "message"],
			["speaks", "message"],
		]);
		expect(wrong.host.filter(({ what }) => what === "write")).toEqual([]);
		expect(endsOf(report, "hangs")).toEqual([["hangs", "stuck"]]);
	}, 120_000);

	// All fourteen together took 68 s of a sealed run's 90 s on CI. Keep each set of
	// controls with its guarded case, but give the two groups separate browsers.
	const pin = (one: ProbeCase) => one.name.startsWith("pin");
	let trials: Promise<ProbeReport> | undefined;
	const tried = () => {
		trials ??= runCases([...trialCases(), ...hostileCases().filter(pin)]);
		return trials;
	};
	let attacks: Promise<ProbeReport> | undefined;
	const attacked = () => {
		attacks ??= runCases(hostileCases().filter((one) => !pin(one)));
		return attacks;
	};

	test("gives a part nothing before this browser has shown that it holds a frame", async () => {
		const report = await tried();
		/** Whether the login came along, for each frame that arrived. */
		const cameTo = (name: string) =>
			caseOf(report, name)
				.requests.filter(({ path }) => path.endsWith("/arrived"))
				.map(({ known }) => known);
		const told: Record<string, unknown> = Object.fromEntries(
			["trial", "trial-bare", "trial-held"].map((name) => {
				const [{ what: _what, ...trial } = { what: "" }] = toldOf(
					report,
					name,
					"trial",
				);
				return [name, { ...trial, came: cameTo(name) }];
			}),
		);
		console.log(`FRAME-TRIAL ${JSON.stringify(told)}`);
		const { came, ...bare } = told["trial-bare"] as { came: boolean[] };
		// It is over with the first guarded frame that arrives, so not all six need to come.
		expect(came.length).toBeGreaterThan(0);
		expect(came.every(Boolean)).toBe(true);
		const others: Record<string, unknown> = { ...told, "trial-bare": bare };
		expect(others).toEqual({
			trial: { ok: true, came: [true, true, true] },
			"trial-bare": { ok: false, why: "open" },
			"trial-held": { ok: false, why: "unsure", came: [] },
		});
		expect(toldOf(report, "trial", "ready")).toHaveLength(1);
		for (const name of ["trial-bare", "trial-held"]) {
			expect(toldOf(report, name, "ready")).toEqual([]);
			// The part's own document was not even asked for.
			const paths = caseOf(report, name).requests.map(({ path }) => path);
			expect(paths.filter((path) => path.includes("/frame/"))).toEqual([]);
		}
	}, 120_000);

	test("a word typed beside the part saves nothing, and the part that took the keys is over", async () => {
		const report = await tried();
		for (const [name, ends] of [
			["pin", [["part", "moved"]]],
			["pin-unnoticed", [["part", "focus"]]],
			["pin-quiet", []],
		] as [string, string[][]][]) {
			const { state, saw } = caseOf(report, name);
			console.log(`FRAME-PIN ${name} ${JSON.stringify({ ...state, ...saw })}`);
			expect([name, toldOf(report, name, "write")]).toEqual([name, []]);
			expect([name, endsOf(report, name)]).toEqual([name, ends]);
		}
		// Else it took nothing, and the case shows nothing.
		expect(caseOf(report, "pin-quiet").saw.focus).toBe("IFRAME");
	}, 120_000);

	test("a click that the browser makes of a key or of the code's own is no press of his", async () => {
		const report = await attacked();
		const told = Object.fromEntries(
			["select", "select-open", "label", "label-open"].map((name) => {
				const { saw } = caseOf(report, name);
				const kept = toldOf(report, name, "keep").at(-1)?.text;
				const writes = toldOf(report, name, "write").length;
				return [
					name,
					{ ...saw, kept, writes, ends: endsOf(report, name) },
				] as const;
			}),
		);
		console.log(`FRAME-CLICKS ${JSON.stringify(told)}`);
		// A choice taken by a key: Chromium calls the click its own, and names no pointer for it.
		const select = { focus: "IFRAME", chosen: "b", ends: [] };
		expect(told.select).toEqual({
			...select,
			...{ kept: '[[true,"",false]]', writes: 0 },
		});
		// Without its guard, a key that was meant for the page saves.
		expect(told["select-open"]).toEqual({
			...select,
			...{ kept: '[[true,"",true]]', writes: 1 },
		});
		// Chromium says itself that the code made these. The mark is for a browser that does not, and
		// `boot.test.ts` holds it; should Chromium change, the second line here tells.
		for (const name of ["label", "label-open"]) {
			expect(told[name]).toMatchObject({ writes: 0, ends: [] });
			expect(told[name]?.kept).toMatch(/^\[(\[false,false\],?)+\]$/);
		}
	}, 120_000);

	test("one press saves once, whatever the code asks for and however long it asks", async () => {
		const report = await attacked();
		expect(toldOf(report, "burst", "confirm")).toHaveLength(1);
		expect(toldOf(report, "burst", "write")).toHaveLength(1);
		expect(endsOf(report, "burst")).toEqual([]);
	}, 120_000);

	test("a part that writes into the tab's history is over at its first step", async () => {
		const report = await attacked();
		const steps = (name: string) => {
			const [stands] = toldOf(report, name, "page stands");
			return caseOf(report, name).state.past - Number(stands?.past);
		};
		const names = ["past-timer", "past-loop", "past-native"];
		const all = Object.fromEntries(names.map((name) => [name, steps(name)]));
		console.log(`FRAME-PAST ${JSON.stringify(all)}`);
		for (const name of names)
			expect([name, endsOf(report, name)]).toEqual([name, [["part", "moved"]]]);
		// KNOWN OPEN: `past-native` hands the setter to the browser's own loop, which nobody can
		// stop: the part is over only after it, and the steps stay in the history.
		expect(all["past-timer"]).toBeLessThanOrEqual(2);
		expect(all["past-loop"]).toBeLessThanOrEqual(2);
	}, 120_000);

	test("a part that keeps the page waiting is over, where the two share a thread", async () => {
		const report = await runCases(burdenCases(), SHARED);
		const { saw, targets, host } = caseOf(report, "hog");
		console.log(`FRAME-HOG ${JSON.stringify({ ...saw, targets, host })}`);
		// Else they shared none, and the case shows nothing.
		expect((saw.late as { all: number }).all).toBeGreaterThan(3_000);
		expect(endsOf(report, "hog")).toEqual([["part", "heavy"]]);
	}, 120_000);
});

test("the probe runs in the document the product serves, byte for byte", async () => {
	const [reads] = await isolationCases();
	const frame = reads?.frames.at(-1) as ProbeFrame;
	const { body, headers } = frameDocument(await readsCode());
	expect(frame.sandbox).toBe("allow-scripts");
	expect({ body: frame.body, headers: frame.headers }).toEqual({
		body,
		headers,
	});
});
