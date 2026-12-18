import { expect, spyOn, test } from "bun:test";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
	AGENTS,
	agentRoomKey,
	defineRoundtable,
	groupRoomKey,
	JudgeError,
	type PluginContext,
	Roundtable,
	RUNTIME,
	taskLedger,
} from "pi-roundtable";
import {
	describeDb,
	recordingLogger,
	requireDatabase,
} from "pi-roundtable/testing";
import type {
	ArchivedHistoryView,
	ArchivedSegment,
	MessagesView,
	WorkMessagesView,
	WorkSourcesView,
} from "../api-types.ts";
import { admitAs, refuse, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { Client, ORIGIN, ofType, rest } from "../testing/e-host.ts";

const markers = (messages: unknown): string[] =>
	JSON.stringify(messages).match(/RESET_[A-Z_]+/g) ?? [];

// Real Pi sessions on disk. Only the provider is local: count what reaches it,
// including earlier user messages loaded into the first request after a restart.
async function boot(dataDir: string, id: string) {
	const surface = `reset-${id.slice(0, 8)}`;
	const owner = `owner-${surface}`;
	const guide = `guide-${id.slice(0, 8)}`;
	const writer = `writer-${id.slice(0, 8)}`;
	const headers = { "x-task-principal": owner };
	const socket = join(dataDir, "app.sock");
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	const core = createFauxCore({ provider: "faux", models: [{ id: "faux-1" }] });
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dataDir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	modelRuntime.registerProvider("faux", {
		api: core.api,
		apiKey: "test",
		baseUrl: "http://faux.invalid",
		streamSimple: core.streamSimple,
		models: [
			{
				id: "faux-1",
				name: "Faux",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100000,
				maxTokens: 1000,
			},
		],
	});
	const requests: string[][] = [];
	core.setResponses(
		Array.from({ length: 32 }, () => (input) => {
			requests.push(markers(input.messages));
			return fauxAssistantMessage("reply");
		}),
	);
	const observed: string[] = [];
	const noJudge = async (): Promise<never> => {
		throw new JudgeError("no remote judge");
	};
	let context: PluginContext | undefined;
	const { logger, lines } = recordingLogger();
	const defined = await defineRoundtable(
		{
			database: { url: requireDatabase() },
			dataDir,
			workDir: dataDir,
			team: { id },
			model: "faux/faux-1",
			thinking: "off",
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: [
					{ name: "Ada", principal: owner, identities: [`work:${owner}`] },
				],
			},
			agents: [guide, writer].map((name) => ({
				name,
				displayName: name,
				prompt: "Review the task.",
			})),
			coordinator: guide,
			plugins: [
				{
					name: "no-remote",
					providers: {
						judge: { askYesNo: noJudge, askChoice: noJudge, askScore: noJudge },
					},
					setup: () => ({}),
				},
				taskLedger(),
				webConsole({
					dataDir,
					assetDir: dataDir,
					origin: ORIGIN,
					surface,
					admission: "access",
					panes: { owner: ["rooms", "profile"], member: ["profile"] },
					appearance: { openCoordinator: true },
					archivedHistoryOwnerId: owner,
					auth: {
						mode: "verifier",
						verifier: (req) =>
							req.headers.get("x-actor") === "owner"
								? admitAs({ provider: "work", subject: owner, name: "Ada" })
								: refuse("absent"),
					},
				}),
				{
					name: "reset-probe",
					setup(ctx) {
						context = ctx;
						ctx.observe({ surface }, (msg) => {
							observed.push(msg.text);
						});
						return { piPackages: ["pi-self-compact"] };
					},
				},
			],
		},
		{ modelRuntime, logger },
	);
	const host = new Roundtable(defined.options, defined.plugins);
	const stop = () => host.shutdown("test");
	try {
		await host.run();
		if (!context) throw new Error("missing probe");
		const { queue, services } = context;
		const sql = context.database();
		const agents = services.get(AGENTS);
		const runtime = services.get(RUNTIME);
		const turns = spyOn(runtime, "runTurn");
		const startFresh = runtime.startFresh.bind(runtime);
		const fresh = spyOn(runtime, "startFresh");
		await until(async () => agents.directory.agent(writer)?.character, 12000);
		const opened = await Client.open({ socket }, "owner");
		if (!opened) throw new Error("missing socket");
		const tab = opened;
		await tab.take(ofType("ready"));
		async function get<T>(path: string): Promise<T> {
			const result = await rest({ socket }, path, { headers });
			expect(result.status).toBe(200);
			return (await result.json()) as T;
		}
		async function post(path: string) {
			const response = await rest({ socket }, path, {
				method: "POST",
				headers,
			});
			await response.text();
			expect(response.status).toBe(200);
		}
		function scene(name: string, room = agentRoomKey(surface, name)) {
			const key = encodeURIComponent(room);
			const path = `tasks/sources/${key}`;
			const quiet = () =>
				until(async () => queue.size(room) === 0 || undefined, 10000);
			const list = async () =>
				(await get<WorkSourcesView>("tasks/sources")).entries.filter(
					(s) => s.room === room,
				);
			const current = async () => {
				const entry = (await list()).find((s) => s.current);
				if (!entry) throw new Error("missing current segment");
				return entry;
			};
			const page = ({ generation, segment }: ArchivedSegment) =>
				get<WorkMessagesView>(
					`${path}?generation=${generation}&segment=${segment}`,
				);
			const send = ({ generation, segment }: ArchivedSegment, text: string) =>
				rest({ socket }, `${path}/resume`, {
					method: "POST",
					headers,
					body: JSON.stringify({ generation, segment, text }),
				});
			async function enqueue(text: string) {
				const id = crypto.randomUUID();
				tab.send({ type: "send", room, id, text });
				await tab.take((f) => f.type === "accepted" && f.id === id);
			}
			async function plain(text: string) {
				await enqueue(text);
				await until(
					async () => requests.at(-1)?.at(-1) === text || undefined,
					10000,
				);
				await quiet();
			}
			const history = async () =>
				markers(await runtime.recentTranscript(room, 50));
			const stale = async (link: ArchivedSegment, text: string) => {
				const before = {
					turns: turns.mock.calls.length,
					requests: requests.length,
					observed: observed.length,
				};
				const result = await send(link, text);
				await result.text();
				await quiet();
				const { current, readOnly, messages, schedules } = await page(link);
				return {
					status: result.status,
					current,
					readOnly,
					schedules,
					page: markers(messages),
					turns: turns.mock.calls.length - before.turns,
					requests: requests.slice(before.requests),
					observed: observed.slice(before.observed),
					saved: [
						...(await sql`SELECT text FROM web_room_messages WHERE room=${room} AND text=${text}`),
					],
				};
			};
			return {
				room,
				name,
				current,
				page,
				list,
				send,
				enqueue,
				plain,
				history,
				quiet,
				stale,
				restart: () => post(`rooms/${key}/start-over`),
				live: () => get<MessagesView>(`rooms/${key}/messages`),
			};
		}
		return {
			writer: scene(writer),
			guide: scene(guide),
			helper: scene(`${guide}-1`),
			pair: scene(surface, groupRoomKey(surface, surface)),
			team: agents.team,
			tab,
			socket,
			startFresh,
			queue,
			sql,
			requests,
			fresh,
			post,
			lines,
			archived: () => get<ArchivedHistoryView>("archive/history"),
			async stop() {
				tab.close();
				await stop();
			},
		};
	} catch (error) {
		await stop();
		throw error;
	}
}

