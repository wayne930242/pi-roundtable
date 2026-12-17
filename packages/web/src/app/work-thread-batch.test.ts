import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, agentRoomKey, channelKey, taskLedger } from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import type { WorkSourcesView } from "../api-types.ts";
import { admitAs, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { RoomLog } from "./room-log.ts";
import { WebThreads } from "./threads.ts";

async function boot() {
	const id = crypto.randomUUID();
	const suffix = id.slice(0, 8);
	const owner = `owner-${suffix}`;
	const surface = `desk-${suffix}`;
	const guide = `guide-${suffix}`;
	const parent = agentRoomKey(surface, guide);
	const dataDir = mkdtempSync(join(tmpdir(), "thread-batch-"));
	const socket = join(dataDir, "web.sock");
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	const excluded = new Set<string>();
	const reads: string[] = [];
	let checks = 0;
	const controls: {
		onRecheck?: () => Promise<void>;
		afterScan?: () => Promise<void>;
	} = {};
	const web = webConsole({
		dataDir,
		assetDir: dataDir,
		origin: ORIGIN,
		surface,
		panes: ["rooms"],
		appearance: { openCoordinator: true },
		exclude: (key) => excluded.has(key),
		async verifier() {
			if (++checks === 2) await controls.onRecheck?.();
			return admitAs({ provider: "desk", subject: owner, name: owner });
		},
	});
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id },
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: [
					{ name: owner, principal: owner, identities: [`desk:${owner}`] },
				],
			},
			agents: [{ name: guide, displayName: guide, prompt: guide }],
			coordinator: guide,
		},
		plugins: [
			taskLedger(),
			{
				...web,
				setup(context) {
					// Only observe the Web plugin's queries. Fixture writes use the original pool.
					const database = new Proxy(context.database(), {
						apply(target, self, args) {
							const result = Reflect.apply(target, self, args);
							const query = Array.isArray(args[0]) ? args[0].join("?") : "";
							if (!/\bFROM\s+web_threads\b/i.test(query)) return result;
							reads.push(query);
							if (
								checks === 2 &&
								controls.afterScan &&
								/starts_with/i.test(query)
							)
								return result.then(async (rows: unknown) => {
									await controls.afterScan?.();
									return rows;
								});
							return result;
						},
					});
					return web.setup({ ...context, database: () => database });
				},
			},
		],
	});
	const sql = host.context.database();
	const threads = new WebThreads(sql);
	const log = new RoomLog(sql);
	const { directory } = host.context.services.get(AGENTS);
	await until(async () => directory.agent(guide)?.character);
	const key = (id: string) => channelKey(surface, id);
	const write = (id: string) =>
		log.append({
			room: key(id),
			text: "private hit",
			kind: "owner",
			author: owner,
		});
	async function request() {
		checks = reads.length = 0;
		return rest({ socket }, "tasks/sources?limit=100", {
			headers: { "x-task-principal": owner },
		});
	}
	return {
		parent,
		owner,
		sql,
		key,
		controls,
		excluded,
		reads,
		write,
		request,
		async open(origin: string = parent) {
			const thread = await threads.open(origin, "Same title");
			await write(thread.id);
			return thread.id;
		},
		async search() {
			const response = await request();
			expect(response.status).toBe(200);
			expect(checks).toBe(2);
			const page = (await response.json()) as WorkSourcesView;
			expect(page.more).toBe(false);
			return page.entries;
		},
		async stop() {
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}

describeDb("work search thread grants", () => {
	test("two live reads cost the same for 2 and 64 threads, without point queries", async () => {
		const app = await boot();
		try {
			const rooms: string[] = [];
			const counts = [];
			for (const size of [2, 64]) {
				while (rooms.length < size) rooms.unshift(app.key(await app.open()));
				const entries = await app.search();
				expect(entries.map((entry) => entry.room)).toEqual(rooms);
				expect(new Set(entries.map((entry) => entry.generation)).size).toBe(
					size,
				);
				counts.push({
					size,
					reads: app.reads.length,
					points: app.reads.filter((query) =>
						/WHERE\s+id\s*=\s*\?/i.test(query),
					).length,
				});
			}
			expect(counts).toEqual([
				{ size: 2, reads: 4, points: 0 },
				{ size: 64, reads: 4, points: 0 },
			]);
		} finally {
			await app.stop();
		}
	}, 30_000);

	test("same titles never confer access across surfaces, invalid keys or exclusions", async () => {
		const app = await boot();
		try {
			const keep = await app.open();
			await app.open(agentRoomKey("else", "guide"));
			await app.open(app.key(keep));
			const hiddenParent = app.key("group.hidden");
			await app.open(hiddenParent);
			app.excluded.add(hiddenParent);
			app.excluded.add(app.key(await app.open()));
			const invalid = `thread.bad-${crypto.randomUUID()}`;
			await app.sql`INSERT INTO web_threads(id,parent,title) VALUES (${invalid},${app.parent},'Same title')`;
			await app.write(invalid);
			expect((await app.search()).map((entry) => entry.room)).toEqual([
				app.key(keep),
			]);
		} finally {
			await app.stop();
		}
	}, 30_000);

	test("rechecks the grant and the scanned thread before delivering a hit", async () => {
		const app = await boot();
		try {
			const id = await app.open();
			async function denied() {
				const response = await app.request();
				expect([401, 403, 404]).toContain(response.status);
				expect(await response.text()).not.toContain("private hit");
			}
			expect(await app.search()).toHaveLength(1);
			app.controls.onRecheck = async () => {
				app.excluded.add(app.key(id));
			};
			await denied();
			app.excluded.clear();
			delete app.controls.onRecheck;
			app.controls.afterScan = async () => {
				await app.sql`UPDATE web_threads SET title='Renamed' WHERE id=${id}`;
			};
			await denied();
			delete app.controls.afterScan;
			expect((await app.search())[0]?.displayName).toBe("Renamed");
			app.controls.onRecheck = async () => {
				await app.sql`DELETE FROM principal_roles WHERE principal_id=${app.owner} AND role='owner'`;
			};
			await denied();
		} finally {
			await app.stop();
		}
	}, 30_000);
});
