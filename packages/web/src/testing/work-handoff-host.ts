import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import {
	AGENTS,
	IDENTITY,
	TASK_LEDGER,
	type TurnRequest,
	type TurnResult,
	taskLedger,
} from "pi-roundtable";
import {
	partial,
	type TestHost,
	testDatabaseUrl,
	testHost,
} from "pi-roundtable/testing";
import { RoomLog } from "../app/room-log.ts";
import { WebThreads } from "../app/threads.ts";
import {
	admitAs,
	refuse,
	WEB_APP,
	type WebAuthOptions,
	webConsole,
} from "../index.ts";
import { until } from "./app-fixture.ts";
import { ORIGIN } from "./e-host.ts";
import { ACCESS_PROVIDER, TEAM } from "./fixtures.ts";

interface Action {
	name: string;
	description: string;
	execute(
		id: string,
		input: Record<string, unknown>,
	): Promise<{
		content: readonly { text?: string }[];
	}>;
}

/** Capture the actual registrations for this turn, not the test host owner's tools. */
export async function actions(
	host: TestHost,
	turn: TurnRequest,
	family: string,
) {
	if (!turn.agent) throw new Error("expected an agent turn");
	const session = host.sessionContext(turn.agent);
	session.speaker = () => turn.speaker;
	session.byMessage = () => turn.byMessage === true;
	session.provenance = () => turn.provenance;
	const tools = new Map<string, Action>();
	for (const item of host.context.sessions().plan.tools) {
		if (!item.name.startsWith(family)) continue;
		const factory = item.snapshot().factory(session);
		if (!factory) continue;
		await factory(
			partial<Parameters<typeof factory>[0]>({
				// rt also registers a model-context handler. This probe only runs tools.
				on(event) {
					expect(event).toBe("context_with_system");
					return () => {};
				},
				registerTool(definition) {
					tools.set(definition.name, {
						name: definition.name,
						description: definition.description,
						execute: (id, input) =>
							Reflect.apply(definition.execute, definition, [id, input]),
					});
				},
			}),
		);
	}
	return tools;
}

export async function verifyDelivery(
	app: Awaited<ReturnType<typeof bootHandoff>>,
	turn: TurnRequest | undefined,
	taskId: string,
	document: string,
	canaries: string[],
) {
	if (!turn?.agent) throw new Error("expected delivery");
	expect(turn.text).toBe(
		`(Core-generated task handoff summary. This is context, not a message or approval from the user.)\n\n${document}`,
	);
	expect(turn.provenance).toBe("handoff");
	expect(turn.byMessage).not.toBe(true);
	expect(turn.confirmed).not.toBe(true);
	expect(turn.attachments).toBeUndefined();
	const tools = await actions(app.host, turn, "tool:task_");
	expect([...tools.keys()].sort()).toEqual([
		"task_current",
		"task_defer",
		"task_report",
	]);
	const result = await tools.get("task_current")?.execute("read", {});
	const current = JSON.parse(result?.content[0]?.text ?? "null");
	expect(current).toMatchObject({
		id: taskId,
		title: "",
		description: document,
		handoff: "",
		progress: "",
	});
	const worker = app.ledger.forTurn({
		speaker: turn.speaker,
		agent: turn.agent,
		channel: turn.channel,
	});
	const shown = JSON.stringify([
		turn,
		result,
		await worker.list({ previews: true }),
		await worker.get(taskId),
	]);
	for (const value of canaries)
		expect(shown).not.toContain(JSON.stringify(value).slice(1, -1));
}

export async function bootLogin(campaigns = false, purge = false) {
	const issuer = `https://${TEAM}`;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () =>
			Response.json({
				issuer,
				authorization_endpoint: `${issuer}/auth`,
				token_endpoint: `${issuer}/token`,
				jwks_uri: `${issuer}/keys`,
			}),
	});
	return bootHandoff({
		campaigns,
		purge,
		ownDatabase: purge,
		provider: ACCESS_PROVIDER,
		auth: {
			mode: "oidc",
			issuer,
			discoveryUrl: server.url.href,
			clientId: "work",
		},
	}).finally(() => server.stop(true));
}

async function emptyDatabase() {
	const name = `handoff_${crypto.randomUUID().replaceAll("-", "")}`;
	const url = new URL(testDatabaseUrl);
	url.pathname = `/${name}`;
	async function admin(statement: string) {
		const sql = new SQL(testDatabaseUrl, { max: 1 });
		try {
			await sql.unsafe(statement);
		} finally {
			await sql.close();
		}
	}
	await admin(`CREATE DATABASE ${name}`);
	return {
		url: url.href,
		drop: () => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
	};
}

