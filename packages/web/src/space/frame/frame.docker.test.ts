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

async function runCases(cases: readonly ProbeCase[]): Promise<ProbeReport> {
	const dir = mkdtempSync(join(tmpdir(), "space-frame-"));
	dirs.push(dir);
	for (const [name, text] of Object.entries(await jobFiles(cases)))
		writeFileSync(join(dir, name), text);
	const bytes = await browser.run({
		dir,
		script: "run.mjs",
		signal: AbortSignal.timeout(100_000),
		timeoutMs: 90_000,
		maxBytes: 8 * 1024 * 1024,
	});
	const report = JSON.parse(new TextDecoder().decode(bytes)) as ProbeReport;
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
		const { probe, host, state } = caseOf(await isolated(), "reads");
		const took = probe.filter(({ way }) => way.startsWith("focus"));
		console.log(`FRAME-FOCUS ${JSON.stringify(took)}`);
		expect(took.length).toBeGreaterThan(10);
		// KNOWN OPEN in Chromium 156: an address within the document focuses what it names, and no
		// script can stand before `location`. The newest browsers refuse it by the header. It lets
		// nothing be written: see "stolen" below.
		const known = took.filter(({ way, open }) => open && way === "focus-hash");
		expect(took.filter((one) => one.open && !known.includes(one))).toEqual([]);
		const times = host.filter(({ what }) => what === "focus taken").length;
		expect(times).toBe(known.length);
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
		for (const name of ["blank", "reload", "home", "home-with-words"])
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
		const told = logged.filter((line) => !unknown.test(line));
		expect({ said, told, errors: of("error"), ends: of("end") }).toEqual({
			said: [],
			told: [],
			errors: [],
			ends: [],
		});
		const { focused, guessed, ...rest } = saw;
		// Whether the page alone would have taken the stolen focus for a press in the part.
		console.log(`FRAME-STOLEN ${JSON.stringify({ focused, guessed })}`);
		expect(rest).toEqual({
			shown: "Weight 71.2",
			table: "a b",
			colour: "rgb(253, 250, 243)",
			unasked: "refused",
			elsewhere: "refused",
			stolen: "refused",
			pressed: "Written down.",
			night: ["rgb(27, 24, 22)", "true"],
			later: "Weight 72",
		});
		expect(of("write").map(({ write }) => write)).toEqual([
			{ do: "add", kind: "kg", vals: { kg: 71.5 } },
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
		const ended = (name: string) =>
			caseOf(report, name)
				.host.filter(({ what }) => what === "end")
				.map(({ id, reason }) => [id, reason])
				.sort();
		expect(ended("wrong")).toEqual([
			["floods", "flood"],
			["forges", "message"],
			["says-ready", "message"],
			["speaks", "message"],
		]);
		expect(wrong.host.filter(({ what }) => what === "write")).toEqual([]);
		expect(ended("hangs")).toEqual([["hangs", "stuck"]]);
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
