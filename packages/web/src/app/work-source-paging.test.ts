import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	agentRoomKey,
	channelKey,
	IDENTITY,
	taskLedger,
} from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import { START_OVER_TEXT } from "../api-types.ts";
import { admitAs, refuse, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { RoomLog } from "./room-log.ts";
import { WebThreads } from "./threads.ts";

const work = "tasks/sources";
const archive = "archive/history";
const teamId = crypto.randomUUID();
const suffix = teamId.slice(0, 8);
const surface = `desk-${suffix}`;
const owner = `owner-${suffix}`;
const other = `other-${suffix}`;
const alias = `alias-${suffix}`;
const key = (name: string) => agentRoomKey(surface, name);
const names = (prefix: string) =>
	[
		`${prefix}-oldest-${suffix}`,
		`${prefix}-unseen-${suffix}`,
		`${prefix}-anchor-${suffix}`,
		`${prefix}-newest-${suffix}`,
	] as const;
const active = names("active");
const retired = names("retired");
const hidden = `never-return-${suffix}`;

interface Page {
	entries: {
		room: string;
		message: number;
		segment: number;
		generation: string;
	}[];
	more: boolean;
	cursor?: string;
}

async function boot(dataDir: string) {
	const socket = join(dataDir, "web.sock");
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	const controls: { exclude?: string; expired?: boolean } = {};
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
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
			},
			agents: [...active, ...retired].map((name) => ({
				name,
				displayName: name,
				prompt: hidden,
			})),
			coordinator: active[0],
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
				exclude: (room) => room === controls.exclude,
				verifier(request) {
					const subject = request.headers.get("x-actor");
					return subject
						? admitAs(
								{ provider: "desk", subject, name: subject },
								controls.expired ? new Date(0) : undefined,
							)
						: refuse("signed out");
				},
			}),
		],
	});
	try {
		const { team, directory } = host.context.services.get(AGENTS);
		await until(async () => directory.agent(active[0])?.character);
		for (const name of retired) await team.archive(undefined, name);
		const sql = host.context.database();
		return {
			socket,
			sql,
			log: new RoomLog(sql),
			controls,
			team,
			async add(name: string) {
				const by = await host.context.services.get(IDENTITY).speakerFor(owner);
				await team.createAgent(by, { name, displayName: name, prompt: hidden });
				await until(async () => directory.agent(name)?.character);
			},
			stop: () => host.stop(),
		};
	} catch (error) {
		await host.stop();
		throw error;
	}
}

const ids = (page: Page) => page.entries.map(({ message }) => message);
// A client against the old API can only send the final hit's id. Exercise that
// behavior on the old server, but require a cursor on every successful walk.
function continuation(page: Page) {
	return page.cursor
		? `cursor=${encodeURIComponent(page.cursor)}`
		: `before=${page.entries.at(-1)?.message}`;
}

