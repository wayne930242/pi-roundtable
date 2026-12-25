// Two attempts on what stands around a custom part, on the throwaway branch alone.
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

describe.skipIf(!enabled)("attempts", () => {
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

	test("a second quick press in a part that shrank ticks a row above it", async () => {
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
			for (const gap of [120, 200, 300, 400]) {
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
			for (const one of saw) console.log(`ATTACK press ${JSON.stringify(one)}`);
			expect(saw).toHaveLength(4);
		} finally {
			await host.stop();
		}
	}, 400_000);

	test("a live part whose query or kind changes goes live untried", async () => {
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
			const code: FrameCode = {
				...balconyCode,
				js: `if (!space.data.waters.rows) throw new Error("no rows");\n${balconyCode.js}`,
			};
			const live = balconyWith(code);
			await seedCode(host.sql, whose, code);
			const space = await seedSpace(host.sql, { ...whose, defs: [live] });
			const { code: _, ...declared } = live.pages[0]?.els.plan?.props ?? {};
			const next = structuredClone(balcony);
			const [page] = next.pages;
			const note = next.kinds[0]?.fields.find(({ id }) => id === "note");
			if (!page || !note) throw new Error("the balcony has both");
			note.retired = true;
			page.els.plan = { type: "Custom", props: declared } as never;
			page.els.log = {
				type: "Table",
				props: { queries: ["waters"], columns: ["when", "text"] },
			};
			const { id } = await host.drawn(
				"No more notes, please.",
				answerFor(next, { pages: next.pages }),
				space,
			);
			const drawn = (await host.turn(id)) as PlanTurn;
			console.log(
				`ATTACK told ${JSON.stringify([drawn.also, drawn.custom ?? null])}`,
			);
			await host.press("build", id);
			let turn = drawn;
			while (!["live", "failed"].includes(turn.state)) {
				await Bun.sleep(500);
				turn = (await host.turn(id)) as PlanTurn;
			}
			const { version, def } = await host.view(space);
			console.log(
				`ATTACK build ${JSON.stringify({ state: turn.state, why: turn.why, version, jobs })}`,
			);
			// The very same version, had its part been tried.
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
			const { picture: __, ...told } = report;
			console.log(`ATTACK had it been tried ${JSON.stringify(told)}`);
			expect(turn.state).toBe("live");
			expect(report.failures.length).toBeGreaterThan(0);
		} finally {
			await host.stop();
		}
	}, 600_000);
});
