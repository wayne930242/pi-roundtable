// A real scroll box, a changed reading, and controls outside the Builder's steps.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	copyFileSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sealedBrowser } from "pi-roundtable-browser";
import { buildCheck } from "../../scripts/build-check.ts";
import { buildPage } from "../../scripts/build-page.ts";
import {
	balcony,
	balconyCode,
	balconySteps,
	balconyWith,
} from "../../scripts/fixture-balcony.ts";
import { answerFor, builderHost } from "../testing/builder-host.ts";
import { buildImage, IMAGE, WatchedChecker } from "../testing/checked.ts";
import { FakeModel } from "../testing/fake-completions.ts";
import { OWNER, spaceHost } from "../testing/space-host.ts";
import { seedCode, seedRecords, seedSpace } from "../testing/space-seed.ts";
import type { PlanTurn } from "./api-types.ts";
import { checkPage } from "./check/check-page.ts";
import type { CheckJob } from "./check/types.ts";
import { hashOfCode } from "./code.ts";
import type { FrameCode } from "./frame/document.ts";
import type { SpaceDef } from "./types.ts";

const enabled = process.env.SPACE_FRAME_TEST === "1";
/** A counter to be pressed quickly, that is small after the first press. */
const shrinking: FrameCode = {
	html: "<button id=more>+1</button>",
	css: "button { display: block; width: 100%; height: 300px }",
	js: `const more = document.getElementById("more");
more.addEventListener("click", () => { more.style.height = "50px"; });`,
};
const todoSpace = (code: FrameCode): SpaceDef => ({
	v: 1,
	kinds: [
		{
			id: "todo",
			name: "Todo",
			show: "{what}",
			fields: [
				{ id: "what", name: "What", type: "text" },
				{ id: "done", name: "Done", type: "check", optional: true },
			],
		},
	],
	queries: { todos: { from: "todo", pick: "rows", limit: 60 } },
	pages: [
		{
			id: "one",
			name: "One",
			main: ["list", "count"],
			side: [],
			els: {
				list: {
					type: "List",
					props: { title: "Todo", query: "todos", text: "what", check: "done" },
				},
				count: {
					type: "Custom",
					props: {
						title: "Counter",
						code: hashOfCode(code),
						height: 300,
						reads: [],
					},
				},
			},
		},
	],
});

