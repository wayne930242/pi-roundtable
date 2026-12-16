import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	agentRoomKey,
	type ChannelKey,
	channelKey,
	groupRoomKey,
	SCHEDULES,
	taskLedger,
} from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import {
	START_OVER_TEXT,
	type WorkReceiversView,
	type WorkSourcesView,
} from "../api-types.ts";
import { admitAs, refuse, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { RoomLog } from "./room-log.ts";
import { WebThreads } from "./threads.ts";

const path = "tasks/receivers";
const teamId = crypto.randomUUID();
const suffix = teamId.slice(0, 8);
const surface = `desk-${suffix}`;
const owner = `owner-${suffix}`;
const alias = `alias-${suffix}`;
const other = `other-${suffix}`;
const main = `alpha-${suffix}`;
const names = [
	main,
	...["beta", "gamma", "bare", "hidden", "party"].map(
		(name) => `${name}-${suffix}`,
	),
];
const key = (name: string) => agentRoomKey(surface, `${name}-${suffix}`);
const room = key("alpha");
const secret = "not-a-searchable-field";
const headers = { "x-task-principal": owner };
const root = mkdtempSync(join(tmpdir(), "work-receivers-"));
const socket = join(root, "web.sock");

async function boot(enabled = true, schedules = true) {
	const controls: {
		hide?: string;
		reverify?: () => Promise<string>;
	} = {};
	let turns = 0;
	const host = await testHost({
		discord: false,
		config: {
			dataDir: root,
			team: { id: teamId },
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: [
					{
						name: "Owner",
						principal: owner,
						identities: [`desk:${owner}`, `desk:${alias}`],
					},
					{ name: "Other", principal: other, identities: [`desk:${other}`] },
				],
				members: { identities: ["desk:member"] },
			},
			agents: names.map((name) => ({
				name,
				displayName: name === main ? "Morning desk" : name,
				prompt: secret,
			})),
			coordinator: main,
		},
		plugins: [
			taskLedger(),
			webConsole({
				dataDir: root,
				assetDir: root,
				origin: ORIGIN,
				surface,
				admission: "access",
				panes: {
					owner: schedules
						? ["rooms", "schedules", "profile"]
						: ["rooms", "profile"],
					member: ["profile"],
				},
				appearance: { openCoordinator: enabled },
				async verifier(request) {
					const subject = controls.reverify
						? await controls.reverify()
						: request.headers.get("x-actor");
					return subject
						? admitAs({ provider: "desk", subject, name: subject })
						: refuse("signed out");
				},
				exclude: (id) => id === key("hidden") || id === controls.hide,
				features: {
					party: {
						contains: (id) => id === key("party"),
						list: async () => [],
					},
				},
			}),
			{
				name: "receiver-probe",
				setup: () => ({
					events: {
						turnStarted: () => {
							turns++;
						},
					},
				}),
			},
		],
	});
	const { services } = host.context;
	const { team, directory } = services.get(AGENTS);
	await until(async () => directory.agent(main)?.character);
	const sql = host.context.database();
	return {
		controls,
		team,
		sql,
		log: new RoomLog(sql),
		schedules: services.get(SCHEDULES),
		turns: () => turns,
		stop: () => host.stop(),
	};
}

function read(url: string, who = owner) {
	return rest({ socket }, url, {
		who,
		headers: { "x-task-principal": who === alias ? owner : who },
	});
}
async function get(url: string, who = owner) {
	const response = await read(url, who);
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toContain("no-store");
	const body = await response.text();
	expect(body).not.toContain(secret);
	return JSON.parse(body);
}
const list = (query = "", who = owner): Promise<WorkReceiversView> =>
	get(path + query, who);
const sources = (): Promise<WorkSourcesView> => get("tasks/sources");
async function denied(response: Response) {
	expect([400, 401, 403, 404]).toContain(response.status);
	expect(response.headers.get("cache-control")).toContain("no-store");
	const text = await response.text();
	for (const value of [secret, suffix, "entries", "Morning desk"])
		expect(text).not.toContain(value);
}

