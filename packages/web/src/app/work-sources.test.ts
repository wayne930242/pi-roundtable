import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	agentRoomKey,
	channelKey,
	groupRoomKey,
	SCHEDULES,
	taskLedger,
} from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import type { RoomMessage } from "../api-types.ts";
import { START_OVER_TEXT } from "../api-types.ts";
import { admitAs, refuse, WEB_APP, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { FileDir } from "./files.ts";
import { RoomLayout } from "./layout.ts";
import { RoomLog } from "./room-log.ts";
import { WebThreads } from "./threads.ts";

const teamId = crypto.randomUUID();
const suffix = teamId.slice(0, 8);
const surface = `desk-${suffix}`;
const main = `main-${suffix}`;
const peer = `peer-${suffix}`;
const group = `pair-${suffix}`;
const helper = `helper-${suffix}`;
const shadow = `shared-${suffix}`;
const retired = `old-${suffix}`;
const party = `party-${suffix}`;
const excluded = `excluded-${suffix}`;
const key = (name: string) => agentRoomKey(surface, name);
const room = key(main);
const pair = groupRoomKey(surface, group);
const principal = (who: string) => `work-${suffix}-${who}`;
const owner = principal("owner");
const headers = { "x-task-principal": encodeURIComponent(owner) };
const path = "tasks/sources";
const privateText = "not-for-this-search";
const phrase = "Old 10%_done 🎯";
const nextRun = new Date("2099-07-01T09:00:00.000Z");

interface Entry {
	room: string;
	generation: string;
	segment: number;
	message: number;
	parent?: { room: string; generation: string; segment: number };
	schedules: unknown[];
}
function link({ room, generation, segment }: Entry) {
	return { room, generation, segment };
}
function detail(entry: Entry, extra = "") {
	return `${path}/${encodeURIComponent(entry.room)}?generation=${entry.generation}&segment=${entry.segment}${extra}`;
}

async function boot(dataDir: string, enabled: boolean) {
	const socket = join(dataDir, "web.sock");
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	const controls: {
		reverify?: () => Promise<string>;
		gate?: boolean;
		hide?: boolean;
	} = {};
	let turns = 0;
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: teamId },
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: ["owner", "other"].map((name) => ({
					name,
					principal: principal(name),
					identities: [`work:${principal(name)}`],
				})),
				members: { identities: [`work:${principal("member")}`] },
				admins: { identities: [`work:${principal("admin")}`] },
			},
			agents: [main, peer, shadow, retired, party, excluded].map((name) => ({
				name,
				displayName: "Same name",
				prompt: privateText,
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
				appearance: { openCoordinator: enabled },
				archivedHistoryOwnerId: owner,
				async verifier(request) {
					let name = request.headers.get("x-actor");
					if (name === "owner" && controls.reverify)
						name = await controls.reverify();
					return name
						? admitAs({ provider: "work", subject: principal(name), name })
						: refuse("signed out");
				},
				exclude: (id) =>
					id === key(excluded) || (id === room && !!controls.hide),
				features: {
					party: { contains: (id) => id === key(party), list: async () => [] },
				},
			}),
			{
				name: "work-probe",
				requires: [WEB_APP],
				setup({ services }) {
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async () => !controls.gate,
					});
					return {
						events: {
							turnStarted: () => {
								turns++;
							},
						},
					};
				},
			},
		],
	});
	const { services } = host.context;
	const sql = host.context.database();
	const server = services.get(AGENTS);
	await until(async () => server.directory.agent(main)?.character);
	return {
		socket,
		sql,
		controls,
		server,
		services,
		team: server.team,
		log: new RoomLog(sql),
		threads: new WebThreads(sql),
		layout: new RoomLayout(sql),
		schedules: services.get(SCHEDULES),
		turns: () => turns,
		stop: () => host.stop(),
	};
}

async function denied(response: Response) {
	expect([400, 401, 403, 404]).toContain(response.status);
	expect(response.headers.get("cache-control")).toContain("no-store");
	const body = await response.text();
	for (const secret of [privateText, phrase, "Current report", "Same name"])
		expect(body).not.toContain(secret);
}