const refused = {
	status: 404,
	current: false,
	readOnly: true,
	schedules: [],
	page: ["RESET_OLD"],
	turns: 0,
	requests: [],
	observed: [],
	saved: [],
};

describeDb("work links across runtime resets", () => {
	for (const action of ["archive", "restart"]) {
		test(`an interrupted ${action} cannot replay old Pi messages on reboot`, async () => {
			const dir = mkdtempSync(join(tmpdir(), "work-reset-"));
			const id = crypto.randomUUID();
			let app = await boot(dir, id);
			try {
				const { writer } = app;
				await writer.plain("RESET_OLD");
				const old = await writer.current();
				const session = [
					...new Bun.Glob("**/*.jsonl").scanSync({ cwd: dir, absolute: true }),
				].find((file) => readFileSync(file, "utf8").includes("RESET_OLD"));
				if (!session) throw new Error("missing Pi session");
				const target = join(dirname(session), "archive");
				writeFileSync(target, "blocked", { flag: "wx" });
				try {
					const path =
						action === "archive"
							? `agents/${writer.name}/archive`
							: `rooms/${encodeURIComponent(writer.room)}/start-over`;
					const result = await rest(app, path, { method: "POST" });
					await result.text();
					expect(result.ok).toBe(false);
				} finally {
					unlinkSync(target);
				}
				await app.stop();
				app = await boot(dir, id);
				if (action === "archive") await app.team.restore(writer.name);
				await app.writer.plain("RESET_NEW");
				expect(app.requests).toEqual([["RESET_NEW"]]);
				expect(await app.writer.stale(old, "RESET_STALE")).toEqual(refused);
				const link = await app.writer.current();
				await app.stop();
				app = await boot(dir, id);
				expect((await app.writer.send(link, "RESET_VALID")).status).toBe(200);
				await app.writer.quiet();
				expect(app.requests).toEqual([["RESET_NEW", "RESET_VALID"]]);
			} finally {
				await app.stop();
				rmSync(dir, { recursive: true, force: true });
			}
		}, 30000);
	}

	test("a send while the reservation is waiting stays with its answer", async () => {
		const dir = mkdtempSync(join(tmpdir(), "work-reset-"));
		const app = await boot(dir, crypto.randomUUID());
		const { writer, sql } = app;
		try {
			await writer.plain("RESET_OLD");
			const old = await writer.current();
			let reset: Promise<void> | undefined;
			let send: Promise<void> | undefined;
			await sql.begin(async (tx) => {
				await tx`LOCK TABLE web_room_resets IN SHARE MODE`;
				reset = writer.restart();
				await until(
					async () =>
						(
							await tx`SELECT 1 FROM pg_locks WHERE relation='web_room_resets'::regclass AND NOT granted AND mode='RowExclusiveLock'`
						)[0],
				);
				send = writer.plain("RESET_RACING");
				await Promise.race([send, Bun.sleep(200)]);
			});
			await Promise.all([reset, send]);
			expect(
				markers((await writer.page(await writer.current())).messages),
			).toEqual(["RESET_RACING"]);
			expect(await writer.stale(old, "RESET_STALE")).toEqual(refused);
			expect(app.requests).toEqual([["RESET_OLD"], ["RESET_RACING"]]);
		} finally {
			await app.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	}, 30000);

	test("a restored group does not give an unaddressed member its old backlog", async () => {
		const dir = mkdtempSync(join(tmpdir(), "work-reset-"));
		const app = await boot(dir, crypto.randomUUID());
		const { team, pair, guide, writer } = app;
		try {
			await team.createGroup({
				name: pair.name,
				displayName: "Pair",
				members: [guide.name, writer.name],
			});
			await pair.enqueue(`@${guide.name} RESET_OLD`);
			await until(async () => app.requests.length === 1 || undefined);
			await pair.quiet();
			await team.archive(undefined, pair.name);
			await team.restore(pair.name);
			await pair.enqueue(`@${writer.name} RESET_NEW`);
			await until(async () => app.requests.length === 2 || undefined);
			await pair.quiet();
			expect(app.requests).toEqual([["RESET_OLD"], ["RESET_NEW"]]);
		} finally {
			await app.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	}, 30000);

	for (const source of ["accepted send", "old block"]) {
		test(`${source} cannot enter a different conversation`, async () => {
			const dir = mkdtempSync(join(tmpdir(), "work-reset-"));
			const app = await boot(dir, crypto.randomUUID());
			const { writer, queue, team, sql, tab } = app;
			const { room, name } = writer;
			const release = Promise.withResolvers<void>();
			try {
				await writer.plain("RESET_OLD");
				const holding = queue.run(room, () => release.promise);
				const id = crypto.randomUUID();
				const queued = () =>
					until(async () => queue.size(room) === 2 || undefined);
				if (source === "accepted send") {
					await writer.enqueue("RESET_RACING");
					await queued();
					await team.archive(undefined, name);
					await team.restore(name);
					release.resolve();
					await writer.quiet();
					const [row] =
						await sql`SELECT delivery FROM web_room_messages WHERE room=${room} AND text='RESET_RACING'`;
					expect(row.delivery).toBe("cancelled");
				} else {
					const text = "```options\n- title: RESET_OPTION\n- title: Other\n```";
					const [row] =
						await sql`INSERT INTO web_room_messages (room,kind,author_name,text) VALUES (${room},'agent',${name},${text}) RETURNING id`;
					const reset = writer.restart();
					await queued();
					tab.send({
						type: "block_answer",
						id,
						room,
						message: Number(row.id),
						block: 0,
						answer: { kind: "pick", fields: [["picked", "RESET_OPTION"]] },
					});
					const answers = () =>
						sql`SELECT 1 FROM web_room_block_answers WHERE room=${room}`;
					await until(async () => (await answers())[0]);
					release.resolve();
					await reset;
					const reply = await tab.take((f) => "id" in f && f.id === id);
					expect(reply.type).toBe("block_refused");
					expect(await answers()).toHaveLength(0);
					expect(
						await sql`SELECT 1 FROM web_room_messages WHERE room=${room} AND kind='owner' AND text LIKE '%RESET_OPTION%'`,
					).toHaveLength(0);
				}
				await holding;
				await writer.plain("RESET_NEW");
				expect(app.requests).toEqual([["RESET_OLD"], ["RESET_NEW"]]);
			} finally {
				release.resolve();
				await app.stop();
				rmSync(dir, { recursive: true, force: true });
			}
		}, 30000);
	}

	test("queued old link and first new send straddle archive and restore", async () => {
		const dir = mkdtempSync(join(tmpdir(), "work-reset-"));
		const app = await boot(dir, crypto.randomUUID());
		const { writer, queue, team } = app;
		const release = Promise.withResolvers<void>();
		try {
			await writer.plain("RESET_OLD");
			const old = await writer.current();
			const blocker = queue.run(writer.room, () => release.promise);
			const stale = writer.send(old, "RESET_STALE");
			try {
				await until(async () => queue.size(writer.room) === 2 || undefined);
				await team.archive(undefined, writer.name);
				const restored = await Promise.allSettled([
					team.restore(writer.name),
					team.restore(writer.name),
				]);
				expect(restored.filter((r) => r.status === "fulfilled")).toHaveLength(
					1,
				);
				await writer.enqueue("RESET_NEW");
			} finally {
				release.resolve();
				await blocker;
			}
			expect((await stale).status).toBe(404);
			await until(async () => app.requests.length === 2 || undefined);
			await writer.quiet();
			expect(app.requests).toEqual([["RESET_OLD"], ["RESET_NEW"]]);
			expect(await writer.stale(old, "RESET_LATE")).toEqual(refused);
			expect((await writer.current()).segment).not.toBe(old.segment);
		} finally {
			release.resolve();
			await app.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	}, 30000);

	test("a group and a helper restored after a cold boot keep the old links read-only", async () => {
		const dir = mkdtempSync(join(tmpdir(), "work-reset-"));
		const id = crypto.randomUUID();
		let app = await boot(dir, id);
		try {
			const { sql, helper, guide, writer, pair } = app;
			await sql`INSERT INTO agents (guild_id,name,display_name,prompt,avatar_prompt,parent,origin)
				VALUES (${id},${helper.name},'Old helper','Review.','',${guide.name},${guide.room})`;
			await app.team.createGroup({
				name: pair.name,
				displayName: "Pair",
				members: [guide.name, writer.name],
			});
			for (const { room } of [helper, pair]) {
				await sql`INSERT INTO web_room_messages (room,kind,author_name,text) VALUES (${room},'owner','Ada','RESET_OLD')`;
			}
			await app.stop();
			app = await boot(dir, id);
			const oldHelper = await app.helper.current();
			const oldGroup = await app.pair.current();
			await app.team.archiveHelpers([helper.name], "Ada");
			await app.team.archive(undefined, pair.name);
			await app.stop();
			app = await boot(dir, id);
			expect(await app.team.restoreHelpers([helper.name])).toEqual([
				helper.name,
			]);
			await app.team.restore(pair.name);
			expect(await app.helper.stale(oldHelper, "RESET_STALE")).toEqual(refused);
			expect(await app.pair.stale(oldGroup, "RESET_STALE")).toEqual(refused);
			expect(app.requests).toEqual([]);
		} finally {
			await app.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	}, 30000);

	test("if the boundary itself cannot be recorded the runtime does not reset", async () => {
		const dir = mkdtempSync(join(tmpdir(), "work-reset-"));
		const app = await boot(dir, crypto.randomUUID());
		const { writer, sql } = app;
		try {
			await writer.plain("RESET_CONTROL");
			const link = await writer.current();
			await sql`ALTER TABLE web_room_resets ADD CONSTRAINT deny_reset CHECK (false) NOT VALID`;
			try {
				const response = await rest(
					app,
					`rooms/${encodeURIComponent(writer.room)}/start-over`,
					{ method: "POST" },
				);
				expect(response.ok).toBe(false);
			} finally {
				await sql`ALTER TABLE web_room_resets DROP CONSTRAINT deny_reset`;
			}
			expect(app.fresh.mock.calls).toHaveLength(0);
			expect((await writer.send(link, "RESET_CONTINUE")).status).toBe(200);
			await writer.quiet();
			expect(app.requests.at(-1)).toEqual(["RESET_CONTROL", "RESET_CONTINUE"]);
		} finally {
			await app.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	}, 30000);

	test("a new send while the reset returns cannot land above its divider", async () => {
		const dir = mkdtempSync(join(tmpdir(), "work-reset-"));
		const app = await boot(dir, crypto.randomUUID());
		const { writer, fresh, startFresh } = app;
		const reset = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		try {
			await writer.plain("RESET_OLD");
			const old = await writer.current();
			fresh.mockImplementationOnce(async (channel) => {
				await startFresh(channel);
				reset.resolve();
				await release.promise;
			});
			const restarting = writer.restart();
			let sending: Promise<void> | undefined;
			try {
				await reset.promise;
				sending = writer.enqueue("RESET_RACING");
				// Acceptance must wait: Pi can still fail before the reset returns.
				const accepted = await Promise.race([
					sending.then(() => true),
					Bun.sleep(150).then(() => false),
				]);
				expect(accepted).toBe(false);
			} finally {
				release.resolve();
				await Promise.all([restarting, sending]);
			}
			await until(async () => app.requests.length === 2 || undefined);
			await writer.quiet();
			expect(app.requests).toEqual([["RESET_OLD"], ["RESET_RACING"]]);
			expect(await writer.stale(old, "RESET_STALE")).toEqual(refused);
			const live = await writer.current();
			expect(markers((await writer.page(live)).messages)).toEqual([
				"RESET_RACING",
			]);
			expect((await writer.send(live, "RESET_VALID")).status).toBe(200);
			await writer.quiet();
			expect(app.requests.at(-1)).toEqual(["RESET_RACING", "RESET_VALID"]);
		} finally {
			release.resolve();
			await app.stop();
			rmSync(dir, { recursive: true, force: true });
		}
	}, 30000);

	for (const action of ["archive and restore", "failed divider"] as const) {
		test(`${action}: only the new segment can dispatch, even after a new host loads the same files`, async () => {
			const dir = mkdtempSync(join(tmpdir(), "work-reset-"));
			const id = crypto.randomUUID();
			let app = await boot(dir, id);
			try {
				const { writer, guide, fresh, sql } = app;
				await guide.plain("RESET_CONTROL");
				const control = await guide.current();
				await writer.plain("RESET_FIRST");
				const first = await writer.current();
				await writer.restart();
				await writer.plain("RESET_OLD");
				const old = await writer.current();
				expect(old.segment).not.toBe(first.segment);
				expect(await writer.history()).toEqual(["RESET_OLD"]);
				if (action === "archive and restore") {
					await app.post(`agents/${writer.name}/archive`);
					expect(await writer.list()).toEqual([]);
					expect((await app.archived()).entries).toContainEqual(
						expect.objectContaining({ segment: old.segment, readOnly: true }),
					);
					expect((await writer.send(old, "RESET_HIDDEN")).status).toBe(404);
					await app.post(`agents/${writer.name}/restore`);
				} else {
					await sql`ALTER TABLE web_room_messages ADD CONSTRAINT fail_reset_divider CHECK (kind <> 'system' OR text <> 'Conversation started over') NOT VALID`;
					try {
						await writer.restart();
					} finally {
						await sql`ALTER TABLE web_room_messages DROP CONSTRAINT fail_reset_divider`;
					}
					expect(
						app.lines.some((line) =>
							line.message.includes("fail_reset_divider"),
						),
					).toBe(true);
				}
				expect(
					fresh.mock.calls.filter(([key]) => key === writer.room),
				).toHaveLength(2);
				expect(await writer.history()).toEqual([]);
				const before = await writer.stale(old, "RESET_BEFORE");
				await app.stop();
				app = await boot(dir, id);
				expect(app.requests).toEqual([]);
				const next = app.writer;
				const empty = await next.stale(old, "RESET_AFTER");
				await next.plain("RESET_NEW");
				const populated = await next.stale(old, "RESET_POPULATED");
				expect({ before, empty, populated }).toEqual({
					before: refused,
					empty: refused,
					populated: refused,
				});
				const live = await next.current();
				expect(live.generation).toBe(old.generation);
				expect(live.segment).not.toBe(old.segment);
				expect(markers((await next.live()).messages)).toEqual(["RESET_NEW"]);
				expect((await next.send(live, "RESET_CONTINUE")).status).toBe(200);
				await next.quiet();
				expect(await next.history()).toEqual(["RESET_NEW", "RESET_CONTINUE"]);
				expect(markers((await next.page(first)).messages)).toEqual([
					"RESET_FIRST",
				]);
				expect(markers((await next.page(old)).messages)).toEqual(["RESET_OLD"]);
				expect((await app.guide.send(control, "RESET_SAME")).status).toBe(200);
				await app.guide.quiet();
				expect(app.requests).toEqual([
					["RESET_NEW"],
					["RESET_NEW", "RESET_CONTINUE"],
					["RESET_CONTROL", "RESET_SAME"],
				]);
			} finally {
				await app.stop();
				rmSync(dir, { recursive: true, force: true });
			}
		}, 30000);
	}
});
