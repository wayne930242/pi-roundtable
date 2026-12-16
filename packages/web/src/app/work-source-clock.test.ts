import {
	afterAll,
	beforeAll,
	expect,
	setSystemTime,
	spyOn,
	test,
} from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import {
	AGENTS,
	agentRoomKey,
	groupRoomKey,
	IDENTITY,
	taskLedger,
} from "pi-roundtable";
import { describeDb, testDatabaseUrl, testHost } from "pi-roundtable/testing";
import type {
	ArchivedHistoryView,
	ArchivedMessagesView,
} from "../api-types.ts";
import { admitAs, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { RoomLog } from "./room-log.ts";

const teamId = crypto.randomUUID();
const suffix = teamId.slice(0, 8);
const owner = `clock-${suffix}`;
const surface = `desk-${suffix}`;
const guide = `guide-${suffix}`;
const members = [guide, `peer-${suffix}`];
const headers = { "x-task-principal": owner };
const millisecond = "2026-01-01T00:00:00.123";
const born = `${millisecond}017Z`;

// Freeze both resolutions only for the synchronous call, never while awaiting SQL.
function during<T>(fraction: string, write: () => T): T {
	const instant = Temporal.Instant.from(`${millisecond}${fraction}Z`);
	setSystemTime(instant.epochMilliseconds);
	const clock = spyOn(Temporal.Now, "instant").mockReturnValue(instant);
	try {
		return write();
	} finally {
		clock.mockRestore();
		setSystemTime();
	}
}

async function boot(dataDir: string) {
	const socket = join(dataDir, "web.sock");
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: teamId },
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
				panes: ["rooms"],
				appearance: { openCoordinator: true },
				archivedHistoryOwnerId: owner,
				verifier: () =>
					admitAs({ provider: "desk", subject: owner, name: owner }),
			}),
		],
	});
	const { services } = host.context;
	const { team, directory } = services.get(AGENTS);
	const sql = host.context.database();
	return { socket, services, team, directory, sql, stop: () => host.stop() };
}

describeDb("room names reused within one millisecond", () => {
	const root = mkdtempSync(join(tmpdir(), "source-clock-"));
	let app: Awaited<ReturnType<typeof boot>>;
	let pool: SQL;
	let log: RoomLog;
	beforeAll(async () => {
		app = await boot(root);
		pool = new SQL(testDatabaseUrl, { max: 1 });
		log = new RoomLog(pool);
		await until(async () => app.directory.agent(guide)?.character);
	}, 30_000);
	afterAll(async () => {
		await pool?.close();
		await app?.stop();
		rmSync(root, { recursive: true, force: true });
	});

	for (const group of [true, false]) {
		const path = group ? "tasks/sources" : "archive/history";
		const name = `${group ? "pair" : "retired"}-${suffix}`;
		const room = (group ? groupRoomKey : agentRoomKey)(surface, name);
		test(`${path}: a delayed old write stays out, the new first message is searchable and readable`, async () => {
			const { services, team, sql } = app;
			const by = await services.get(IDENTITY).speakerFor(owner);
			async function create() {
				const spec = { name, displayName: name };
				if (group) await team.createGroup({ ...spec, members });
				else {
					await team.createAgent(by, { ...spec, prompt: name });
					await until(async () => app.directory.agent(name)?.character);
				}
			}
			const write = (text: string) => {
				const line = { room, author: "Owner", kind: "owner" as const, text };
				return group
					? log.append(line)
					: log.appendOnce({ ...line, reference: text }).then((r) => r.message);
			};
			await create();
			// The pool can't execute this INSERT until after the key has been reused.
			const held = await pool.reserve();
			const old = during("016999", () => write("former"));
			try {
				await team.archive(undefined, name);
				await team.remove(name);
				await create();
				if (group)
					await sql`UPDATE agent_groups SET created_at=${born} WHERE guild_id=${teamId} AND name=${name}`;
				else
					await sql`UPDATE agents SET created_at=${born} WHERE guild_id=${teamId} AND name=${name}`;
			} finally {
				held.release();
				await old;
			}
			const first = await during("999999", () => write("replacement"));
			if (!group) await team.archive(undefined, name);
			const response = await rest(app, path, { headers });
			expect(response.status).toBe(200);
			const { entries } = (await response.json()) as ArchivedHistoryView;
			expect(entries).toMatchObject([
				{ room, segment: first.id, message: first.id, preview: first.text },
			]);
			const url = `${path}/${encodeURIComponent(room)}?generation=${entries[0]?.generation}&segment=${first.id}`;
			const detail = await rest(app, url, { headers });
			expect(detail.status).toBe(200);
			const page = (await detail.json()) as ArchivedMessagesView;
			expect(page.messages).toEqual([first]);
			expect(first.at).toBe(`${millisecond}Z`);
			expect(entries[0]?.at).toBe(first.at);
			expect(await log.get(room, first.id)).toEqual(first);
			expect(
				await sql`SELECT (extract(epoch FROM created_at - ${born}::timestamptz) * 1000000)::int AS us
				FROM web_room_messages WHERE room=${room} ORDER BY id`,
			).toEqual([{ us: -1 }, { us: 982 }]);
		});
	}

	test("imports keep their times, retries keep the first row and retention uses the same strict cutoff", async () => {
		const room = `${surface}:inbox.sample`;
		const line = {
			room,
			author: "Pat",
			kind: "owner" as const,
			text: "import",
		};
		const at = new Date("2020-01-01T01:02:03.456Z");
		const earlier = new Date(at.getTime() - 1);
		const older = await log.append({ ...line, at: earlier });
		expect(older.at).toBe(earlier.toISOString());
		const once = { ...line, reference: "original" };
		const saved = await log.appendOnce({ ...once, at });
		expect(saved.created).toBe(true);
		expect(saved.message.at).toBe(at.toISOString());
		expect(await log.appendOnce(once)).toEqual({
			created: false,
			message: saved.message,
		});
		expect(await log.sweepKind(room, at)).toEqual([older]);
		expect(await log.get(room, saved.message.id)).toEqual(saved.message);
	});
});
