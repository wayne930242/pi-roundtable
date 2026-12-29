import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	IDENTITY,
	type Logger,
	type RoundtablePlugin,
	TASK_LEDGER,
	type ToolContribution,
	taskLedger,
} from "pi-roundtable";
import { testHost } from "pi-roundtable/testing";
import type {
	ConfigView,
	PocketNote,
	PocketPage,
	PocketTask,
} from "../api-types.ts";
import { admitAs, refuse } from "../verifier.ts";
import { WEB_APP } from "../web-app.ts";
import { webConsole } from "../web-plugin.ts";
import { until } from "./app-fixture.ts";
import { Client, ORIGIN, ofType, rest } from "./e-host.ts";

const KNIGHTS = ["guide", "scout", "fixed"];

export async function pocketHost(
	pocket = true,
	legacyNavigation = false,
	plugins: RoundtablePlugin[] = [],
	{
		team = crypto.randomUUID(),
		formerIds = [],
		model,
		keyFile,
		reviewNewTasks = false,
	}: {
		/** The team's id, a new one unless given, and the ids it had before. */
		team?: string;
		formerIds?: string[];
		/** What the knights' models are, on a host whose own `COMPLETIONS` is asked. */
		model?: string;
		keyFile?: string;
		/** The coordinator looks over each new task of an owner. */
		reviewNewTasks?: boolean;
	} = {},
) {
	const dataDir = mkdtempSync(join(tmpdir(), "pocket-"));
	const socket = join(dataDir, "app.sock");
	const assetDir = join(dataDir, "assets");
	mkdirSync(assetDir);
	writeFileSync(join(assetDir, "index.html"), "<html>app</html>");
	const state = {
		gated: false,
		refused: false,
		expires: undefined as Date | undefined,
		turns: 0,
		/** Set, a check of the gate waits for it. */
		hold: undefined as (() => Promise<void>) | undefined,
	};
	const web = webConsole({
		dataDir,
		assetDir,
		origin: ORIGIN,
		...(keyFile && { vault: { keyFile } }),
		admission: "access",
		panes: { owner: ["rooms", "profile"], member: ["profile"] },
		appearance: { openCoordinator: true, pocket, legacyNavigation },
		verifier(request) {
			const name = request.headers.get("x-actor");
			if (!name || state.refused) return refuse("no assertion");
			return admitAs(
				{ provider: "pocket", subject: name, name },
				state.expires,
			);
		},
	});
	/** The web plugin's own logger: the host gives each plugin one. */
	let logger: Logger | undefined;
	let tools: readonly ToolContribution[] = [];
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: team, formerIds },
			...(model && { model }),
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: ["owner", "other"].map((name) => ({
					name,
					principal: `pocket-${name}`,
					identities: [`pocket:${name}`],
				})),
				members: { identities: ["pocket:member"] },
				provisioning: { app: "admitted" },
			},
			agents: KNIGHTS.map((name) => ({
				name,
				displayName: `Knight ${name}`,
				prompt: `You are ${name}.`,
				...(name === "fixed" && { fixedEntry: true }),
			})),
			coordinator: "guide",
		},
		plugins: [
			taskLedger({ reviewNewTasks }),
			{
				...web,
				async setup(context) {
					logger = context.logger;
					const contribution = await web.setup(context);
					tools = contribution.tools ?? [];
					return contribution;
				},
			},
			{
				name: "pocket-probe",
				requires: [WEB_APP],
				setup({ services }) {
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async () => {
							await state.hold?.();
							return !state.gated;
						},
					});
					return {
						events: {
							turnStarted: () => {
								state.turns++;
							},
						},
					};
				},
			},
			...plugins,
		],
	});
	if (!logger) throw new Error("the web plugin was not set up");
	const { services } = host.context;
	await until(async () => services.get(AGENTS).directory.agent("fixed"));
	// A room key names no team, so a knight of the same name that another file's host left in the
	// database would make this team's rooms nobody's.
	const sql = host.context.database();
	const names = [...KNIGHTS, "scout-1", "gone", "reborn"];
	await sql`DELETE FROM agents WHERE guild_id<>${team} AND name=ANY(${sql.array(names, "TEXT")})`;
	const ledger = services.get(TASK_LEDGER);
	const book = ledger.forOwner(
		await services.get(IDENTITY).speakerFor("pocket-owner"),
	);
	const clients = new Set<Client>();
	function request(
		path = "",
		method = "GET",
		body?: object,
		who = "owner",
		headers?: Record<string, string>,
	) {
		return rest({ socket }, `pocket${path}`, {
			method,
			who,
			...(headers && { headers }),
			...(body && { body: JSON.stringify(body) }),
		});
	}
	async function read<T>(response: Promise<Response>) {
		const r = await response;
		expect(r.status).toBe(200);
		return (await r.json()) as T;
	}
	return {
		state,
		team,
		ledger,
		book,
		agents: services.get(AGENTS),
		sql,
		logger,
		tools,
		request,
		config: async (who = "owner") =>
			(await read<ConfigView>(rest({ socket }, "config", { who }))).app,
		put: (id: string, body: object = {}, who = "owner") =>
			read<PocketNote>(request(`/${id}`, "PUT", body, who)),
		page: (query = "", who = "owner") =>
			read<PocketPage>(request(query, "GET", undefined, who)),
		post: (path: string, body?: object) =>
			read<PocketNote>(request(`/${path}`, "POST", body)),
		task: (id: string, body: object) =>
			read<{ note: PocketNote; task: PocketTask }>(
				request(`/${id}/task`, "POST", body),
			),
		async ready(who = "owner") {
			const client = await Client.open({ socket }, who, [
				"roundtable.app.v1",
				"roundtable.pocket.v1",
			]);
			if (!client) throw new Error("socket not admitted");
			clients.add(client);
			await client.take(ofType("ready"));
			return client;
		},
		gate(value: boolean) {
			state.gated = value;
			services.get(WEB_APP).onboarding.changed("pocket-owner");
		},
		async stop() {
			for (const client of clients) client.close();
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}