describe.skipIf(!enabled)("custom parts", () => {
	const made: string[] = [];
	const folder = (name: string) => {
		const dir = mkdtempSync(join(tmpdir(), name));
		made.push(dir);
		return dir;
	};
	beforeAll(buildImage, 600_000);
	afterAll(() => {
		for (const dir of made) rmSync(dir, { recursive: true, force: true });
	});

	test("when the page slides after a press, the next press cannot tick the row above", async () => {
		const [job, assets] = [folder("attack-"), folder("attack-built-")];
		await buildPage(assets);
		const host = await spaceHost({
			browser: {
				assetDir: assets,
				origin: "http://127.0.0.1:8000",
				socket: join(job, "app.sock"),
			},
		});
		try {
			const whose = { team: host.team, owner: OWNER };
			await seedCode(host.sql, whose, shrinking);
			const spaces = [];
			for (const gap of [100, 300]) {
				const space = await seedSpace(host.sql, {
					...whose,
					defs: [todoSpace(shrinking)],
					name: `Gap ${gap}`,
				});
				await seedRecords(
					host.sql,
					{ ...whose, space },
					Array.from({ length: 24 }, (_, n) => ({
						kind: "todo",
						at: new Date(Date.now() - n * 60_000).toISOString(),
						vals: { what: `Thing ${n}` },
					})),
				);
				spaces.push({ space, gap });
			}
			copyFileSync(
				join(import.meta.dir, "../testing/space-page/second-press.mjs"),
				join(job, "run.mjs"),
			);
			copyFileSync(
				join(import.meta.dir, "frame/probe/cdp.mjs"),
				join(job, "cdp.mjs"),
			);
			writeFileSync(join(job, "job.json"), JSON.stringify({ spaces }));
			const bytes = await sealedBrowser({ image: IMAGE }).run({
				dir: job,
				script: "run.mjs",
				signal: AbortSignal.timeout(100_000),
				timeoutMs: 90_000,
				maxBytes: 1024 * 1024,
			});
			const saw = JSON.parse(new TextDecoder().decode(bytes));
			expect(saw).toHaveLength(2);
			for (const one of saw) {
				expect(one).toMatchObject({ slid: true, before: [], after: [] });
				expect(one.later).toHaveLength(1);
			}
		} finally {
			await host.stop();
		}
	}, 400_000);

	test("a query redirected to the diary has to pass the live part's test again", async () => {
		const assets = folder("attack-check-");
		writeFileSync(join(assets, "index.html"), "<html>app</html>");
		await buildCheck(join(assets, "check"));
		const model = new FakeModel();
		const jobs: Pick<CheckJob, "parts" | "beside">[] = [];
		class Noted extends WatchedChecker {
			override run(job: Parameters<WatchedChecker["run"]>[0]) {
				const { parts, beside } = JSON.parse(
					readFileSync(join(job.dir, "job.json"), "utf8"),
				) as CheckJob;
				jobs.push({ parts, beside });
				return super.run(job);
			}
		}
		const checker = new Noted();
		const host = await builderHost({ spaces: { checker }, assets }, model);
		try {
			const whose = { team: host.team, owner: OWNER };
			const live = structuredClone(balcony);
			live.kinds.push({
				id: "diary",
				name: "Diary",
				show: "{words}",
				fields: [{ id: "words", name: "Words", type: "text" }],
			});
			live.queries.diaries = { from: "diary", pick: "rows", limit: 50 };
			const page = live.pages[0];
			if (!page) throw new Error("missing page");
			page.els.log = {
				type: "Table",
				props: { queries: ["diaries"], columns: ["when", "text"] },
				visible: { $state: "/me/owner", eq: true },
			};
			const hash = await seedCode(host.sql, whose, balconyCode);
			await host.sql`UPDATE web_space_code SET tests = ${JSON.stringify(balconySteps)}::text::jsonb WHERE team_id = ${whose.team} AND hash = ${hash}`;
			const space = await seedSpace(host.sql, { ...whose, defs: [live] });
			const { code: _, ...declared } = live.pages[0]?.els.plan?.props ?? {};
			const next = structuredClone(live);
			next.queries.waters = {
				name: live.kinds[0]?.name ?? "Water",
				from: "diary",
				pick: "rows",
				limit: 50,
			};
			const part = next.pages[0]?.els.plan;
			if (!part) throw new Error("missing plan");
			part.props = declared;
			const { id } = await host.drawn(
				"Read diary entries instead.",
				answerFor(next, { pages: next.pages }),
				space,
			);
			const drawn = (await host.turn(id)) as PlanTurn;
			await host.press("build", id);
			let turn = drawn;
			while (!["live", "failed"].includes(turn.state)) {
				await Bun.sleep(500);
				turn = (await host.turn(id)) as PlanTurn;
			}
			expect(jobs).toEqual([
				{ parts: [{ el: "plan", steps: balconySteps }], beside: [] },
			]);
			expect(turn).toMatchObject({ state: "failed", why: "not_working" });
			expect((await host.view(space)).version).toBe(1);
			expect(drawn.also.here.join(" ")).toContain("Diary");
		} finally {
			await host.stop();
		}
	}, 600_000);

	test("the check presses controls that no step of the test uses", async () => {
		const assets = folder("parts-extra-");
		await buildCheck(join(assets, "check"));
		const checker = new WatchedChecker();
		const code = {
			...balconyCode,
			js: `${balconyCode.js}\nplan.lastElementChild.addEventListener("click", () => { throw new Error("pepper pressed"); });`,
		};
		const def = balconyWith(code);
		const report = await checkPage(
			{
				space: {
					id: crypto.randomUUID(),
					name: "Balcony",
					cloth: "pine",
					def,
					page: "pots",
					sources: {},
				},
				parts: [{ el: "plan", steps: balconySteps }],
				codes: new Map([[hashOfCode(code), code]]),
			},
			{
				checker,
				built: join(assets, "check"),
				signal: AbortSignal.timeout(200_000),
			},
		);
		expect(
			report.failures.some(
				({ check, part }) => check === "error" && part === "plan",
			),
		).toBe(true);
	}, 600_000);
});
