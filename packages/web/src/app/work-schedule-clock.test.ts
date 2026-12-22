import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, groupRoomKey, SCHEDULES, taskLedger } from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import type { WorkReceiversView, WorkSourcesView } from "../api-types.ts";
import { admitAs, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { RoomLog } from "./room-log.ts";
import type { WorkRoom } from "./work-access.ts";
import { workReports } from "./work-reports.ts";

const id = crypto.randomUUID();
const suffix = id.slice(0, 8);
const owner = `owner-${suffix}`;
const surface = `desk-${suffix}`;
const guide = `guide-${suffix}`;
const members = [guide, `peer-${suffix}`];
const name = `pair-${suffix}`;
const room = groupRoomKey(surface, name);
const born = "2026-01-01T00:00:00.123500Z";
const group: WorkRoom = {
	room,
	name,
	born,
	kind: "group",
	displayName: name,
	helper: false,
	origin: null,
	generation: "replacement",
};
const scope = new Map([[room, group]]);
const keys = new Set([room]);

async function boot(dataDir: string, socket: string) {
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	return testHost({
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
			agents: members.map((name) => ({
				name,
				displayName: name,
				prompt: name,
			})),
			coordinator: guide,
		},
		plugins: [
			taskLedger(),
			webConsole({
				dataDir,
				assetDir: dataDir,
				origin: ORIGIN,
				surface,
				panes: ["rooms", "schedules"],
				appearance: { openCoordinator: true },
				verifier: () =>
					admitAs({ provider: "desk", subject: owner, name: owner }),
			}),
		],
	});
}

test("every microsecond of the birth millisecond follows the inclusive cutoff", async () => {
	const rows = Array.from({ length: 1000 }, (_, us) => ({
		id: us + 1,
		channel: room,
		title: String(us),
		recurrence: { kind: "once" as const, date: "2099-01-01", time: "09:00" },
		nextRun: new Date(Date.UTC(2099, 0, 1)),
		createdAt: `2026-01-01T00:00:00.123${String(us).padStart(3, "0")}Z`,
	}));
	const schedules = { summaries: async () => rows, all: async () => [] };
	const reports = await workReports({ schedules }, scope, keys);
	expect(reports.get(room)?.map(({ id }) => id)).toEqual(
		rows.slice(500).map(({ id }) => id),
	);
});

describeDb("schedule creation time", () => {
	test("a reused group shows only its own schedules before and after the first report", async () => {
		const root = mkdtempSync(join(tmpdir(), "schedule-clock-"));
		const socket = join(root, "web.sock");
		const host = await boot(root, socket);
		try {
			const sql = host.context.database();
			const { services } = host.context;
			const { team, directory } = services.get(AGENTS);
			const schedules = services.get(SCHEDULES);
			for (const member of members)
				await until(async () => directory.agent(member)?.character);
			const create = () =>
				team.createGroup({ name, displayName: name, members });
			async function schedule(offset: number) {
				const { id, title, recurrence, nextRun } = await schedules.create({
					channel: room,
					target: guide,
					title: `Report ${offset}`,
					prompt: "Private prompt",
					recurrence: { kind: "weekly", time: "09:00", weekdays: ["mon"] },
					nextRun: new Date(Date.UTC(2099, 0, 1)),
					createdById: owner,
					createdByName: owner,
					createdTier: "owner",
				});
				await sql`UPDATE schedules SET created_at=${born}::timestamptz + ${offset}::int * interval '1 microsecond' WHERE id=${id}`;
				return { id, title, recurrence, nextRun: nextRun.toISOString() };
			}
			async function read(path: string) {
				const response = await rest({ socket }, `tasks/${path}`, {
					headers: { "x-task-principal": owner },
				});
				expect(response.status).toBe(200);
				return (await response.json()) as WorkReceiversView | WorkSourcesView;
			}

			await create();
			await schedule(-1000);
			const former = await schedule(-100);
			await team.archive(undefined, name);
			await team.remove(name);
			await create();
			await sql`UPDATE agent_groups SET created_at=${born} WHERE guild_id=${id} AND name=${name}`;
			expect((await read("receivers")).entries).toEqual([]);
			const fresh = await schedule(100);
			const summaries = await schedules.summaries?.();
			expect(summaries?.find((item) => item.id === fresh.id)).toEqual({
				...fresh,
				channel: room,
				nextRun: new Date(fresh.nextRun),
				createdAt: "2026-01-01T00:00:00.123600Z",
			});
			for (const item of [former, fresh])
				expect((await schedules.get(item.id))?.createdAt).toEqual(
					new Date(born),
				);
			// A Date-only host still accepts the whole birth millisecond, not the prior one.
			const legacy = await workReports(
				{ schedules: { all: () => schedules.all() } },
				scope,
				keys,
			);
			expect(legacy.get(room)).toEqual([former, fresh]);
			const empty = await read("receivers");
			const report = await new RoomLog(sql).append({
				room,
				kind: "agent",
				author: guide,
				text: "First report",
			});
			const populated = await read("sources");
			expect((await read("receivers")).entries).toEqual([]);
			expect(populated.entries).toMatchObject([{ room, segment: report.id }]);
			const atBirth = await schedule(0);
			const afterTie = await read("sources");
			expect([
				empty.entries[0]?.schedules,
				populated.entries[0]?.schedules,
				afterTie.entries[0]?.schedules,
			]).toEqual([[fresh], [fresh], [fresh, atBirth]]);
			const toggle = (paused: boolean) =>
				rest({ socket }, `schedules/${fresh.id}`, {
					method: "PATCH",
					body: JSON.stringify({ paused }),
					headers: { "content-type": "application/json" },
				});
			expect((await toggle(true)).status).toBe(200);
			const linked = async () =>
				(await read("sources")).entries[0]?.schedules.find(
					(s) => s.id === fresh.id,
				);
			expect(await linked()).toEqual({ ...fresh, paused: true, nextRun: null });
			expect((await toggle(false)).status).toBe(200);
			expect((await linked())?.nextRun).toBeString();
		} finally {
			await host.stop();
			rmSync(root, { recursive: true, force: true });
		}
	}, 30_000);
});
