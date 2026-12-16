import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	agentRoomKey,
	type ChannelKey,
	groupRoomKey,
	SCHEDULES,
	taskLedger,
} from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import type { WorkReceiversView } from "../api-types.ts";
import { admitAs, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";

describeDb("receiver snapshot", () => {
	test("a group created during the first recheck only enters a new walk", async () => {
		const id = crypto.randomUUID();
		const suffix = id.slice(0, 8);
		const owner = `owner-${suffix}`;
		const surface = `desk-${suffix}`;
		const main = `alpha-${suffix}`;
		const members = [main, `beta-${suffix}`, `gamma-${suffix}`];
		const rooms = members.map((name) => agentRoomKey(surface, name));
		const name = `zulu-${suffix}`;
		const group = groupRoomKey(surface, name);
		const dataDir = mkdtempSync(join(tmpdir(), "receiver-snapshot-"));
		const socket = join(dataDir, "web.sock");
		writeFileSync(join(dataDir, "index.html"), "<html></html>");
		let recheck: (() => Promise<void>) | undefined;
		const host = await testHost({
			discord: false,
			config: {
				dataDir,
				team: { id },
				http: { publicUrl: ORIGIN, socketPath: socket },
				access: {
					owners: [
						{ name: "Owner", principal: owner, identities: [`desk:${owner}`] },
					],
				},
				agents: members.map((name) => ({
					name,
					displayName: name,
					prompt: "test",
				})),
				coordinator: main,
			},
			plugins: [
				taskLedger(),
				webConsole({
					dataDir,
					assetDir: dataDir,
					origin: ORIGIN,
					surface,
					admission: "access",
					panes: {
						owner: ["rooms", "schedules", "profile"],
						member: ["profile"],
					},
					appearance: { openCoordinator: true },
					async verifier() {
						await recheck?.();
						return admitAs({ provider: "desk", subject: owner, name: owner });
					},
				}),
			],
		});
		try {
			const { services } = host.context;
			const { team } = services.get(AGENTS);
			// Boot provisions agents asynchronously. Earlier schedules belong to no live generation.
			const sql = host.context.database();
			await until(async () => {
				const rows =
					await sql`SELECT name FROM agents WHERE guild_id=${id} AND status='active'`;
				return rows.length === members.length ? rows : undefined;
			});
			const schedule = (channel: ChannelKey) =>
				services.get(SCHEDULES).create({
					channel,
					target: main,
					title: "Morning",
					prompt: "Report",
					precheckTools: [],
					recurrence: { kind: "weekly", time: "09:00", weekdays: ["mon"] },
					nextRun: new Date(Date.UTC(2099, 0, 1)),
					createdById: owner,
					createdByName: owner,
					createdTier: "owner",
				});
			for (const room of rooms) await schedule(room);
			let reads = 0;
			recheck = async () => {
				if (++reads !== 2) return;
				await team.createGroup({ name, displayName: name, members });
				await schedule(group);
			};
			async function page(params: string): Promise<WorkReceiversView> {
				const response = await rest({ socket }, `tasks/receivers${params}`, {
					who: owner,
					headers: { "x-task-principal": owner },
				});
				expect(response.status).toBe(200);
				return JSON.parse(await response.text());
			}
			const first = await page("?limit=1");
			expect(reads).toBe(2);
			expect(first.cursor).toBeString();
			const second = await page(`?limit=1&cursor=${first.cursor}`);
			expect(second.cursor).toBeString();
			const last = await page(`?limit=1&cursor=${second.cursor}`);
			expect(last.more).toBe(false);
			expect(
				[first, second, last].flatMap((p) => p.entries.map((e) => e.room)),
			).toEqual(rooms);
			expect((await page("")).entries.map((e) => e.room)).toContain(group);
		} finally {
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		}
	}, 30000);
});
