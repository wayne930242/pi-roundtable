import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { guestPage } from "../src/guests/page.ts";
import { health, healthHost } from "../src/space/example/health.ts";
import { reading } from "../src/space/fixtures/defs/every-part.ts";
import { sampleAnswers } from "../src/space/sample.ts";
import { sharedView } from "../src/space/shared-view.ts";
import { wordsOf } from "../src/space/words.ts";
import { spaceServer } from "../web/space/space-fixture.ts";
import { buildGuest } from "./build-guest.ts";
import { trip, tripName } from "./fixture-trip.ts";

const ownerName = "小安";
const gates = ["sign", "app", "refused", "away"] as const;
export function samples(state: number) {
	const today = new Date().toISOString().slice(0, 10);
	const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
	const words = wordsOf({ locale: "zh-TW" });
	const { sleep_last: last, sleep_7: week } = sampleAnswers(health, {
		sources: healthHost.sources ?? {},
		...words,
	});
	if (!last || !week) throw new Error("Missing sleep samples");
	const sample = spaceServer(
		state === 62
			? []
			: [
					{
						name: "健康紀錄",
						cover: {
							lead: { name: last.name, text: last.text, when: last.when },
							bars: week.rows.flatMap((row) => row.value ?? []),
							list: null,
						},
						def: sharedView(health).def,
						sourceDef: health,
						more: {
							by: ownerName,
							knights: {},
							schedules: {
								"daily-recovery": {
									title: "每天整理一次",
									lastRun: `${today}T09:31:00Z`,
									nextRun: `${tomorrow}T09:30:00Z`,
									lastStatus: "ran",
								},
							},
						},
					},
				],
		words,
	);
	if (state === 63) {
		sample.put({
			name: "讀書進度",
			cover: {
				lead: { name: "第一章", text: "3/6 節", when: "1/31" },
				bars: [],
				list: { ticks: [true, true, true, false], left: 3, total: 6 },
			},
			def: sharedView(reading).def,
			more: { by: ownerName, cloth: "wine" },
		});
		sample.put({
			name: tripName,
			def: sharedView(trip).def,
			cover: {
				lead: null,
				bars: [],
				list: { ticks: [true, true, false, true], left: 2 },
			},
			more: { by: ownerName, cloth: "bark" },
		});
	}
	return sample;
}
export async function guestFixture(port: number): Promise<never> {
	const prepare = new Bun.Transpiler({ loader: "ts" }).transformSync(
		readFileSync(join(import.meta.dir, "../web/guest/fixture.ts"), "utf8"),
	);
	const dir = mkdtempSync(join(tmpdir(), "space-pages-"));
	const files = new Map<string, Blob>();
	try {
		for (const file of await buildGuest(dir))
			files.set(
				`/${relative(dir, file)}`,
				new Blob([readFileSync(file)], { type: Bun.file(file).type }),
			);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	const html = await files.get("/index.html")?.text();
	if (!html) throw new Error("No guest page");
	const pages = new Map<number, ReturnType<typeof samples>>();
	// The owner controls are served only by the fixture and never built into dist-guest.
	let owner: Promise<{ main: Blob; style: Blob }> | undefined;
	async function ownerScript() {
		const result = await Bun.build({
			entrypoints: [
				"guest/owner-fixture.tsx",
				"app.css",
				"styles/table.css",
			].map((file) => join(import.meta.dir, "../web", file)),
			target: "browser",
			minify: true,
			define: { "process.env.NODE_ENV": '"production"' },
		});
		const main = result.outputs.find((out) => out.path.endsWith(".js"));
		if (!main) throw new Error("No owner fixture");
		const style = new Blob(
			result.outputs.filter((file) => file.path.endsWith(".css")),
			{ type: "text/css" },
		);
		return { main, style };
	}
	let vault: ReturnType<typeof vaultScript> | undefined;
	async function vaultScript() {
		const result = await Bun.build({
			entrypoints: [
				join(import.meta.dir, "../web/vault-fixture.tsx"),
				join(import.meta.dir, "fixture-vault.css"),
			],
			target: "browser",
			minify: true,
			define: { "process.env.NODE_ENV": '"production"' },
		});
		const main = result.outputs.find((file) => file.path.endsWith(".js"));
		if (!main) throw new Error("No Vault fixture");
		return {
			main,
			style: new Blob(
				result.outputs.filter((file) => file.path.endsWith(".css")),
				{ type: "text/css" },
			),
		};
	}
	let secondAccount = false;
	const server = Bun.serve({
		port,
		hostname: "127.0.0.1",
		async fetch(request) {
			const url = new URL(request.url),
				path = url.pathname;
			const state = Number(
				(path === "/"
					? url
					: URL.parse(request.headers.get("referer") ?? "")
				)?.searchParams.get("state") ?? 58,
			);
			if (
				state >= 101 &&
				state <= 123 &&
				(path === "/favicon.ico" || path === "/api/events")
			)
				return new Response(null, { status: 204 });
			if (path === "/vault-fixture.js" || path === "/vault-fixture.css") {
				vault ??= vaultScript();
				const { main, style } = await vault;
				return path.endsWith(".css")
					? new Response(style)
					: new Response(main, {
							headers: { "content-type": "text/javascript" },
						});
			}
			if (path === "/owner-fixture.js" || path === "/owner-fixture.css") {
				owner ??= ownerScript();
				const { main, style } = await owner;
				if (path.endsWith(".css")) return new Response(style);
				return new Response(main, {
					headers: { "content-type": "text/javascript" },
				});
			}
			if (path === "/") {
				if (state >= 101 && state <= 123) {
					vault ??= vaultScript();
					await vault;
					return new Response(
						'<!doctype html><html lang="zh-TW" data-look="vellum"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/vault-fixture.css"><link id="account-styles" rel="stylesheet"></head><body><div id="root"></div><script type="module" src="/vault-fixture.js"></script></body></html>',
						{ headers: { "content-type": "text/html;charset=utf-8" } },
					);
				}
				if ((state >= 49 && state <= 57) || (state >= 73 && state <= 81))
					return new Response(
						html
							.replace(/\/assets\/main-[^"']+\.js/, "/owner-fixture.js")
							.replace(
								"</head>",
								'<link rel="stylesheet" href="/owner-fixture.css"></head>',
							),
						{ headers: { "content-type": "text/html;charset=utf-8" } },
					);
				const gate = gates[state - 58];
				if (gate)
					return guestPage(
						gate,
						ownerName,
						"reader@example.test",
						"shared.example.test",
					);
				if (state >= 62 && state <= 72) {
					if (state === 72) secondAccount = false;
					pages.set(state, samples(state));
					return new Response(
						html.replace("</body>", `<script>${prepare}</script></body>`),
						{ headers: { "content-type": "text/html;charset=utf-8" } },
					);
				}
			}
			if (path === "/login")
				return Response.redirect(new URL("/?state=64", url).href);
			const file = files.get(path);
			if (file) return new Response(file);
			if (state === 72 && request.method === "POST") secondAccount = true;
			const changed = state === 72 && secondAccount;
			if (state === 70 || (state === 71 && request.method === "POST"))
				return Response.json(
					{
						code: "ended",
						id: `guest:reader-${state}`,
						ownerName,
						locale: "zh-TW",
						look: "vellum",
					},
					{ status: 401 },
				);
			if (path === "/api/me")
				return Response.json({
					id: changed ? "guest:other" : `guest:reader-${state}`,
					ownerName,
					name: changed ? "陳柏宇" : "林雅婷",
					address: changed ? "other@example.test" : "reader@example.test",
					timeZone: "UTC",
					locale: "zh-TW",
					look: "vellum",
					expiresAt: new Date(Date.now() + 3600000).toISOString(),
				});
			if (path === "/auth/logout") return Response.json({ signedOut: true });
			if (changed && request.headers.get("x-space-guest") !== "guest:other")
				return Response.json({ code: "signed_out" }, { status: 401 });
			if (request.method === "POST" && state === 67)
				return Response.json({ code: "expired" }, { status: 401 });
			if (request.method === "POST" && state === 69)
				return Response.json({ code: "enough" }, { status: 409 });
			return (
				(await pages.get(state)?.answer(path.slice(1), url.searchParams, {
					method: request.method,
					body: await request.text(),
				})) ?? new Response(null, { status: 404 })
			);
		},
	});
	console.log(`${server.url}?state=58`);
	return new Promise<never>(() => {});
}
