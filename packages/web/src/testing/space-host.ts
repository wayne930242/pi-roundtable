import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	type HttpRoute,
	IDENTITY,
	type RoundtablePlugin,
	TASK_LEDGER,
	type TaskLedgerView,
	type TurnRequest,
	type TurnResult,
	taskLedger,
} from "pi-roundtable";
import { recordingLogger, testHost } from "pi-roundtable/testing";
import { APP_PROTOCOL, type ConfigView, SPACE_PROTOCOL } from "../api-types.ts";
import type { SpaceOptions, WebAuthOptions } from "../options-types.ts";
import type {
	RecordSaved,
	SpaceData,
	SpacePressed,
	SpaceRefusal,
	SpacesView,
	SpaceView,
} from "../space/api-types.ts";
import { healthHost } from "../space/example/health.ts";
import type { SpaceSource } from "../space/types.ts";
import { admitAs, refuse } from "../verifier.ts";
import { WEB_APP } from "../web-app.ts";
import { webConsole } from "../web-plugin.ts";
import { until } from "./app-fixture.ts";
import { Client, ORIGIN, ofType, rest } from "./e-host.ts";

/** The example's watch, which has nothing to tell. */
export const watch: SpaceSource = {
	id: "watch",
	name: healthHost.sources?.watch?.name ?? "Watch",
	series: healthHost.sources?.watch?.series ?? {},
	read: async () => ({}),
};

export const OWNER = "space-owner";
export const OTHER = "space-other";

interface Options {
	spaces?: SpaceOptions | null;
	helpers?: false;
	locale?: string;
	routing?: "path" | "hash";
	legacyNavigation?: boolean;
	pocket?: boolean;
	openCoordinator?: boolean;
	ledger?: boolean;
	/** The coordinator looks over each new task of an owner. */
	reviewNewTasks?: boolean;
	timeZone?: string;
	/** What a knight does with a turn; it answers at once unless given. */
	runTurn?(turn: TurnRequest): Promise<TurnResult>;
	/** The team of a host that ran before, whose rows this one goes on with. */
	team?: string;
	plugins?: RoundtablePlugin[];
	/** The page as it was built, with the one a plan is tried on beside it. */
	assets?: string;
	/** For a real browser: the page as it was built, where that browser finds it, and the socket behind it. */
	browser?: { assetDir: string; origin: string; socket: string };
	/** Signs people in by a session of the app instead, whose people come from this provider. */
	oidc?: { auth: WebAuthOptions; provider: string };
}

