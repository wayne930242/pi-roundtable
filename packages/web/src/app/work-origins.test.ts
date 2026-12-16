import { afterAll, beforeAll, expect, test } from "bun:test";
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
import { type ArchivedSegment, START_OVER_TEXT } from "../api-types.ts";
import { admitAs, refuse, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { RoomLog } from "./room-log.ts";
import { WebThreads } from "./threads.ts";

const work = "tasks/sources";
const archive = "archive/history";
const teamId = crypto.randomUUID();
const unique = (name: string) => `${name}-${teamId.slice(0, 8)}`;
const surface = unique("desk");
const key = (name: string) => agentRoomKey(surface, name);
const guide = unique("guide");
const former = unique("former");
const active = unique("active");
const old = unique("old");
const peer = unique("peer");
const orphan = unique("orphan");
const owner = unique("owner");
const other = unique("other");
const headers = (who = owner) => ({
	"x-task-principal": encodeURIComponent(who),
});
const secret = "private parent text 🔒";

interface Child extends ArchivedSegment {
	parent?: ArchivedSegment;
}
interface List {
	entries: Child[];
	cursor?: string;
}
function detail(path: string, { room, generation, segment }: ArchivedSegment) {
	return `${path}/${encodeURIComponent(room)}?generation=${generation}&segment=${segment}`;
}

async function boot(dataDir: string, mode: "work" | "archive" | "both") {
	const socket = join(dataDir, "web.sock");
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	const controls: { excluded?: string; verify?: () => Promise<string> } = {};
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: teamId },
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: [owner, other].map((name) => ({
					name,
					principal: name,
					identities: [`desk:${name}`],
				})),
			},
			agents: [guide].map((name) => ({
				name,
				displayName: "Same",
				prompt: "Guide",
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
				appearance: { openCoordinator: mode !== "archive" },
				...(mode !== "work" && { archivedHistoryOwnerId: owner }),
				exclude: (room) => controls.excluded === room,
				async verifier(request) {
					const who = controls.verify
						? await controls.verify()
						: request.headers.get("x-actor");
					return who
						? admitAs({ provider: "desk", subject: who, name: who })
						: refuse("signed out");
				},
			}),
		],
	});
	const { services } = host.context;
	const { team, directory } = services.get(AGENTS);
	const sql = host.context.database();
	await until(async () => directory.agent(guide)?.character);
	return {
		socket,
		sql,
		controls,
		services,
		team,
		directory,
		log: new RoomLog(sql),
		stop: () => host.stop(),
	};
}