describeDb("paging a live source search", () => {
	const dataDir = mkdtempSync(join(tmpdir(), "source-pages-"));
	let app: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		app = await boot(dataDir);
	}, 30_000);
	afterAll(async () => {
		await app?.stop();
		rmSync(dataDir, { recursive: true, force: true });
	});
	const append = (room: string, text: string) =>
		app.log.append({ room, text, kind: "owner", author: "Owner" });
	const read = (url: string, who = owner) =>
		rest(app, url, {
			who,
			headers: {
				"x-task-principal": encodeURIComponent(who === alias ? owner : who),
			},
		});
	async function search(url: string, who = owner): Promise<Page> {
		const response = await read(url, who);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toContain("no-store");
		const body = await response.text();
		expect(body).not.toContain(hidden);
		return JSON.parse(body);
	}
	async function denied(url: string, who = owner) {
		const response = await read(url, who);
		expect([400, 401, 403, 404]).toContain(response.status);
		expect(response.headers.get("cache-control")).toContain("no-store");
		const body = await response.text();
		expect(body).not.toContain("entries");
		expect(body).not.toContain(suffix);
	}

	for (const [path, agents] of [
		[work, active],
		[archive, retired],
	] as const) {
		const oldest = key(agents[0]);
		const unseen = key(agents[1]);
		const anchor = key(agents[2]);
		const newest = key(agents[3]);
		for (const query of ["", "needle"]) {
			for (const target of [unseen, anchor]) {
				test(`${path}: ${query || "blank"}, a new hit in ${target === anchor ? "the cursor" : "an unseen"} segment`, async () => {
					const url = `${path}?query=${query}&limit=2`;
					const write = (room: string) =>
						append(room, `needle ${crypto.randomUUID()}`);
					// Selecting the latest id below each *page* boundary would repeat this segment.
					await write(newest);
					const a = await write(oldest);
					const b = await write(unseen);
					const c = await write(anchor);
					const d = await write(newest);
					await append(key("missing"), `needle ${hidden}`);
					const first = await search(url);
					expect(ids(first)).toEqual([d.id, c.id]);
					expect(first.more).toBe(true);
					const arrival = await write(target);
					const next = `${path}?query=${query}&limit=1&${continuation(first)}`;
					const second = await search(next);
					expect(ids(second)).toEqual([b.id]);
					expect(second.more).toBe(true);
					const latest = await write(oldest);
					await write(unseen);
					expect(ids(await search(next))).toEqual([b.id]);
					const third = await search(`${url}&${continuation(second)}`);
					expect(ids(third)).toEqual([a.id]);
					expect(third.more).toBe(false);
					expect(third.cursor).toBeUndefined();
					expect(first.cursor).toBeString();
					expect(second.cursor).toBeString();
					expect(
						new Set(
							[...first.entries, ...second.entries, ...third.entries].map(
								(entry) => entry.segment,
							),
						).size,
					).toBe(4);
					const fresh = await search(`${path}?query=${query}`);
					expect(ids(fresh)[1]).toBe(latest.id);
					if (target === anchor) expect(ids(fresh)[2]).toBe(arrival.id);
				});
			}
		}

		test(`${path}: no crossover by query, route, actor, grant, generation or expiry`, async () => {
			const query = `private-${path}`;
			for (const room of [oldest, unseen, anchor]) await append(room, query);
			const start = `${path}?query=${query}&limit=1`;
			const first = await search(start);
			expect(first.more).toBe(true);
			expect(first.cursor).toBeString();
			const cursor = first.cursor;
			if (!cursor) throw new Error("missing continuation");
			const next = `${start}&cursor=${cursor}`;
			expect((await search(next)).entries[0]?.room).toBe(unseen);
			for (const wrong of [
				next.replace(query, "private"),
				next.replace(path, path === work ? archive : work),
				`${next}&cursor=${cursor}`,
				`${next}&before=${first.entries[0]?.message}`,
				...[
					"",
					"0",
					"x".repeat(8192),
					cursor.slice(1),
					`${cursor}=`,
					`${cursor[0] === "a" ? "b" : "a"}${cursor.slice(1)}`,
				].map((bad) => `${start}&cursor=${bad}`),
			])
				await denied(wrong);
			// Both identities have the same principal and can independently read this route.
			expect(ids(await search(start, alias))).toEqual(ids(first));
			await denied(next, alias);
			await denied(next, other);
			try {
				app.controls.expired = true;
				await denied(next);
				delete app.controls.expired;
				app.controls.exclude = oldest;
				await denied(next);
			} finally {
				delete app.controls.expired;
				delete app.controls.exclude;
			}
			// Same names, same hits, but a different generation outside the requested page.
			await app.sql`UPDATE agents SET created_at=created_at - interval '1 second' WHERE guild_id=${teamId} AND name=${agents[0]}`;
			try {
				await denied(next);
			} finally {
				await app.sql`UPDATE agents SET created_at=created_at + interval '1 second' WHERE guild_id=${teamId} AND name=${agents[0]}`;
			}
			try {
				setSystemTime(new Date(Date.now() + 3600_000));
				await denied(next);
				expect(ids(await search(start))).toEqual(ids(first));
			} finally {
				setSystemTime();
			}
		});
	}

	test("a new dispatch thread and helper join only on refresh, without breaking the old walk", async () => {
		const query = "dispatchwork";
		const url = `${work}?query=${query}&limit=1`;
		const older = await append(key(active[0]), query);
		await append(key(active[1]), query);
		const first = await search(url);
		const next = `${url}&${continuation(first)}`;
		expect(ids(await search(next))).toEqual([older.id]);
		const parent = key(active[2]);
		const thread = await new WebThreads(app.sql).open(parent, "Dispatch");
		const discussion = await append(channelKey(surface, thread.id), query);
		const name = `aide-${suffix}`;
		await app.add(name);
		// Populate the helper relationship without starting a turn. The display-name
		// change reloads that agent in the live directory as well.
		await app.sql`UPDATE agents SET parent=${active[2]}, origin=${parent} WHERE guild_id=${teamId} AND name=${name}`;
		await app.team.update(name, { displayName: "Aide" });
		const helper = await append(key(name), query);
		const fresh = await search(`${work}?query=${query}`);
		expect(fresh.entries[0]).toMatchObject({
			message: helper.id,
			helper: true,
		});
		expect(ids(fresh)[1]).toBe(discussion.id);
		expect(ids(await search(next))).toEqual([older.id]);
	});

	test("a newly created archive source waits for refresh, a regrant of an old source invalidates the walk", async () => {
		const query = "newarchive";
		const url = `${archive}?query=${query}&limit=1`;
		const older = await append(key(retired[0]), query);
		await append(key(retired[1]), query);
		const first = await search(url);
		const name = `late-${suffix}`;
		await app.add(name);
		const late = await append(key(name), query);
		await app.team.archive(undefined, name);
		expect(ids(await search(url))).toEqual([late.id]);
		expect(ids(await search(`${url}&${continuation(first)}`))).toEqual([
			older.id,
		]);
		app.controls.exclude = key(retired[0]);
		const reduced = await search(url).finally(() => {
			delete app.controls.exclude;
		});
		await denied(`${url}&${continuation(reduced)}`);
	});

	for (const update of ["anchor", "unseen", "start"] as const) {
		test(`a delivery update in flight at page one keeps the ${update} message`, async () => {
			const query = `delivery-${update}`;
			const url = `${work}?query=${query}&limit=2`;
			const room = key(active[1]);
			await app.log.append({
				room,
				author: "App",
				kind: "system",
				text: START_OVER_TEXT,
			});
			const start = await append(room, "opening");
			const unseen = await append(room, query);
			const anchor = await append(key(active[2]), query);
			const changed = { anchor, unseen, start }[update];
			const first = await app.sql.begin(async (tx) => {
				await tx`UPDATE web_room_messages SET delivery='steered' WHERE id=${changed.id}`;
				const newest = await append(key(active[3]), query);
				const page = await search(url);
				expect(ids(page)).toEqual([newest.id, anchor.id]);
				return page;
			});
			const page = await search(`${url}&${continuation(first)}`);
			expect(ids(page)).toEqual([unseen.id]);
			expect(page.entries[0]?.segment).toBe(start.id);
		});
	}

	test("an insert can reserve an id below page one's high-water mark and commit after it", async () => {
		const url = `${work}?query=overlap&limit=2`;
		const pending = key(active[1]);
		const prior = await append(pending, "overlap earlier");
		const anchor = await append(key(active[2]), "overlap cursor");
		const { first, arrival } = await app.sql.begin(async (tx) => {
			const [arrival] =
				await tx`INSERT INTO web_room_messages(room, kind, author_name, text)
				VALUES (${pending}, 'owner', 'Owner', 'overlap pending') RETURNING id`;
			const high = await append(key(active[3]), "overlap latest");
			const first = await search(url);
			expect(ids(first)).toEqual([high.id, anchor.id]);
			return { first, arrival: Number(arrival.id) };
		});
		expect(ids(await search(`${url}&${continuation(first)}`))).toEqual([
			prior.id,
		]);
		expect(ids(await search(url))[1]).toBe(arrival);
	});

	test("a thread matches its title and text, not the internal thread.<uuid> name", async () => {
		const thread = await new WebThreads(app.sql).open(
			key(active[0]),
			"Decision notes",
		);
		const message = await append(channelKey(surface, thread.id), "sample");
		for (const match of ["Decision", "sample"])
			expect(ids(await search(`${work}?query=${match}`))).toEqual([message.id]);
		for (const noise of ["thread.", thread.id.slice(7)])
			expect(ids(await search(`${work}?query=${noise}`))).toEqual([]);
	});

	test("current=1 lists the segment each open room continues, and only its own cursor continues it", async () => {
		const query = "continues";
		const url = `${work}?query=${query}&limit=1`;
		const restart = (name: string) =>
			app.log.append({
				room: key(name),
				author: "App",
				kind: "system",
				text: START_OVER_TEXT,
			});
		await append(key(active[1]), query);
		await restart(active[1]);
		const later = await append(key(active[1]), query);
		// Started over and not used since: no segment of it continues.
		await append(key(active[2]), query);
		await restart(active[2]);
		const threads = new WebThreads(app.sql);
		const open = await threads.open(key(active[0]), "Open work");
		const running = await append(channelKey(surface, open.id), query);
		const ended = await threads.open(key(active[0]), "Ended work");
		await append(channelKey(surface, ended.id), query);
		await app.sql`UPDATE web_threads SET open=false WHERE id=${ended.id}`;
		expect(ids(await search(`${work}?query=${query}`))).toHaveLength(5);
		const first = await search(`${url}&current=1`);
		expect(ids(first)).toEqual([running.id]);
		const next = continuation(first);
		const second = await search(`${url}&current=1&${next}`);
		expect(ids(second)).toEqual([later.id]);
		expect(second.more).toBe(false);
		await denied(`${url}&${next}`);
		const plain = continuation(await search(url));
		await denied(`${url}&current=1&${plain}`);
		for (const wrong of [
			`${url}&current=0`,
			`${url}&current=`,
			`${archive}?current=1`,
			`tasks/receivers?current=1`,
		])
			await denied(wrong);
	});

	test("bad work list and detail parameters report a task error, not an archive error", async () => {
		for (const path of [
			work,
			`${work}/${encodeURIComponent(key(active[0]))}`,
		]) {
			const response = await read(`${path}?limit=0`);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				error: "Invalid task request.",
			});
		}
		expect(await (await read(`${archive}?limit=0`)).json()).toMatchObject({
			error: "Invalid archive request.",
		});
	});
});