/** A real host of two owners and three members, each with a login of their own. */
export async function spaceHost({
	spaces = { sources: [watch] },
	helpers,
	locale,
	routing,
	legacyNavigation = false,
	pocket = false,
	openCoordinator = true,
	ledger = true,
	reviewNewTasks = false,
	runTurn = async () => ({ ok: true, text: "Done." }),
	team = crypto.randomUUID(),
	plugins = [],
	assets,
	browser,
	oidc,
}: Options = {}) {
	const provider = oidc?.provider ?? "space";
	const dataDir = mkdtempSync(join(tmpdir(), "space-"));
	const socket = browser?.socket ?? join(dataDir, "app.sock");
	const assetDir = browser?.assetDir ?? assets ?? join(dataDir, "assets");
	if (!browser && !assets) {
		// Beside the page, the one a plan is tried on.
		mkdirSync(join(assetDir, "check"), { recursive: true });
		writeFileSync(join(assetDir, "check", "run.mjs"), "");
		writeFileSync(join(assetDir, "index.html"), "<html>app</html>");
		if (spaces?.guests) {
			const guest = join(dataDir, "dist-guest");
			mkdirSync(join(guest, "assets"), { recursive: true });
			writeFileSync(join(guest, "index.html"), "<html>shared spaces</html>");
			writeFileSync(join(guest, "theme-init.js"), "'theme';");
			writeFileSync(join(guest, "assets", "entry.js"), "'guest page';");
		}
	}
	// testHost has one real listener. Capture the separate guest handler in memory.
	let guestRoute: HttpRoute | undefined;
	const state = { gated: false, refused: false };
	const turns: TurnRequest[] = [];
	const web = webConsole({
		dataDir,
		assetDir,
		origin: browser?.origin ?? ORIGIN,
		admission: "access",
		panes: {
			owner: ["rooms", "schedules", "profile"],
			member: ["profile"],
		},
		appearance: { openCoordinator, legacyNavigation, pocket },
		...(locale && { presentation: { locale } }),
		...(routing && { routing }),
		...(spaces && { spaces }),
		...(oidc
			? { auth: oidc.auth }
			: {
					verifier(request: Request) {
						// A browser sends the cookie with all it asks for, frames and sockets too.
						const name =
							request.headers.get("x-actor") ??
							/(?:^|; )actor=(\w+)/.exec(
								request.headers.get("cookie") ?? "",
							)?.[1];
						if (!name || state.refused) return refuse("no assertion");
						return admitAs({ provider, subject: name, name });
					},
				}),
	});
	/** What the web plugin logs. */
	const log = recordingLogger();
	const host = await testHost({
		isolatedTodos: reviewNewTasks,
		discord: false,
		runtime: {
			runTurn(turn) {
				turns.push(turn);
				return runTurn(turn);
			},
			steer: async () => false,
			stop: () => false,
			startFresh: async () => undefined,
			deleteConversation: async () => undefined,
			pendingConfirmation: () => undefined,
			heldActions: async () => undefined,
			recentTranscript: async () => [],
		},
		config: {
			dataDir,
			team: { id: team },
			...(helpers === false && { helpers }),
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: ["owner", "other"].map((name) => ({
					name,
					principal: `space-${name}`,
					identities: [`${provider}:${name}`],
				})),
				members: {
					identities: ["member", "guest", "former"].map(
						(name) => `space:${name}`,
					),
				},
				provisioning: { app: "admitted" },
			},
			agents: [
				{ name: "guide", displayName: "Guide", prompt: "You guide." },
				{ name: "health", displayName: "Nurse", prompt: "You advise." },
			],
			coordinator: "guide",
		},
		plugins: [
			...(ledger ? [taskLedger({ reviewNewTasks })] : []),
			{
				...web,
				async setup(context) {
					const guest = spaces?.guests;
					const built = await web.setup(
						Object.create(context, {
							logger: { value: log.logger },
							...(guest && {
								listener: {
									value: (id: string) =>
										id === guest.listener
											? { socketPath: join(dataDir, "guests.sock") }
											: context.listener(id),
								},
							}),
						}),
					);
					if (!guest || !built.http) return built;
					guestRoute = built.http.find(
						(route) => route.listener === guest.listener,
					);
					return {
						...built,
						http: built.http.filter((route) => route !== guestRoute),
					};
				},
			},
			{
				name: "space-probe",
				requires: [WEB_APP],
				setup({ services }) {
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async () => !state.gated,
					});
					return {};
				},
			},
			...plugins,
		],
	});
	const { services } = host.context;
	// A knight can take a task once the team has written it down.
	const { directory } = services.get(AGENTS);
	await until(async () => directory.agent("health"));
	const clients = new Set<Client>();
	const request = (
		path = "",
		method = "GET",
		body?: object,
		who = "owner",
		headers?: Record<string, string>,
	) =>
		rest({ socket }, `spaces${path}`, {
			method,
			who,
			...(headers && { headers }),
			...(body && { body: JSON.stringify(body) }),
		});
	/** Any other request below the mount's `api/`. */
	const call = (path: string, method: string, who: string, body?: object) =>
		rest({ socket }, path, {
			method,
			who,
			...(body && { body: JSON.stringify(body) }),
		});
	/** The headers of the page itself. */
	const pageHeaders = async () =>
		(
			await fetch("http://localhost/console/", {
				headers: { "x-actor": "owner" },
				unix: socket,
			} as never)
		).headers;
	async function ok<T>(asked: Promise<Response>): Promise<T> {
		const response = await asked;
		const text = await response.text();
		expect([response.status, response.status === 200 ? "" : text]).toEqual([
			200,
			"",
		]);
		return JSON.parse(text) as T;
	}
	return {
		testHost: host,
		team,
		guestRoute,
		state,
		log: log.lines,
		services,
		/** Every turn a knight was called for. */
		turns,
		sql: host.context.database(),
		request,
		call,
		pageHeaders,
		ok,
		config: async (who = "owner") =>
			(await ok<ConfigView>(rest({ socket }, "config", { who }))).app,
		shelf: (query = "", who = "owner") =>
			ok<SpacesView>(request(query, "GET", undefined, who)),
		view: (id: string) => ok<SpaceView>(request(`/${id}`)),
		data: (id: string, query = "") =>
			ok<SpaceData>(request(`/${id}/data${query}`)),
		add: (id: string, body: object) =>
			ok<RecordSaved>(request(`/${id}/records`, "POST", body)),
		press: (id: string, body: object) =>
			ok<SpacePressed>(request(`/${id}/press`, "POST", body)),
		/** The owner's tasks, as his own board has them. */
		book: async (who = OWNER) =>
			services
				.get(TASK_LEDGER)
				.forOwner(await services.get(IDENTITY).speakerFor(who)),
		/** While `run` goes, a call of the owner's book passes through `through`, which may stop or wait. */
		async ledgerThrough<K extends keyof TaskLedgerView>(
			key: K,
			through: (
				call: NonNullable<TaskLedgerView[K]>,
			) => NonNullable<TaskLedgerView[K]>,
			run: () => Promise<void>,
		) {
			const ledger = services.get(TASK_LEDGER);
			const { forOwner } = ledger;
			// The book itself, and no other object in its place: the core knows a book's turns by it.
			ledger.forOwner = (speaker) => {
				const book = forOwner(speaker);
				const call = book[key];
				if (typeof call !== "function") throw new Error(`no ${key}`);
				const bound = call.bind(book) as NonNullable<TaskLedgerView[K]>;
				book[key] = through(bound) as (typeof book)[K];
				return book;
			};
			try {
				await run();
			} finally {
				ledger.forOwner = forOwner;
			}
		},
		/** Asks for a refusal and gives its status and code. */
		async refused(asked: Promise<Response>) {
			const response = await asked;
			const body = (await response.json()) as SpaceRefusal;
			return { status: response.status, ...body };
		},
		async page(who = "owner", protocols = [APP_PROTOCOL, SPACE_PROTOCOL]) {
			const client = await Client.open({ socket }, who, protocols);
			if (!client) throw new Error("socket not admitted");
			clients.add(client);
			await client.take(ofType("ready"));
			return client;
		},
		gate(value: boolean) {
			state.gated = value;
			services.get(WEB_APP).onboarding.changed(OWNER);
		},
		async stop() {
			for (const client of clients) client.close();
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}
export type SpaceHost = Awaited<ReturnType<typeof spaceHost>>;

/** The body of a new entry with an id of its own. */
export const entry = (vals: object, kind = "bp", more: object = {}) => ({
	requestId: crypto.randomUUID() as string,
	kind,
	vals,
	...more,
});

/** The body of a press with an id of its own. */
export const pressing = (el: string, more: object = {}) => ({
	requestId: crypto.randomUUID() as string,
	version: 1,
	el,
	...more,
});