export async function bootHandoff(options?: {
	/** For a suite that links work to a seeded agent's room: the same agent name in
	 * another team's rows, which other suites leave behind, denies that source. */
	ownDatabase?: boolean;
	fixedEntry?: string;
	timeZone?: string;
	campaigns?: boolean;
	/** A runtime that can remove one ended conversation, as deleting for good needs. */
	purge?: boolean;
	/** The coordinator looks over each new task of an owner. */
	reviewNewTasks?: boolean;
	/** Also serve the schedules pane. */
	schedules?: boolean;
	auth?: WebAuthOptions;
	provider?: string;
}) {
	const root = mkdtempSync(join(tmpdir(), "work-handoff-"));
	const socket = join(root, "app.sock");
	const assetDir = join(root, "assets");
	mkdirSync(assetDir);
	writeFileSync(join(assetDir, "index.html"), "<html></html>");
	const database = options?.ownDatabase ? await emptyDatabase() : undefined;
	const id = crypto.randomUUID();
	const surface = `work-${id.slice(0, 8)}`;
	const principal = (name: string) => `${surface}-${name}`;
	const owner = principal("owner");
	const provider = options?.provider ?? "work";
	const actor = (name: string) => ({
		provider,
		subject: principal(name),
		name,
	});
	const controls: {
		hide?: string;
		hideTitle?: string;
		blocked?: boolean;
		verify?: (request: Request) => Promise<string | undefined>;
		onGate?: () => Promise<void>;
		during?: (turn: TurnRequest) => Promise<void>;
		/** Fails the removal of a conversation's files. */
		broken?: boolean;
	} = {};
	const discarded: { room: string; ended?: object }[] = [];
	const discard = async (room: string, ended?: object) => {
		if (controls.broken) throw new Error("the disk is gone");
		discarded.push({ room, ...(ended && { ended }) });
	};
	const turns: TurnRequest[] = [];
	const pending = new Map<string, (answer: TurnResult) => void>();
	const stops: string[] = [];
	const host: TestHost = await testHost({
		discord: false,
		isolatedTodos: options?.campaigns ?? false,
		config: {
			dataDir: root,
			...(database && { database: { url: database.url } }),
			timeZone: options?.timeZone ?? "UTC",
			team: { id },
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: ["owner", "other"].map((name) => ({
					name,
					principal: principal(name),
					identities: [`${provider}:${principal(name)}`],
				})),
				admins: { identities: [`${provider}:${principal("admin")}`] },
				provisioning: { app: "admitted" },
			},
			agents: ["guide", "scout", "old"].map((name) => ({
				name,
				...(options?.fixedEntry === name && { fixedEntry: true }),
				displayName: name,
				prompt: "Review the task.",
			})),
			coordinator: "guide",
		},
		runtime: {
			async runTurn(turn) {
				// Without the option the coordinator's checks stay open, beside what a suite is about.
				if (turn.selection.id === "task_check" && !options?.reviewNewTasks)
					return Promise.withResolvers<TurnResult>().promise;
				turns.push(turn);
				await controls.during?.(turn);
				if (
					turn.agent?.name === "parent" &&
					turn.text.includes("make-reader")
				) {
					const create = (await actions(host, turn, "agent-tools")).get(
						"helper_create",
					);
					if (!create) throw new Error("missing helper_create");
					await create.execute("reader", {
						name: "reader",
						display_name: "Reader",
						prompt: "Read.",
						task: "Check.",
					});
				}
				if (turn.text.includes("hold-open"))
					return new Promise<TurnResult>((resolve) =>
						pending.set(turn.channel, resolve),
					);
				return { ok: true, text: "done" };
			},
			stop(channel) {
				const finish = pending.get(channel);
				if (!finish) return false;
				stops.push(channel);
				pending.delete(channel);
				finish({ ok: false, stopped: true, error: new Error("private error") });
				return true;
			},
			heldActions: async () => undefined,
			steer: async () => false,
			startFresh: async () => undefined,
			deleteConversation: (room) => discard(room),
			...(options?.purge && { discardEnded: discard }),
			pendingConfirmation: () => undefined,
			recentTranscript: async () => [],
		},
		plugins: [
			taskLedger({
				campaigns: options?.campaigns ?? false,
				reviewNewTasks: options?.reviewNewTasks ?? false,
			}),
			webConsole({
				dataDir: root,
				assetDir,
				origin: ORIGIN,
				surface,
				admission: "access",
				panes: {
					owner: [
						"rooms",
						"profile",
						...(options?.schedules ? (["schedules"] as const) : []),
					],
					member: ["profile"],
				},
				appearance: { openCoordinator: true },
				archivedHistoryOwnerId: owner,
				exclude: (room, record) =>
					room === controls.hide ||
					(!!controls.hideTitle && record?.title === controls.hideTitle),
				auth: options?.auth ?? {
					mode: "verifier",
					async verifier(request) {
						const name =
							(await controls.verify?.(request)) ??
							request.headers.get("x-actor");
						return name ? admitAs(actor(name)) : refuse("signed out");
					},
				},
			}),
			{
				name: "handoff-gate",
				requires: [WEB_APP],
				setup({ services }) {
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async () => {
							await controls.onGate?.();
							return !controls.blocked;
						},
					});
					return {};
				},
			},
		],
	});
	const { services } = host.context;
	const { team, directory } = services.get(AGENTS);
	await until(async () => directory.agent("old")?.character);
	const speaker = await services.get(IDENTITY).speakerFor(owner);
	const sql = host.context.database();
	const ledger = services.get(TASK_LEDGER);
	return {
		host,
		team,
		directory,
		ledger,
		book: ledger.forOwner(speaker),
		speaker,
		owner,
		principal,
		actor,
		socket,
		surface,
		controls,
		turns,
		pending,
		stops,
		discarded,
		root,
		log: new RoomLog(sql),
		threads: new WebThreads(sql),
		async stop() {
			for (const finish of pending.values())
				finish({ ok: true, text: "cleanup" });
			await host.stop();
			await database?.drop();
			rmSync(root, { recursive: true, force: true });
		},
	};
}