describeDb("empty work report destinations", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	const append = (
		room: string,
		text: string,
		kind: "system" | "agent" = "agent",
	) => app.log.append({ room, kind, author: "Desk", text });
	const divide = (room: string) => append(room, START_OVER_TEXT, "system");
	async function schedule(channel: ChannelKey, title: string, hour = 9) {
		const { id, recurrence, nextRun } = await app.schedules.create({
			channel,
			target: main,
			title,
			prompt: secret,
			precheckScript: secret,
			precheckTools: [],
			recurrence: { kind: "weekly", time: "09:00", weekdays: ["mon"] },
			nextRun: new Date(Date.UTC(2099, 0, 1, hour)),
			createdById: owner,
			createdByName: secret,
			createdTier: "owner",
		});
		return { id, title, recurrence, nextRun: nextRun.toISOString() };
	}
	beforeAll(async () => {
		writeFileSync(join(root, "index.html"), "<html></html>");
		app = await boot();
	}, 30000);
	afterAll(async () => {
		await app?.stop();
		rmSync(root, { recursive: true, force: true });
	});

	test("a restart leaves one read-only receiver for both schedules, then only the first real segment", async () => {
		const prior = await append(room, "previous report");
		const later = await schedule(room, "Closing", 17);
		const early = await schedule(room, "Review 10%_done");
		const before = await app.schedules.all();
		await divide(room);
		const boundary = await divide(room);
		const history = await sources();
		expect(history.entries).toMatchObject([
			{ segment: prior.id, current: false, readOnly: true, schedules: [] },
		]);
		const generation = history.entries[0]?.generation;
		if (!generation) throw new Error("missing prior generation");
		const expected: WorkReceiversView = {
			entries: [
				{
					room,
					generation,
					name: main,
					displayName: "Morning desk",
					kind: "agent",
					helper: false,
					readOnly: true,
					schedules: [early, later],
				},
			],
			more: false,
		};
		expect(await list()).toEqual(expected);
		for (const query of ["ALPHA", "morning", "10%_DONE"])
			expect(await list(`?query=${encodeURIComponent(query)}`)).toEqual(
				expected,
			);
		for (const query of [secret, "previous", "10abc_done", "10%xdone"])
			expect(
				(await list(`?query=${encodeURIComponent(query)}`)).entries,
			).toEqual([]);
		expect(await sources()).toEqual(history);
		expect((await get("tasks")).tasks).toEqual([]);
		expect(
			await app.sql`SELECT id FROM web_room_messages WHERE room=${room} AND id>${boundary.id}`,
		).toHaveLength(0);
		expect(
			await app.sql`SELECT 1 FROM web_room_reads WHERE principal_id=${owner}`,
		).toHaveLength(0);
		const report = await append(room, "first real report");
		expect(await list()).toEqual({ entries: [], more: false });
		expect((await sources()).entries).toMatchObject([
			{
				room,
				generation,
				segment: report.id,
				current: true,
				schedules: [early, later],
			},
			{ segment: prior.id, current: false, schedules: [] },
		]);
		expect(await app.schedules.all()).toEqual(before);
		expect(app.turns()).toBe(0);
	});

	test("only scheduled, readable rooms qualify, even without a first message; paging survives the cursor room's first report", async () => {
		await divide(room);
		await divide(key("bare"));
		const thread = await new WebThreads(app.sql).open(room, "Morning thread");
		for (const channel of [
			key("hidden"),
			key("party"),
			channelKey(surface, thread.id),
			agentRoomKey("else", main),
		])
			await schedule(channel, secret);
		for (const channel of [room, key("beta"), key("gamma")])
			await schedule(channel, "Monthly digest");
		const start = "?query=DIGEST&limit=1";
		const first = await list(start);
		expect(first).toMatchObject({ entries: [{ room }], more: true });
		expect(first.cursor).toBeString();
		const next = `${start}&cursor=${first.cursor}`;
		for (const query of [
			next.replace("DIGEST", "month"),
			`${next}&cursor=x`,
			`${next}x`,
			"?limit=101",
			"?limit=0",
			"?before=1",
			"?query=a&query=b",
			"?segment=1",
		])
			await denied(await read(path + query));
		await denied(await read(`tasks/sources${next}`));
		await denied(await read(path + next, alias));
		await denied(await read(path + next, other));
		expect((await list(start, other)).entries).toEqual(first.entries);
		app.controls.hide = key("gamma");
		try {
			await denied(await read(path + next));
		} finally {
			delete app.controls.hide;
		}
		await append(room, START_OVER_TEXT);
		const second = await list(next);
		expect(second).toMatchObject({
			entries: [{ room: key("beta") }],
			more: true,
		});
		expect(second.cursor).toBeString();
		expect(await list(`${start}&cursor=${second.cursor}`)).toEqual({
			entries: [expect.objectContaining({ room: key("gamma") })],
			more: false,
		});
		expect((await list()).entries.map((one) => one.room)).toEqual([
			key("beta"),
			key("gamma"),
		]);
	});

	test("rechecks the exact login, grant and exclusions before delivery; a report arriving during recheck wins", async () => {
		await schedule(key("beta"), "Grant check");
		expect((await list("?query=beta")).entries).toHaveLength(1);
		for (const who of ["", "member"]) await denied(await read(path, who));
		await denied(await rest({ socket }, path, { who: owner }));
		await denied(
			await rest({ socket }, path, { who: owner, headers, method: "POST" }),
		);
		await denied(await rest({ socket }, path, { who: other, headers }));
		for (const change of ["switch", "revoke", "hide", "report"]) {
			let reads = 0;
			app.controls.reverify = async () => {
				if (++reads === 1) return owner;
				if (change === "switch") return alias;
				if (change === "revoke")
					await app.sql`DELETE FROM principal_roles WHERE principal_id=${owner} AND role='owner'`;
				if (change === "hide") app.controls.hide = key("beta");
				if (change === "report") await append(key("beta"), "arrived");
				return owner;
			};
			try {
				if (change === "report")
					expect((await list("?query=beta")).entries).toEqual([]);
				else await denied(await read(path));
				expect(reads).toBeGreaterThan(1);
			} finally {
				delete app.controls.hide;
				delete app.controls.reverify;
				if (change === "revoke")
					await app.sql`INSERT INTO principal_roles(principal_id,role,source) VALUES (${owner},'owner','config') ON CONFLICT DO NOTHING`;
			}
		}
	});

	test("a reused group name cannot carry a cursor, a previous schedule or an old message into a new generation", async () => {
		const name = `pair-${suffix}`;
		const pair = groupRoomKey(surface, name);
		const create = () =>
			app.team.createGroup({
				name,
				displayName: "Pair",
				members: [main, `beta-${suffix}`],
			});
		await create();
		await schedule(pair, "Former group");
		const previous = (await list("?query=pair")).entries[0];
		expect(previous).toMatchObject({ room: pair, kind: "group" });
		await schedule(key("gamma"), "Other room");
		const first = await list("?limit=1");
		expect(first.cursor).toBeString();
		await append(pair, "Old group message");
		await app.team.archive(undefined, name);
		await app.team.remove(name);
		await create();
		await denied(await read(`${path}?cursor=${first.cursor}`));
		expect((await list("?query=pair")).entries).toEqual([]);
		const current = await schedule(pair, "New group");
		const fresh = (await list("?query=pair")).entries[0];
		expect(fresh?.generation).not.toEqual(previous?.generation);
		expect(fresh?.schedules).toEqual([current]);
		const message = await append(pair, "New group message");
		expect(
			(await sources()).entries.filter((entry) => entry.room === pair),
		).toMatchObject([{ segment: message.id, schedules: [current] }]);
	});

	test("a real segment cannot inherit a schedule left in a removed group's channel either", async () => {
		const name = `reused-${suffix}`;
		const pair = groupRoomKey(surface, name);
		const create = () =>
			app.team.createGroup({
				name,
				displayName: "Reused",
				members: [main, `beta-${suffix}`],
			});
		await create();
		const former = await schedule(pair, "Previous group schedule");
		await app.team.archive(undefined, name);
		await app.team.remove(name);
		await create();
		const first = await append(pair, "Replacement report");
		expect((await app.schedules.get(former.id))?.channel).toBe(pair);
		expect(
			(await sources()).entries.find((entry) => entry.segment === first.id)
				?.schedules,
		).toEqual([]);
	});

	test("a delayed divider from before this generation cannot hide a live receiver", async () => {
		const channel = key("bare");
		const scheduled = await schedule(channel, "Active channel");
		const first = await append(channel, "Current generation");
		await app.log.append({
			room: channel,
			kind: "system",
			author: "Desk",
			text: START_OVER_TEXT,
			at: new Date(0),
		});
		expect(
			(await sources()).entries.find((entry) => entry.segment === first.id),
		).toMatchObject({ current: true, schedules: [scheduled] });
		expect((await list("?query=bare")).entries).toEqual([]);
	});

	test("workspace opt-out hides the route; no schedule pane returns no receivers", async () => {
		await schedule(key("gamma"), "Unavailable schedule pane");
		await app.stop();
		app = await boot(false);
		await denied(await read(path));
		await app.stop();
		app = await boot(true, false);
		expect(await list()).toEqual({ entries: [], more: false });
	}, 30000);
});
