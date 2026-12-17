import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	agentRoomKey,
	channelKey,
	groupRoomKey,
	taskLedger,
} from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import { type ArchivedHistoryView, START_OVER_TEXT } from "../api-types.ts";
import { admitAs, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { RoomLog } from "./room-log.ts";
import { SearchSnapshots } from "./search-snapshots.ts";
import { WebThreads } from "./threads.ts";

const id = crypto.randomUUID();
const suffix = id.slice(0, 8);
const owner = `owner-${suffix}`;
const surface = `desk-${suffix}`;
const guide = `guide-${suffix}`;
const members: [string, string] = [guide, `peer-${suffix}`];
const retired = [`old-${suffix}`, `past-${suffix}`] as const;
const work = "tasks/sources";
const archive = "archive/history";
const key = (name: string) => agentRoomKey(surface, name);
const dataDir = mkdtempSync(join(tmpdir(), "search-snapshot-"));
const socket = join(dataDir, "web.sock");
const headers = { "x-task-principal": owner };
const controls: {
	exclude?: string;
	expires?: Date;
	recheck?: () => Promise<void>;
	beforeThreads?: () => Promise<void>;
} = {};
let checks = 0;

async function boot() {
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	const web = webConsole({
		dataDir,
		assetDir: dataDir,
		origin: ORIGIN,
		surface,
		panes: ["rooms"],
		appearance: { openCoordinator: true },
		archivedHistoryOwnerId: owner,
		exclude: (room) => room === controls.exclude,
		async verifier() {
			if (++checks === 2) await controls.recheck?.();
			return admitAs(
				{ provider: "desk", subject: owner, name: owner },
				controls.expires,
			);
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
			agents: [...members, ...retired].map((name) => ({
				name,
				displayName: name,
				prompt: name,
			})),
			coordinator: guide,
		},
		plugins: [
			taskLedger(),
			{
				...web,
				setup(context) {
					// Pause just before the first thread scan. Run every query against PostgreSQL.
					const database = new Proxy(context.database(), {
						apply(target, self, args) {
							const run = () => Reflect.apply(target, self, args);
							const query = Array.isArray(args[0]) ? args[0].join("?") : "";
							if (
								checks === 1 &&
								controls.beforeThreads &&
								/FROM web_threads WHERE starts_with/i.test(query)
							)
								return controls.beforeThreads().then(run);
							return run();
						},
					});
					return web.setup({ ...context, database: () => database });
				},
			},
		],
	});
	try {
		const { team, directory } = host.context.services.get(AGENTS);
		await until(async () => directory.agent(guide)?.character);
		for (const name of retired) await team.archive(undefined, name);
		const sql = host.context.database();
		return { team, sql, log: new RoomLog(sql), stop: () => host.stop() };
	} catch (error) {
		await host.stop();
		throw error;
	}
}

const ids = (page: ArchivedHistoryView) =>
	page.entries.map((hit) => hit.message);
function next(page: ArchivedHistoryView) {
	expect(page.more).toBe(true);
	if (!page.cursor) throw new Error("missing search cursor");
	expect(page.cursor.length).toBeLessThanOrEqual(1024);
	expect(page.cursor).toMatch(/^[\w-]+$/);
	return `&cursor=${page.cursor}`;
}
async function request(url: string) {
	checks = 0;
	const response = await rest({ socket }, url, { headers });
	expect(response.headers.get("cache-control")).toContain("no-store");
	return response;
}
async function page(url: string): Promise<ArchivedHistoryView> {
	const response = await request(url);
	expect(response.status).toBe(200);
	expect(checks).toBe(2);
	return JSON.parse(await response.text());
}
async function denied(url: string) {
	const response = await request(url);
	expect(response.status).toBe(404);
	expect(await response.text()).not.toContain("entries");
}

/** Walk one extra page on a duplicate and stop at the first shortfall. */
async function walk(
	url: string,
	first: ArchivedHistoryView,
	expected: number[],
) {
	const hits = [...first.entries];
	let current = first;
	while (current.more && hits.length <= expected.length) {
		current = await page(url + next(current));
		expect(current.entries.length).toBeGreaterThan(0);
		hits.push(...current.entries);
	}
	expect(current.more).toBe(false);
	expect(current.cursor).toBeUndefined();
	expect(hits.map((hit) => hit.message)).toEqual(expected);
	expect(new Set(hits.map((hit) => hit.segment)).size).toBe(expected.length);
}

test("range bytes and room digests have independent aggregate budgets", () => {
	const walks = new SearchSnapshots();
	const small = {
		expires: Date.now() + 60_000,
		visible: "{[1,10)}",
		generations: new Set(["original"]),
		excluded: new Set<string>(),
	};
	const first = walks.save(small);
	const full = "1".repeat(4 * 1024 * 1024);
	const second = walks.save({ ...small, visible: full });
	expect(() => walks.read(first)).toThrow();
	expect(() => walks.save({ ...small, visible: `${full}2` })).toThrow();
	expect(walks.read(second).visible.length).toBe(full.length);
	const excluded = new Set(Array.from({ length: 65_535 }, (_, i) => String(i)));
	const third = walks.save({ ...small, excluded });
	expect(() => walks.read(second)).toThrow();
	expect(() =>
		walks.save({ ...small, excluded: new Set([...excluded, "extra"]) }),
	).toThrow();
	expect(walks.read(third).excluded.size).toBe(65_535);
	walks.save(small);
	expect(() => walks.read(third)).toThrow();
});

describeDb("work and archive search visibility", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	beforeAll(async () => {
		app = await boot();
	}, 30_000);
	afterAll(async () => {
		await app?.stop();
		rmSync(dataDir, { recursive: true, force: true });
	});
	const append = (room: string, text: string) =>
		app.log.append({ room, author: owner, kind: "owner", text });
	async function segment(room: string, query: string) {
		await app.log.append({
			room,
			author: "App",
			kind: "system",
			text: START_OVER_TEXT,
		});
		return (await append(room, query)).id;
	}

	test("the 257th walk evicts the oldest, including a page awaiting its final grant", async () => {
		const url = `${work}?query=bounded&limit=1`;
		const low = await segment(key(guide), "bounded");
		await segment(key(guide), "bounded");
		const first = url + next(await page(url));
		const second = url + next(await page(url));
		for (let i = 2; i < 256; ++i) next(await page(url));
		expect(ids(await page(first))).toEqual([low]);
		controls.recheck = async () => {
			delete controls.recheck;
			next(await page(url));
		};
		try {
			await denied(first);
		} finally {
			delete controls.recheck;
		}
		await denied(first);
		expect(ids(await page(second))).toEqual([low]);
	}, 30_000);

	test("the room cutoff precedes the first grant's thread scan", async () => {
		const query = "during-scan";
		const url = `${work}?query=${query}&limit=1`;
		const low = await segment(key(guide), query);
		const high = await segment(key(guide), query);
		let late: number | undefined;
		controls.beforeThreads = async () => {
			const thread = await new WebThreads(app.sql).open(key(guide), "Notes");
			late = (await append(channelKey(surface, thread.id), query)).id;
		};
		const first = await page(url).finally(() => {
			delete controls.beforeThreads;
		});
		if (late === undefined) throw new Error("the thread scan never ran");
		expect(ids(first)).toEqual([high]);
		await walk(url, first, [high, low]);
		expect(ids(await page(url))).toEqual([late]);
	});

	for (const timing of ["recheck", "between-pages"]) {
		test(`a group born before the first grant but committed at ${timing} waits for refresh`, async () => {
			const name = `late-${timing}-${suffix}`;
			const query = `notes-${timing}`;
			const url = `${work}?query=${query}&limit=1`;
			const low = await segment(key(guide), query);
			await app.team.createGroup({ name, displayName: name, members });
			// Leave the directory and surface binding intact while controlling visibility.
			await app.sql`DELETE FROM agent_groups WHERE guild_id=${id} AND name=${name}`;
			const writer = await app.sql.reserve();
			let committed = false;
			const commit = async () => {
				await writer`COMMIT`;
				committed = true;
			};
			try {
				await writer`BEGIN`;
				await writer`INSERT INTO agent_groups(guild_id,name,display_name,members,host)
					VALUES (${id},${name},${name},${members.join(",")},${guide})`;
				const late = (await append(groupRoomKey(surface, name), query)).id;
				const mid = await segment(key(guide), query);
				const high = await segment(key(guide), query);
				if (timing === "recheck") controls.recheck = commit;
				const first = await page(url);
				delete controls.recheck;
				if (timing === "between-pages") await commit();
				expect(committed).toBe(true);
				await walk(url, first, [high, mid, low]);
				expect(ids(await page(`${work}?query=${query}`))).toEqual([
					high,
					mid,
					late,
					low,
				]);
			} finally {
				delete controls.recheck;
				if (!committed) await writer`ROLLBACK`;
				writer.release();
			}
		});
	}

	for (const [route, names] of [
		[work, members],
		[archive, retired],
	] as const) {
		const room = key(names[0]);
		const unseen = key(names[1]);
		test(`${route}: both grants must still cover unseen rooms; regranting an exclusion invalidates the cursor`, async () => {
			const query = "scope-check";
			const url = `${route}?query=${query}&limit=1`;
			await segment(unseen, query);
			await segment(room, query);
			await segment(room, query);
			const full = url + next(await page(url));
			let reduced: string;
			try {
				controls.recheck = async () => {
					controls.exclude = unseen;
				};
				await denied(full);
				expect(checks).toBe(2);
				delete controls.recheck;
				await denied(full);
				reduced = url + next(await page(url));
			} finally {
				delete controls.recheck;
				delete controls.exclude;
			}
			await denied(reduced);
		});

		for (const short of [true, false]) {
			test(`${route}: ${short ? "login" : "15-minute"} expiry during recheck also denies the last page`, async () => {
				const query = `expire-${short}`;
				const url = `${route}?query=${query}&limit=1`;
				await segment(room, query);
				await segment(room, query);
				try {
					if (short) controls.expires = new Date(Date.now() + 30_000);
					const later = url + next(await page(url));
					delete controls.expires;
					controls.recheck = async () => {
						setSystemTime(Date.now() + (short ? 60_000 : 16 * 60_000));
					};
					await denied(later);
					expect(checks).toBe(2);
				} finally {
					setSystemTime();
					delete controls.expires;
					delete controls.recheck;
				}
			});
		}

		test(`${route}: a sequence reservation without an xid cannot replace the unseen hit`, async () => {
			const query = "reserved-id";
			const url = `${route}?query=${query}&limit=1`;
			const low = await segment(room, query);
			const mid = await segment(room, query);
			const { first, high, late } = await app.sql.begin(async (tx) => {
				const [reserved] =
					await tx`SELECT nextval(pg_get_serial_sequence('web_room_messages','id')) AS id,
					pg_current_xact_id_if_assigned()::text AS xid`;
				expect(reserved.xid).toBeNull();
				const high = await segment(room, query);
				const first = await page(url);
				await tx`INSERT INTO web_room_messages(id,room,kind,author_name,text)
					VALUES (${reserved.id},${room},'owner',${owner},${query})`;
				return { first, high, late: Number(reserved.id) };
			});
			await walk(url, first, [high, mid, low]);
			expect(ids(await page(`${route}?query=${query}`))).toEqual([
				high,
				late,
				low,
			]);
		});

		for (const update of [true, false]) {
			test(`${route}: compact pages through 5000 pending ${update ? "updates" : "deletes"} and a late insert`, async () => {
				const query = `bulk-${update}`;
				const url = `${route}?query=${query}&limit=100`;
				const batch: { id: string; kind: string }[] = await app.sql`
					INSERT INTO web_room_messages(room,kind,author_name,text)
					SELECT ${room}, CASE WHEN n%2=1 THEN 'system' ELSE 'owner' END, ${owner},
						CASE WHEN n%2=1 THEN ${START_OVER_TEXT} ELSE ${query} END
					FROM generate_series(1,5000) n ORDER BY n RETURNING id, kind`;
				const expected = batch
					.filter((row) => row.kind === "owner")
					.map((row) => Number(row.id))
					.reverse();
				expect(expected).toHaveLength(2500);
				// The eviction test warmed the unread-count plan on a nearly empty log.
				// Refresh statistics after the bulk load, before holding the writer open.
				await app.sql`ANALYZE web_room_messages`;
				const writer = await app.sql.reserve();
				let closed = false;
				try {
					await writer`BEGIN`;
					const start = Number(batch[0]?.id);
					const changed = update
						? await writer`UPDATE web_room_messages SET delivery='steered' WHERE room=${room} AND id>=${start}`
						: await writer`DELETE FROM web_room_messages WHERE room=${room} AND id>=${start}`;
					expect(changed.count).toBe(5000);
					const [arrival] =
						await writer`INSERT INTO web_room_messages(room,kind,author_name,text)
						VALUES (${room},'owner',${owner},${query}) RETURNING id`;
					// Advance the snapshot xmax past the writer and put the new id below the first hit.
					await append(key("unrelated"), "not in the grant");
					expected.unshift(await segment(unseen, query));
					const first = await page(url);
					expect(ids(first)).toEqual(expected.slice(0, 100));
					const continuation = url + next(first);
					const narrow = await page(`${route}?query=${query}&limit=1`);
					expect(ids(narrow)).toEqual(expected.slice(0, 1));
					expect(ids(await page(continuation))).toEqual(
						expected.slice(100, 200),
					);
					if (update) await writer`COMMIT`;
					else await writer`ROLLBACK`;
					closed = true;
					await append(unseen, query);
					expect(ids(await page(url + next(narrow)))).toEqual(
						expected.slice(1, 101),
					);
					await walk(url, first, expected);
					expect(ids(await page(url))[1]).toBe(
						update ? Number(arrival.id) : expected[1],
					);
				} finally {
					if (!closed) await writer`ROLLBACK`;
					writer.release();
				}
			}, 30_000);
		}
	}

	for (const [route, room, other] of [
		[work, key(guide), key("unrelated")],
		[archive, key(retired[0]), key(guide)],
	] as const) {
		test(`${route}: interleaved messages in another room neither exhaust the walk nor enter it`, async () => {
			const query = `interleaved-${route}`;
			const url = `${route}?query=${query}&limit=1`;
			const low = await segment(room, query);
			try {
				// More than 65,536 disjoint runs in the authorized room, but no missing ids.
				const batch =
					await app.sql`INSERT INTO web_room_messages(room,kind,author_name,text)
					SELECT CASE WHEN n%2=1 THEN ${room} ELSE ${other} END, 'owner', ${owner},
						CASE WHEN n%2=1 THEN 'background' ELSE ${query} END
					FROM generate_series(1,131074) n ORDER BY n`;
				expect(batch.count).toBe(131074);
				const middle = await segment(room, query);
				const high = await segment(room, query);
				await app.sql`ANALYZE web_room_messages`;
				await walk(url, await page(url), [high, middle, low]);
			} finally {
				await app.sql`DELETE FROM web_room_messages WHERE room IN (${room}, ${other}) AND id>=${low}`;
			}
		}, 30_000);

		test(`${route}: two hits page across 65,537 deleted messages from another room`, async () => {
			const query = `deleted-${route}`;
			const url = `${route}?query=${query}&limit=1`;
			const low = await segment(room, query);
			try {
				const batch =
					await app.sql`INSERT INTO web_room_messages(room,kind,author_name,text)
					SELECT CASE WHEN n%2=1 THEN ${room} ELSE ${other} END, 'owner', ${owner}, 'background'
					FROM generate_series(1,131074) n ORDER BY n`;
				expect(batch.count).toBe(131074);
				const removed =
					await app.sql`DELETE FROM web_room_messages WHERE room=${other} AND id>${low}`;
				expect(removed.count).toBe(65537);
				const high = await segment(room, query);
				await app.sql`ANALYZE web_room_messages`;
				await walk(url, await page(url), [high, low]);
			} finally {
				await app.sql`DELETE FROM web_room_messages WHERE room IN (${room}, ${other}) AND id>=${low}`;
			}
		}, 30_000);

		test(`${route}: filling a reserved gap among 65,537 runs cannot replace the next hit`, async () => {
			const query = `sparse-log-${route}`;
			const url = `${route}?query=${query}`;
			const low = await segment(room, query);
			await segment(room, query);
			try {
				const [row] = await app.sql`WITH ids AS MATERIALIZED (
					SELECT nextval('web_room_messages_id_seq') AS id, nextval('web_room_messages_id_seq') AS gap
					FROM generate_series(1,65537)
				), inserted AS (
					INSERT INTO web_room_messages(id,room,kind,author_name,text)
					SELECT id, ${room}, 'owner', ${owner}, ${query} FROM ids RETURNING id
				) SELECT max(id) AS middle, (SELECT max(gap) FROM ids) AS late FROM inserted`;
				await app.sql`ANALYZE web_room_messages`;
				const middle = Number(row.middle);
				expect(ids(await page(url))).toEqual([middle, low]);
				const high = await segment(room, query);
				const narrow = `${url}&limit=1`;
				const first = await page(narrow);
				await app.sql`INSERT INTO web_room_messages(id,room,kind,author_name,text)
					VALUES (${row.late},${room},'owner',${owner},${query})`;
				await walk(narrow, first, [high, middle, low]);
				expect(ids(await page(url))).toEqual([high, Number(row.late), low]);
			} finally {
				await app.sql`DELETE FROM web_room_messages WHERE room=${room} AND id>=${low}`;
			}
		}, 30_000);

		test(`${route}: exceeding both range and 4 MiB bitmap storage denies only the paged search`, async () => {
			const query = `overflow-${route}`;
			const url = `${route}?query=${query}`;
			const low = await segment(room, query);
			await segment(room, query);
			try {
				// 65,537 runs over more than 4 MiB even at one bit per id.
				await app.sql`INSERT INTO web_room_messages(id,room,kind,author_name,text)
					SELECT ${low}::bigint + n * 512, ${room}, 'owner', ${owner}, ${query}
					FROM generate_series(1,65537) n`;
				await app.sql`ANALYZE web_room_messages`;
				await denied(`${url}&limit=1`);
				expect(ids(await page(url))).toEqual([low + 65537 * 512, low]);
			} finally {
				await app.sql`DELETE FROM web_room_messages WHERE room=${room} AND id>=${low}`;
			}
		}, 30_000);
	}
});
