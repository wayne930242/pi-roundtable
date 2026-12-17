import { expect, spyOn, test } from "bun:test";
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
import { ReceiverSnapshots } from "./receiver-snapshots.ts";

test("receiver snapshots reject expired and evicted walks without reviving them", () => {
	const snapshots = new ReceiverSnapshots();
	const expires = Date.now() + 60_000;
	const small = new Set(["generation"]);
	const first = snapshots.save(small, expires);
	for (let i = 0; i < 255; ++i) snapshots.save(small, expires);
	expect(snapshots.read(first)).toEqual(small);
	const latest = snapshots.save(small, expires);
	expect(() => snapshots.read(first)).toThrow();
	const full = new Set(Array.from({ length: 65_536 }, (_, i) => String(i)));
	const last = snapshots.save(full, expires);
	expect(() => snapshots.read(latest)).toThrow();
	expect(() => snapshots.save(new Set([...full, "extra"]), expires)).toThrow();
	expect(snapshots.read(last).size).toBe(full.size);
	const clock = spyOn(Date, "now").mockReturnValue(expires);
	try {
		expect(() => snapshots.read(last)).toThrow();
	} finally {
		clock.mockRestore();
	}
	expect(() => snapshots.read(last)).toThrow();
});

describeDb("receiver grant visibility", () => {
	test("a group inserted before the search but committed at recheck waits for a new search", async () => {
		const id = crypto.randomUUID();
		const suffix = id.slice(0, 8);
		const owner = `owner-${suffix}`;
		const surface = `desk-${suffix}`;
		const main = `alpha-${suffix}`;
		const members = [main, `beta-${suffix}`];
		const existing = `pair-${suffix}`;
		const late = `zulu-${suffix}`;
		const group = groupRoomKey(surface, late);
		const rooms = [
			...members.map((name) => agentRoomKey(surface, name)),
			groupRoomKey(surface, existing),
		];
		const dataDir = mkdtempSync(join(tmpdir(), "receiver-commit-"));
		const socket = join(dataDir, "web.sock");
		writeFileSync(join(dataDir, "index.html"), "<html></html>");
		let reads = 0;
		let onRecheck: (() => Promise<void>) | undefined;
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
						if (++reads === 2) await onRecheck?.();
						return admitAs({ provider: "desk", subject: owner, name: owner });
					},
				}),
			],
		});
		try {
			const { services } = host.context;
			const { team } = services.get(AGENTS);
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
			const create = (name: string) =>
				team.createGroup({ name, displayName: name, members });
			await create(existing);
			for (const room of rooms) await schedule(room);
			async function request(cursor?: string, limit = 1) {
				reads = 0;
				const params = cursor ? `&cursor=${cursor}` : "";
				const response = await rest(
					{ socket },
					`tasks/receivers?limit=${limit}${params}`,
					{
						who: owner,
						headers: { "x-task-principal": owner },
					},
				);
				expect(response.headers.get("cache-control")).toContain("no-store");
				return response;
			}
			async function page(
				cursor?: string,
				limit = 1,
			): Promise<WorkReceiversView> {
				const response = await request(cursor, limit);
				expect(response.status).toBe(200);
				expect(reads).toBe(2);
				return JSON.parse(await response.text());
			}

			// Keep the directory and surface binding, but let a separate connection
			// control exactly when the group's database row becomes visible.
			await create(late);
			await sql`DELETE FROM agent_groups WHERE guild_id=${id} AND name=${late}`;
			const writer = await sql.reserve();
			let committed = false;
			let first: WorkReceiversView;
			try {
				await writer`BEGIN`;
				await writer`INSERT INTO agent_groups (guild_id, name, display_name, members, host)
					VALUES (${id}, ${late}, ${late}, ${members.join(",")}, ${main})`;
				onRecheck = async () => {
					await writer`COMMIT`;
					committed = true;
					await schedule(group);
				};
				first = await page();
			} finally {
				onRecheck = undefined;
				if (!committed) await writer`ROLLBACK`;
				writer.release();
			}
			expect(first.cursor).toBeString();
			const second = await page(first.cursor);
			expect(second.cursor).toBeString();
			const third = await page(second.cursor);
			expect(third.more).toBe(false);
			expect(third.cursor).toBeUndefined();
			expect(
				[first, second, third].flatMap((p) => p.entries.map((e) => e.room)),
			).toEqual(rooms);
			const fresh = await page(undefined, 100);
			expect(fresh.entries.map((e) => e.room)).toEqual([...rooms, group]);

			// Even an unseen room must still match both grant reads.
			onRecheck = async () => {
				await team.updateGroup(existing, { displayName: "Renamed" });
			};
			expect((await request(first.cursor)).status).toBe(404);
			expect(reads).toBe(2);
			onRecheck = undefined;
			expect((await request(first.cursor)).status).toBe(404);
			await team.updateGroup(existing, { displayName: existing });
			await team.archive(undefined, existing);
			await team.remove(existing);
			expect((await request(first.cursor)).status).toBe(404);
			await create(existing);
			expect((await request(first.cursor)).status).toBe(404);
		} finally {
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		}
	}, 30000);
});
