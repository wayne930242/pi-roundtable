import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, agentRoomKey, IDENTITY } from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import type { RoomMessage } from "../api-types.ts";
import { START_OVER_TEXT } from "../api-types.ts";
import { admit, admitAs, refuse, WEB_APP, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import { FileDir } from "./files.ts";
import { RoomLog } from "./room-log.ts";

const teamId = crypto.randomUUID();
const suffix = teamId.slice(0, 8);
const knight = `retired-${suffix}`;
const helper = `guide-${suffix}`;
const shadow = `ambiguous-${suffix}`;
const surface = `desk-${suffix}`;
const room = agentRoomKey(surface, knight);
const helperRoom = agentRoomKey(surface, helper);
const principal = (name: string) => `archives-${name}`;
const owner = principal("owner");
const headers = { "x-task-principal": encodeURIComponent(owner) };
const path = "archive/history";
const hidden = "CANARY-private-🔒";
const phrase = `Find 10%_Done '🧭'`;

interface Entry {
	room: string;
	generation: string;
	segment: number;
	message: number;
	preview: string;
}

function detail(entry: Entry, extra = "") {
	return `${path}/${encodeURIComponent(entry.room)}?generation=${entry.generation}&segment=${entry.segment}${extra}`;
}

async function boot(dataDir: string, enabled: boolean) {
	const socket = join(dataDir, "app.sock");
	const assetDir = join(dataDir, "assets");
	mkdirSync(assetDir, { recursive: true });
	writeFileSync(join(assetDir, "index.html"), "<html>app</html>");
	const controls: { reverify?: () => Promise<string>; expired?: boolean } = {};
	let gated = false;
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
					identities: [`archive:${name}`],
				})),
			},
			// Leave the archived knight in storage but not in the second boot's seed list,
			// so the real delete/recreate operation is allowed.
			agents: (enabled ? ["guide", shadow] : ["guide", knight, shadow]).map(
				(name) => ({
					name,
					displayName: "Same display name",
					prompt: hidden,
				}),
			),
			coordinator: "guide",
		},
		plugins: [
			webConsole({
				dataDir,
				assetDir,
				origin: ORIGIN,
				surface,
				panes: ["rooms"],
				...(enabled && { archivedHistoryOwnerId: owner }),
				async verifier(request) {
					let name = request.headers.get("x-actor");
					if (name === "fallback") return admit();
					if (name === "owner" && controls.reverify)
						name = await controls.reverify();
					if (!name) return refuse("signed out");
					return admitAs(
						{ provider: "archive", subject: name, name },
						controls.expired ? new Date(0) : undefined,
					);
				},
			}),
			{
				name: "archive-probe",
				requires: [WEB_APP],
				setup({ services }) {
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async () => !gated,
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
	const { directory, team } = services.get(AGENTS);
	await until(async () => directory.agent("guide")?.character);
	const sql = host.context.database();
	return {
		socket,
		sql,
		team,
		directory,
		services,
		controls,
		log: new RoomLog(sql),
		turns: () => turns,
		gate(value: boolean) {
			gated = value;
			services.get(WEB_APP).onboarding.changed(owner);
		},
		stop: () => host.stop(),
	};
}

async function refused(response: Response) {
	expect([401, 403, 404]).toContain(response.status);
	expect(response.headers.get("cache-control")).toContain("no-store");
	const body = await response.text();
	for (const privateValue of [
		hidden,
		phrase,
		"private-helper",
		"private-latest",
		"private-first",
	])
		expect(body).not.toContain(privateValue);
}

describeDb("the configured owner's read-only archived agent history", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	let first: RoomMessage;
	let hit: RoomMessage;
	let second: RoomMessage;
	let last: RoomMessage;
	let line: RoomMessage;
	let helperHit: RoomMessage;
	const root = mkdtempSync(join(tmpdir(), "web-archive-"));
	const files = new FileDir(join(root, "web", "files"));
	const kept = files.put("read.txt", "text/plain", Buffer.from("read me"));
	const gone = { ...kept, id: crypto.randomUUID(), name: hidden };
	beforeAll(async () => {
		const off = await boot(root, false);
		try {
			const { sql, log, team } = off;
			// A legacy helper is loaded from storage by the next boot, with no live task.
			await sql`INSERT INTO agents (guild_id, name, display_name, prompt, avatar_prompt, parent, origin)
				VALUES (${teamId}, ${helper}, 'Old helper', ${hidden}, '', 'guide', ${agentRoomKey(surface, "guide")}),
					(${crypto.randomUUID()}, ${shadow}, 'Other team', ${hidden}, '', NULL, NULL)`;
			await team.createGroup({
				name: "pair",
				displayName: "Pair",
				members: ["guide", knight],
			});
			await team.archive(undefined, "pair");
			const write = (text: string, key: string = room) =>
				log.append({
					room: key,
					kind: "owner",
					author: "Owner",
					principalId: owner,
					text,
				});
			await log.append({
				room,
				kind: "agent",
				author: "Earlier generation",
				text: hidden,
				at: new Date(0),
			});
			first = await write("private-first");
			hit = await write(phrase);
			await write("unrelated");
			line = await log.append({
				room,
				kind: "system",
				author: "App",
				text: START_OVER_TEXT,
			});
			second = await write(START_OVER_TEXT);
			await write("Find 10xxDone '🧭'");
			await log.append({
				room,
				kind: "system",
				author: "App",
				text: START_OVER_TEXT,
			});
			last = await log.append({
				room,
				kind: "agent",
				agent: knight,
				author: "Knight",
				text: "private-latest",
				files: [kept, gone],
			});
			helperHit = await write("private-helper", helperRoom);
			for (const key of [
				agentRoomKey(surface, "guide"),
				`${surface}:group.pair`,
				`${surface}:agent.missing`,
				`else:agent.${knight}`,
				agentRoomKey(surface, shadow),
			])
				await write(hidden, key);
			await team.archive(undefined, knight);
			await team.archive(undefined, shadow);
			await refused(await rest(off, path, { headers }));
		} finally {
			await off.stop();
		}
		app = await boot(root, true);
		await app.team.archiveHelpers([helper], "Owner");
		expect(app.directory.agent(helper)?.status).toBe("archived");
	}, 30_000);
	afterAll(async () => {
		await app?.stop();
		rmSync(root, { recursive: true, force: true });
	});

	async function search(query = "") {
		const response = await rest(app, path + query, { headers });
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toContain("no-store");
		const result = (await response.json()) as {
			entries: Entry[];
			more: boolean;
			cursor?: string;
		};
		expect(JSON.stringify(result)).not.toContain(hidden);
		return result;
	}
	async function page(entry: Entry, extra = "") {
		const response = await rest(app, detail(entry, extra), { headers });
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toContain("no-store");
		const result = (await response.json()) as {
			messages: RoomMessage[];
			more: boolean;
			newer: boolean;
		};
		expect(JSON.stringify(result)).not.toContain(hidden);
		return result;
	}
	async function find(id: number) {
		const entry = (await search()).entries.find((one) => one.segment === id);
		if (!entry) throw new Error(`missing segment ${id}`);
		return entry;
	}

	test("lists one hit per nonempty segment, after scoping, with literal case-insensitive search", async () => {
		const list = await search();
		expect(list.entries.map((one) => one.segment)).toEqual([
			helperHit.id,
			last.id,
			second.id,
			first.id,
		]);
		expect(list.entries[0]).toMatchObject({
			room: helperRoom,
			helper: true,
			message: helperHit.id,
			readOnly: true,
		});
		expect(list.more).toBe(false);
		const top = await search("?limit=2");
		expect(top).toEqual({
			entries: list.entries.slice(0, 2),
			more: true,
			cursor: expect.any(String),
		});
		expect(await search(`?before=${last.id}&limit=2`)).toEqual({
			entries: list.entries.slice(2),
			more: false,
		});
		const matches = await search(
			`?query=${encodeURIComponent(phrase.toUpperCase())}`,
		);
		expect(matches.entries).toHaveLength(1);
		expect(matches.entries[0]).toMatchObject({
			room,
			segment: first.id,
			message: hit.id,
			preview: phrase,
			readOnly: true,
		});
		expect(
			(await search(`?query=${encodeURIComponent(hidden)}`)).entries,
		).toEqual([]);
		expect(
			(await search("?query=old%20helper")).entries.map((one) => one.room),
		).toEqual([helperRoom]);
	});

	test("opens the exact hit and pages either way without crossing a divider", async () => {
		const entry = await find(first.id);
		const atHit = await page(entry, `&message=${hit.id}&limit=1`);
		expect(atHit).toMatchObject({ messages: [hit], more: true, newer: true });
		expect(await page(entry, `&before=${hit.id}`)).toMatchObject({
			messages: [first],
			more: false,
		});
		expect(
			(await page(entry, `&after=${hit.id}`)).messages.map((m) => m.text),
		).toEqual(["unrelated"]);
		expect(
			(await page(await find(second.id))).messages.map((m) => m.text),
		).toEqual([START_OVER_TEXT, "Find 10xxDone '🧭'"]);
		expect((await page(await find(helperHit.id))).messages).toEqual([
			helperHit,
		]);
	});

	test("keeps original file checks, leaves ordinary rooms closed and makes no turn or read receipt", async () => {
		const entry = await find(last.id);
		expect((await page(entry)).messages).toEqual([
			{ ...last, files: [kept], expiredFiles: 1 },
		]);
		expect(await (await rest(app, `files/${kept.id}`)).text()).toBe("read me");
		expect((await rest(app, `files/${gone.id}`)).status).toBe(404);
		for (const key of [room, helperRoom]) {
			const url = `rooms/${encodeURIComponent(key)}`;
			await refused(await rest(app, `${url}/messages`));
			await refused(await rest(app, `${url}/start-over`, { method: "POST" }));
		}
		await refused(await rest(app, detail(entry), { method: "POST", headers }));
		expect(app.directory.agent(knight)?.status).toBe("archived");
		expect(app.directory.agent(helper)?.status).toBe("archived");
		expect(app.turns()).toBe(0);
		expect(
			await app.sql`SELECT 1 FROM web_room_reads WHERE room IN (${room}, ${helperRoom})`,
		).toHaveLength(0);
	});

	test("another owner can list the archive, not the text; an actorless fallback, unknown actor or old tab gets neither read", async () => {
		expect((await rest(app, "archive", { who: "other" })).status).toBe(200);
		expect((await rest(app, "archive", { who: "fallback" })).status).toBe(200);
		for (const url of [path, detail(await find(last.id))]) {
			for (const who of ["other", "fallback", "unknown", ""])
				await refused(await rest(app, url, { headers, who }));
			await refused(
				await rest(app, url, {
					headers: { "x-task-principal": principal("other") },
				}),
			);
			await refused(await rest(app, url));
		}
	});

	test("checks the original credential, onboarding and current grant again before delivery", async () => {
		const entry = await find(last.id);
		for (const url of [path, detail(entry)]) {
			for (const action of [
				"change",
				"logout",
				"gate",
				"expire",
				"restore",
				"revoke",
			]) {
				let checks = 0;
				app.controls.reverify = async () => {
					if (++checks === 1) return "owner";
					if (action === "gate") app.gate(true);
					if (action === "expire") app.controls.expired = true;
					if (action === "restore") await app.team.restore(knight);
					if (action === "revoke")
						await app.sql`DELETE FROM principal_roles WHERE principal_id = ${owner} AND role = 'owner'`;
					return action === "change"
						? "other"
						: action === "logout"
							? ""
							: "owner";
				};
				try {
					await refused(await rest(app, url, { headers }));
					expect(checks).toBeGreaterThan(1);
				} finally {
					delete app.controls.reverify;
					delete app.controls.expired;
					app.gate(false);
					if (action === "restore") await app.team.archive(undefined, knight);
					if (action === "revoke")
						await app.sql`INSERT INTO principal_roles (principal_id,role,source) VALUES (${owner}, 'owner', 'config') ON CONFLICT DO NOTHING`;
				}
			}
		}
	});

	test("rejects unknown, ambiguous, mixed-segment and malformed selections instead of falling back", async () => {
		const entry = await find(first.id);
		const bad = [
			"",
			"0",
			"0001",
			"1.5",
			"1e2",
			"9007199254740992",
			"'",
			"\u0000",
			"Ⅲ",
			"-1",
		];
		const ids = [helperHit.id, second.id, last.id, line.id].map(String);
		for (const key of ["segment", "message", "before", "after"]) {
			for (const value of [
				...bad,
				...(key === "segment"
					? [String(helperHit.id), String(hit.id), String(line.id)]
					: ids),
			]) {
				const url = new URL(detail(entry), ORIGIN);
				url.searchParams.set(key, value);
				const response = await rest(app, url.pathname.slice(1) + url.search, {
					headers,
				});
				expect([400, 404]).toContain(response.status);
			}
		}
		for (const key of [
			helperRoom,
			`${surface}:group.pair`,
			`${surface}:agent.unknown`,
			`${surface}:agent.guide`,
			`else:agent.${knight}`,
		])
			await refused(
				await rest(app, detail({ ...entry, room: key }), { headers }),
			);
		for (const extra of [
			"&segment=1",
			"&before=2&message=3",
			"&limit=0",
			"&archive=1",
			"&generation=",
		])
			expect((await rest(app, detail(entry, extra), { headers })).status).toBe(
				400,
			);
	});

	test("a former latest segment stays selected after restore, start-over and rearchive; recreating the name cannot inherit the link or text", async () => {
		const entry = await find(last.id);
		await app.team.restore(knight);
		await refused(await rest(app, detail(entry), { headers }));
		expect((await search()).entries.map((one) => one.room)).toEqual([
			helperRoom,
		]);
		await app.log.append({
			room,
			kind: "system",
			author: "App",
			text: START_OVER_TEXT,
		});
		await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "after restore",
		});
		await app.team.archive(undefined, knight);
		expect((await page(entry)).messages.map((m) => m.id)).toEqual([last.id]);
		// Core removal without the web cleanup can leave orphaned room rows.
		await app.team.remove(knight);
		const by = await app.services.get(IDENTITY).speakerFor(owner);
		await app.team.createAgent(by, {
			name: knight,
			displayName: "Same display name",
			prompt: hidden,
		});
		await until(async () => app.directory.agent(knight)?.character);
		const replacement = await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: "replacement",
		});
		await app.team.archive(undefined, knight);
		const fresh = await find(replacement.id);
		expect(fresh.generation).not.toBe(entry.generation);
		await refused(await rest(app, detail(entry), { headers }));
		await refused(
			await rest(app, detail({ ...fresh, generation: entry.generation }), {
				headers,
			}),
		);
		expect((await search()).entries.filter((one) => one.room === room)).toEqual(
			[fresh],
		);
		expect((await page(fresh)).messages).toEqual([replacement]);
	});
});