describeDb(
	"work relationships use the exact readable origin, never the creator's name",
	() => {
		const root = mkdtempSync(join(tmpdir(), "work-origins-"));
		let app: Awaited<ReturnType<typeof boot>>;
		let thread: string;
		let oldSegment: number;
		const write = (room: string, text: string, divider = false) =>
			app.log.append({
				room,
				text,
				author: "Owner",
				kind: divider ? "system" : "owner",
			});
		const read = (url: string, who = owner) =>
			rest(app, url, { who, headers: headers(who) });
		async function get<T>(url: string, who = owner): Promise<T> {
			const response = await read(url, who);
			expect(response.status).toBe(200);
			expect(response.headers.get("cache-control")).toContain("no-store");
			return (await response.json()) as T;
		}
		async function find(
			path: string,
			room: string,
			who = owner,
			segment?: number,
		) {
			const result = await get<List>(path, who);
			const entry = result.entries.find(
				(e) => e.room === room && (!segment || e.segment === segment),
			);
			if (!entry) throw new Error(`missing ${room} in ${path}`);
			return entry;
		}
		async function denied(response: Response) {
			expect([401, 403, 404]).toContain(response.status);
			const text = await response.text();
			expect(text).not.toContain(teamId.slice(0, 8));
			expect(text).not.toContain(secret);
		}
		async function independent(path: string, room: string, who = owner) {
			const entry = await find(path, room, who);
			for (const result of [
				entry,
				await get<Child>(detail(path, entry), who),
			]) {
				expect(result).not.toHaveProperty("parent");
				expect(JSON.stringify(result)).not.toContain(key(former));
				expect(JSON.stringify(result)).not.toContain(secret);
			}
		}
		beforeAll(async () => {
			app = await boot(root, "work");
			const by = await app.services.get(IDENTITY).speakerFor(owner);
			await app.team.createAgent(by, {
				name: former,
				displayName: "Same",
				prompt: "Other",
			});
			await until(async () => app.directory.agent(former)?.character);
			await write(key(guide), "creator's work");
			await write(key(former), "older");
			await write(key(former), START_OVER_TEXT, true);
			oldSegment = (await write(key(former), secret)).id;
			await write(key(former), "later message in original");
			const threads = new WebThreads(app.sql);
			const discussion = await threads.open(key(former), "Discussion");
			await threads.close(discussion.id);
			await threads.dismiss(discussion.id);
			thread = channelKey(surface, discussion.id);
			await write(thread, "discussion hit");
			// The creator is not the origin. Load historical definitions without starting a turn.
			for (const [name, origin, status] of [
				[active, key(former), "active"],
				[old, key(former), "archived"],
				[peer, key(guide), "archived"],
				[orphan, null, "archived"],
			] as const) {
				await app.sql`INSERT INTO agents(guild_id, name, display_name, prompt, avatar_prompt, parent, origin, status)
				VALUES (${teamId}, ${name}, 'Same', '', '', ${guide}, ${origin}, ${status})`;
				await write(key(name), `hit ${name}`);
			}
			await write(key(former), START_OVER_TEXT, true);
			await write(key(former), "not the origin");
			await app.team.archive(undefined, former);
			await independent(work, thread);
			await denied(await read(archive));
			await app.stop();
			app = await boot(root, "archive");
			await independent(archive, key(peer));
			await denied(await read(work));
			await app.stop();
			app = await boot(root, "both");
		}, 30_000);
		afterAll(async () => {
			await app?.stop();
			rmSync(root, { recursive: true, force: true });
		});

		for (const [path, child, source, parent] of [
			[work, () => thread, archive, former],
			[work, () => key(active), archive, former],
			[archive, () => key(old), archive, former],
			[archive, () => key(peer), work, guide],
		] as const) {
			test(`${path} ${child} links to ${source} in search and direct reads`, async () => {
				const target = await find(
					source,
					key(parent),
					owner,
					parent === former ? oldSegment : undefined,
				);
				const { room, generation, segment } = target;
				const query =
					child() === thread ? "discussion" : child().split(".").at(-1);
				const { entries } = await get<List>(`${path}?query=${query}&limit=1`);
				const entry = entries[0];
				if (!entry || entry.room !== child())
					throw new Error("missing child hit");
				for (const item of [entry, await get<Child>(detail(path, entry))]) {
					expect(item.parent).toEqual({ room, generation, segment });
					expect(JSON.stringify(item)).not.toContain(secret);
					if (child() === thread)
						expect(item).toMatchObject({ dismissed: true, readOnly: true });
				}
				expect(
					await get<ArchivedSegment>(detail(source, target)),
				).toMatchObject({ room, generation, segment });
			});
		}
		test("a cursor walk need not include the parent on the child's page", async () => {
			const url = `${archive}?limit=1`;
			const seen: Child[] = [];
			let page = await get<List>(url);
			for (;;) {
				seen.push(...page.entries);
				if (!page.cursor) break;
				page = await get<List>(`${url}&cursor=${page.cursor}`);
			}
			expect(seen.map((e) => e.segment)).toEqual(
				(await get<List>(archive)).entries.map((e) => e.segment),
			);
			expect(seen.find((e) => e.room === key(old))?.parent?.segment).toBe(
				oldSegment,
			);
			expect(app.directory.agent(former)?.status).toBe("archived");
			expect(
				await app.sql`SELECT 1 FROM web_room_reads WHERE principal_id=${owner}`,
			).toHaveLength(0);
		});
		test("missing origin, another owner, exclusion and ambiguous team leave independent hits", async () => {
			await independent(archive, key(orphan));
			await independent(work, thread, other);
			await independent(work, key(active), other);
			await denied(await read(archive, other));
			app.controls.excluded = key(former);
			try {
				await independent(archive, key(old));
				await independent(work, key(active));
				app.controls.excluded = key(guide);
				await independent(archive, key(peer));
			} finally {
				delete app.controls.excluded;
			}
			const foreign = crypto.randomUUID();
			await app.sql`INSERT INTO agents(guild_id,name,display_name,prompt,avatar_prompt) VALUES (${foreign},${former},'Same','','')`;
			try {
				await independent(work, thread);
				await independent(archive, key(old));
			} finally {
				await app.sql`DELETE FROM agents WHERE guild_id=${foreign}`;
			}
		});
		test("rechecks the principal, credentials, owner grant and both endpoints at delivery", async () => {
			for (const [path, name, parent] of [
				[work, active, former],
				[archive, peer, guide],
			] as const) {
				const child = await find(path, key(name));
				for (const url of [`${path}?query=${name}`, detail(path, child)]) {
					await denied(await rest(app, url, { who: owner }));
					await denied(
						await rest(app, url, { who: owner, headers: headers(other) }),
					);
					for (const action of [
						"switch",
						"logout",
						"revoke",
						"hideParent",
						"hideChild",
					]) {
						let calls = 0;
						const foreign = crypto.randomUUID();
						app.controls.verify = async () => {
							if (++calls === 1) return owner;
							if (action === "hideParent") {
								// Excluding former also revokes the thread itself, invalidating the whole
								// search. Instead revoke only the archive grant by making its name ambiguous.
								if (parent === former)
									await app.sql`INSERT INTO agents(guild_id,name,display_name,prompt,avatar_prompt) VALUES (${foreign},${parent},'Same','','') ON CONFLICT DO NOTHING`;
								else app.controls.excluded = key(parent);
							}
							if (action === "hideChild") app.controls.excluded = key(name);
							if (action === "revoke")
								await app.sql`DELETE FROM principal_roles WHERE principal_id=${owner} AND role='owner'`;
							return action === "logout"
								? ""
								: action === "switch"
									? other
									: owner;
						};
						try {
							const response = await read(url);
							if (action === "hideParent") {
								expect(response.status).toBe(200);
								const body = await response.text();
								expect(body).toContain(key(name));
								expect(body).not.toContain(key(parent));
							} else await denied(response);
							expect(calls).toBeGreaterThan(1);
						} finally {
							delete app.controls.verify;
							delete app.controls.excluded;
							if (action === "hideParent" && parent === former)
								await app.sql`DELETE FROM agents WHERE guild_id=${foreign}`;
							if (action === "revoke")
								await app.sql`INSERT INTO principal_roles(principal_id,role,source) VALUES (${owner},'owner','config') ON CONFLICT DO NOTHING`;
						}
					}
				}
			}
		});
		test("a reset at birth, empty segment or out-of-order first row cannot prove a parent", async () => {
			const room = key(guide);
			const threads = new WebThreads(app.sql);
			for (const sample of ["tie", "empty", "inverted"]) {
				const divider = await write(room, START_OVER_TEXT, true);
				const discussion = await threads.open(room, sample);
				const child = channelKey(surface, discussion.id);
				await write(child, sample);
				const message = await write(room, "after creation");
				if (sample !== "empty") {
					const late = await write(room, "late insertion");
					await app.sql`UPDATE web_room_messages SET created_at=(SELECT created_at - interval '1 microsecond' FROM web_threads WHERE id=${discussion.id}) WHERE id=${late.id}`;
					if (sample === "tie") {
						await app.sql`UPDATE web_room_messages SET created_at=(SELECT created_at FROM web_threads WHERE id=${discussion.id}) WHERE id=${divider.id}`;
						await app.sql`UPDATE web_room_messages SET created_at=(SELECT created_at FROM web_room_messages WHERE id=${late.id}) WHERE id=${message.id}`;
					}
				}
				await independent(work, child);
			}
		});
		test("a recreated namesake never inherits a child or an old bookmark", async () => {
			const original = await find(archive, key(former), owner, oldSegment);
			await app.team.remove(former);
			const by = await app.services.get(IDENTITY).speakerFor(owner);
			await app.team.createAgent(by, {
				name: former,
				displayName: "Same",
				prompt: "Replacement",
			});
			await until(async () => app.directory.agent(former)?.character);
			await write(key(former), "new work");
			for (const path of [work, archive]) {
				if (path === archive) await app.team.archive(undefined, former);
				expect((await find(path, key(former))).generation).not.toBe(
					original.generation,
				);
				await denied(await read(detail(path, original)));
				await independent(work, thread);
				await independent(work, key(active));
				await independent(archive, key(old));
			}
		});
	},
);