describeDb("work sources in an opted-in owner workspace", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	const root = mkdtempSync(join(tmpdir(), "work-sources-"));
	const files = new FileDir(join(root, "web", "files"));
	const kept = files.put("kept.txt", "text/plain", Buffer.from("kept"));
	const expired = { ...kept, id: crypto.randomUUID(), name: privateText };
	let first: RoomMessage;
	let hit: RoomMessage;
	let now: RoomMessage;
	let thread: RoomMessage;
	let orphan: RoomMessage;
	let child: RoomMessage;
	let together: RoomMessage;
	let divider: RoomMessage;
	const write = (text: string, key: string = room) =>
		app.log.append({ room: key, kind: "owner", author: "Owner", text });
	const divide = () =>
		app.log.append({
			room,
			kind: "system",
			author: "App",
			text: START_OVER_TEXT,
		});
	beforeAll(async () => {
		app = await boot(root, false);
		try {
			await denied(await rest(app, path, { headers }));
			await app.log.append({
				room,
				kind: "owner",
				author: "Former",
				text: privateText,
				at: new Date(0),
			});
			first = await write("First");
			hit = await write(phrase);
			await write(START_OVER_TEXT);
			await app.sql`INSERT INTO agents (guild_id,name,display_name,prompt,avatar_prompt,parent,origin)
				VALUES (${teamId},${helper},'Assistant',${privateText},'',${main},${room}),
				(${crypto.randomUUID()},${shadow},'Foreign','', '',NULL,NULL)`;
			await app.team.createGroup({
				name: group,
				displayName: "Same name",
				members: [main, peer],
			});
			await app.team.archive(undefined, retired);
		} finally {
			await app.stop();
		}
		app = await boot(root, true);
		divider = await divide();
		await divide();
		now = await app.log.append({
			room,
			kind: "agent",
			agent: main,
			author: "Runner",
			text: "Current report",
			files: [kept, expired],
		});
		child = await write("Helper answer", key(helper));
		together = await write("Round", pair);
		const closed = await app.threads.open(room, "Discussion");
		await app.threads.close(closed.id);
		await app.threads.dismiss(closed.id);
		thread = await write("Closed", channelKey(surface, closed.id));
		const lost = await app.threads.open(key("removed"), "Separate");
		orphan = await write("Open", channelKey(surface, lost.id));
		for (const id of [
			key("removed"),
			key(shadow),
			key(party),
			key(excluded),
			key(retired),
			agentRoomKey("else", main),
			`agenttask:${crypto.randomUUID()}`,
			`${surface}:host.example`,
		])
			await write(privateText, id);
		for (const [title, channel] of [
			["Later", room],
			["Sooner", room],
			[privateText, key(excluded)],
			[privateText, channelKey(surface, closed.id)],
		] as const) {
			await app.schedules.create({
				title,
				channel,
				target: main,
				prompt: privateText,
				precheckScript: privateText,
				precheckTools: [],
				recurrence: { kind: "weekly", weekdays: ["mon"], time: "09:00" },
				nextRun: new Date(
					nextRun.getTime() + (title === "Later" ? 3600000 : 0),
				),
				createdById: owner,
				createdByName: "Owner",
				createdTier: "owner",
			});
		}
		await app.layout.change(
			(layout) => ({
				...layout,
				pins: [...layout.pins, room],
				hidden: [...layout.hidden, pair],
				folders: [
					...layout.folders,
					{ id: `folder.${teamId}`, name: "Desk", rooms: [pair] },
				],
			}),
			owner,
		);
	}, 30000);
	afterAll(async () => {
		await app?.stop();
		rmSync(root, { recursive: true, force: true });
	});
	async function get(url = path, who = "owner") {
		const res = await rest(app, url, {
			who,
			headers: { "x-task-principal": encodeURIComponent(principal(who)) },
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("cache-control")).toContain("no-store");
		const body = await res.text();
		expect(body).not.toContain(privateText);
		return JSON.parse(body);
	}
	const search = (
		query = "",
		who = "owner",
	): Promise<{ entries: Entry[]; more: boolean; cursor?: string }> =>
		get(path + query, who);
	async function find(id: number) {
		const entry = (await search()).entries.find((one) => one.segment === id);
		if (!entry) throw new Error(`missing ${id}`);
		return entry;
	}
	const page = (
		entry: Entry,
		extra = "",
	): Promise<{
		messages: RoomMessage[];
		current: boolean;
		readOnly: boolean;
		schedules: unknown[];
	}> => get(detail(entry, extra));

	test("searches only authorized nonempty segments in hit order, with a scoped paging cursor", async () => {
		const result = await search();
		expect(result.entries.map((e) => e.segment)).toEqual([
			orphan.id,
			thread.id,
			together.id,
			child.id,
			now.id,
			first.id,
		]);
		expect(result.more).toBe(false);
		expect(await search("?limit=2")).toEqual({
			entries: result.entries.slice(0, 2),
			more: true,
			cursor: expect.any(String),
		});
		expect(await search(`?limit=4&before=${thread.id}`)).toEqual({
			entries: result.entries.slice(2),
			more: false,
		});
		expect(
			(await search("?query=same%20NAME")).entries.map((e) => e.segment),
		).toEqual([together.id, now.id, first.id]);
		expect(
			(await search(`?query=${encodeURIComponent(phrase.toUpperCase())}`))
				.entries,
		).toMatchObject([
			{
				room,
				segment: first.id,
				message: hit.id,
				preview: phrase,
				current: false,
				readOnly: true,
				schedules: [],
			},
		]);
		expect((await search(`?query=${privateText}`)).entries).toEqual([]);
		await denied(await rest(app, `${path}?before=${divider.id}`, { headers }));
	});
	test("keeps explicit child origins on their exact segment and dismissed threads off the room list", async () => {
		const history = await find(first.id);
		const current = await find(now.id);
		expect(await find(child.id)).toMatchObject({
			kind: "agent",
			helper: true,
			parent: link(history),
		});
		expect(await find(together.id)).toMatchObject({
			kind: "group",
			readOnly: false,
			current: true,
			hidden: true,
			folder: { id: `folder.${teamId}`, name: "Desk" },
		});
		expect(await find(thread.id)).toMatchObject({
			kind: "thread",
			readOnly: true,
			closed: true,
			dismissed: true,
			parent: link(current),
			schedules: [],
		});
		expect(await find(orphan.id)).not.toHaveProperty("parent");
		expect(await page(await find(thread.id))).toMatchObject({
			readOnly: true,
			dismissed: true,
			messages: [thread],
		});
		expect(
			(await app.threads.list()).some(
				(e) => channelKey(surface, e.id) === thread.room,
			),
		).toBe(false);
	});
	test("only current receivers show schedules; history preserves file expiry, pins and unread without writing receipts or waking anyone", async () => {
		const before = await app.schedules.all();
		const layout = await app.layout.view();
		const current = await find(now.id);
		expect(current).toMatchObject({
			kind: "agent",
			current: true,
			readOnly: false,
			pin: layout.pins.indexOf(room),
			unread: 1,
			schedules: [
				{ title: "Sooner", nextRun: nextRun.toISOString() },
				{ title: "Later" },
			],
		});
		expect(current.schedules).toHaveLength(2);
		expect(await page(current)).toMatchObject({
			messages: [{ ...now, files: [kept], expiredFiles: 1 }],
			schedules: current.schedules,
		});
		expect(await page(await find(first.id))).toMatchObject({
			schedules: [],
			readOnly: true,
			current: false,
		});
		expect(await (await rest(app, `files/${kept.id}`)).text()).toBe("kept");
		expect((await rest(app, `files/${expired.id}`)).status).toBe(404);
		expect(await app.schedules.all()).toEqual(before);
		expect(await app.layout.view()).toEqual(layout);
		expect(
			await app.sql`SELECT 1 FROM web_room_reads WHERE principal_id=${owner}`,
		).toHaveLength(0);
		expect(app.turns()).toBe(0);
	});
	test("pages to the selected hit, never to a different room or segment", async () => {
		const entry = await find(first.id);
		expect(await page(entry, `&message=${hit.id}&limit=1`)).toMatchObject({
			messages: [hit],
			more: true,
			newer: true,
		});
		expect((await page(entry, `&before=${hit.id}`)).messages).toEqual([first]);
		expect(
			(await page(entry, `&after=${hit.id}`)).messages.map((m) => m.text),
		).toEqual([START_OVER_TEXT]);
		for (const url of [
			detail(entry, `&after=${now.id}`),
			detail({ ...entry, segment: hit.id }),
			detail({ ...entry, room: pair }),
			detail({ ...entry, room: key(retired) }),
			detail(entry, "&segment=1"),
			detail(entry, "&message=0"),
			`${path}?limit=101`,
			`${path}?query=a&query=b`,
		])
			await denied(await rest(app, url, { headers }));
	});
	test("shared owner rooms do not confer archive rights or survive a lost session, grant, gate or exclusion", async () => {
		expect((await search("", "other")).entries).toHaveLength(6);
		await denied(
			await rest(app, "archive/history", {
				who: "other",
				headers: { "x-task-principal": principal("other") },
			}),
		);
		for (const url of [path, detail(await find(now.id))]) {
			for (const who of ["", "member", "admin", "other"])
				await denied(await rest(app, url, { headers, who }));
			await denied(await rest(app, url));
			await denied(await rest(app, url, { headers, method: "POST" }));
			for (const action of ["switch", "expire", "revoke", "gate", "exclude"]) {
				let count = 0;
				app.controls.reverify = async () => {
					if (++count === 1) return "owner";
					if (action === "revoke")
						await app.sql`DELETE FROM principal_roles WHERE principal_id=${owner} AND role='owner'`;
					if (action === "gate") app.controls.gate = true;
					if (action === "exclude") app.controls.hide = true;
					return action === "switch"
						? "other"
						: action === "expire"
							? ""
							: "owner";
				};
				try {
					await denied(await rest(app, url, { headers }));
					expect(count).toBeGreaterThan(1);
				} finally {
					delete app.controls.reverify;
					delete app.controls.gate;
					delete app.controls.hide;
					if (action === "revoke")
						await app.sql`INSERT INTO principal_roles(principal_id,role,source) VALUES (${owner},'owner','config') ON CONFLICT DO NOTHING`;
				}
			}
		}
	});
	test("a trailing divider ends the current segment immediately; its bookmark stays on history", async () => {
		const current = await find(now.id);
		await divide();
		expect(await page(current)).toMatchObject({
			current: false,
			readOnly: true,
			schedules: [],
			messages: [{ id: now.id }],
		});
		expect((await search()).entries.filter((e) => e.schedules.length)).toEqual(
			[],
		);
		const next = await write("Later report");
		expect((await find(next.id)).schedules).toHaveLength(2);
		expect((await page(current)).messages.map((m) => m.id)).toEqual([now.id]);
		expect((await find(thread.id)).parent).toEqual(link(current));
	});
	test("a recreated group cannot inherit a key, text or child by matching names", async () => {
		const previous = await find(together.id);
		const old = await app.threads.open(pair, "Before removal");
		const oldMessage = await write("Independent", channelKey(surface, old.id));
		await app.team.archive(undefined, group);
		await denied(await rest(app, detail(previous), { headers }));
		await app.team.remove(group);
		await app.team.createGroup({
			name: group,
			displayName: "Same name",
			members: [main, peer],
		});
		const replacement = await write("Replacement", pair);
		const fresh = await find(replacement.id);
		expect(fresh.generation).not.toEqual(previous.generation);
		await denied(await rest(app, detail(previous), { headers }));
		expect((await page(fresh)).messages).toEqual([replacement]);
		expect(await find(oldMessage.id)).not.toHaveProperty("parent");
	});
});
