import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { SQL } from "bun";
import {
	type AccessConfig,
	AGENTS,
	type ChannelKey,
	defineRoundtable,
	defineTool,
	type ManagedAdmission,
	type PluginContext,
	Roundtable,
	type RoundtablePlugin,
	type RouteSocket,
	SCHEDULES,
	type ToolTurn,
	type WebSocketRoute,
} from "pi-roundtable";
import { silentLogger, testDatabaseUrl } from "pi-roundtable/testing";
import { Type } from "typebox";
import type { ApprovalServerFrame } from "../api-types.ts";
import { APP_PROTOCOL } from "../app/protocol.ts";
import { cardLogin } from "../app/socket-cards.ts";
import { viewerOfSocket } from "../app/socket-options.ts";
import type { AppSocket } from "../app/sockets.ts";
import { AppSurface } from "../app/surface.ts";
import { WEB_APP } from "../web-app.ts";
import { webConsole } from "../web-plugin.ts";
import { ADA_DISCORD, BOB_DISCORD, ORIGIN, verifier } from "./app-host.ts";
import { withPushFetch } from "./push.ts";

export const single = "app:agent.finch";
export const group = "app:group.wings";
export const toolName = "deliver_letter";
export function need<T>(value: T | null | undefined): T {
	if (value === undefined || value === null)
		throw new Error("missing fixture value");
	return value;
}

export function barrier() {
	const reached = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	return {
		reached: reached.promise,
		release: release.resolve,
		wait: async () => {
			reached.resolve();
			await release.promise;
		},
	};
}

interface Extras {
	pocket?: boolean;
	vault?: { keyFile: string; logger: import("pi-roundtable").Logger };
	push?: typeof fetch;
	plugins?: RoundtablePlugin[];
	discord?: (plugin: RoundtablePlugin) => RoundtablePlugin;
	/** Who the host serves; without it, Ada and Bob as its owners. */
	access?: AccessConfig;
	/** The name of the model's provider. */
	provider?: string;
}
/** A distinct database for each host, including the scheduler and its actual ledger. */
export async function managedWeb(enabled = true, extras: Extras = {}) {
	const admin = new SQL(testDatabaseUrl, { max: 1 });
	const name = `web_managed_${crypto.randomUUID().replaceAll("-", "")}`;
	const url = new URL(testDatabaseUrl);
	url.pathname = `/${name}`;
	const dataDir = mkdtempSync(join(tmpdir(), "mw-"));
	const drop = async () => {
		try {
			await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
		} finally {
			await admin.close();
			rmSync(dataDir, { recursive: true, force: true });
		}
	};
	try {
		await admin.unsafe(`CREATE DATABASE ${name}`);
		let app = await boot(enabled, dataDir, url.href, extras);
		let running = true;
		return {
			...app,
			async restart(fixedEntry?: string) {
				await app.close();
				running = false;
				app = await boot(enabled, dataDir, url.href, extras, fixedEntry);
				running = true;
				return app;
			},
			close: async () => {
				try {
					if (running) await app.close();
				} finally {
					await drop();
				}
			},
		};
	} catch (error) {
		await drop();
		throw error;
	}
}

/** Only the socket transport and the model's answers are synthetic. */
async function boot(
	enabled: boolean,
	dataDir: string,
	url: string,
	extras: Extras,
	fixedEntry?: string,
) {
	writeFileSync(join(dataDir, "index.html"), "<html>app</html>");
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dataDir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	const { provider = "faux" } = extras;
	const core = createFauxCore({ provider, models: [{ id: "faux-1" }] });
	const state = {
		models: 0,
		declines: 0,
		turns: 0,
		gated: "",
		excluded: false,
		audience: async () => {},
		settle: async () => {},
		supersede: new AbortController(),
		speakerOnly: false,
		target: "box:1",
		before: async () => {},
		effect: async (_turn: ToolTurn) => {},
	};
	modelRuntime.registerProvider(provider, {
		api: core.api,
		apiKey: "test",
		baseUrl: "http://faux.invalid",
		streamSimple: (...args) => {
			state.models++;
			return core.streamSimple(...args);
		},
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
	const effects: ToolTurn[] = [];
	const tool = defineTool({
		name: toolName,
		description: "Deliver a letter",
		minTier: "owner",
		parameters: Type.Object({ letter: Type.String() }),
		managed: {
			version: 1,
			bind: () => ({ target: state.target, provider: "letters:1" }),
		},
		hold: ({ letter }) => ({
			text: `Deliver ${letter}`,
			copy: { text: letter },
			supersede: state.supersede.signal,
			...(state.speakerOnly ? { approval: "speaker" as const } : {}),
			onDeclined: () => {
				state.declines++;
			},
		}),
		approvers: async () => {
			await state.audience();
			return [];
		},
		run: async (_, turn) => {
			effects.push(turn);
			await state.effect(turn);
			return "sent";
		},
	});
	const options = {
		origin: ORIGIN,
		exclude: () => state.excluded,
		verifier,
		dataDir,
		assetDir: dataDir,
		panes: ["rooms"] as const,
		...(extras.pocket && {
			appearance: { openCoordinator: true, pocket: true },
		}),
		...(extras.vault && { vault: { keyFile: extras.vault.keyFile } }),
		cardGraceSeconds: 0.02,
		...(enabled ? { managedApprovals: { tools: [toolName] } } : {}),
	};
	const plugin = webConsole(
		extras.push ? withPushFetch(options, extras.push) : options,
	);
	let context!: PluginContext;
	let route!: WebSocketRoute<AppSocket>;
	let gate!: (id: string) => void;
	const defined = await defineRoundtable(
		{
			dataDir,
			database: { url },
			...(extras.discord && {
				discord: { token: "inert" },
			}),
			http: { publicUrl: ORIGIN, socketPath: join(dataDir, "app.sock") },
			model: `${provider}/faux-1`,
			effortPolicy: () => ({ fixed: "off" }),
			agentServer: { tools: "chat-only" },
			skills: false,
			access: extras.access ?? {
				owners: [
					{
						name: "Ada",
						principal: ADA_DISCORD,
						identities: [`discord:${ADA_DISCORD}`],
					},
					{
						name: "Bob",
						principal: BOB_DISCORD,
						identities: [`discord:${BOB_DISCORD}`],
					},
				],
			},
			...(extras.vault && { coordinator: "finch" }),
			agents: ["finch", "robin"].map((name) => ({
				name,
				...(name === fixedEntry && { fixedEntry: true }),
				displayName: name,
				prompt: "You deliver letters.",
			})),
			plugins: [
				...(extras.plugins ?? []),
				{
					name: "letters",
					setup: () => ({
						piPackages: ["pi-self-compact"],
						tools: [tool],
						sessionTools: [
							{
								name: "before-delivery",
								phase: "mcp",
								snapshot: () => ({
									revision: 1,
									factory: () => (pi) => {
										pi.on("tool_call", async () => {
											await state.before();
										});
									},
								}),
							},
						],
					}),
				},
				{
					...plugin,
					async setup(input) {
						context = input;
						const contribution = await plugin.setup(input);
						route = need(
							contribution?.http?.find((r) => r.websocket)?.websocket,
						) as WebSocketRoute<AppSocket>;
						return contribution;
					},
				},
				{
					name: "approval-test-gate",
					requires: [WEB_APP],
					setup({ services }) {
						const app = services.get(WEB_APP);
						app.registerStep({
							id: "ready",
							label: "Ready",
							open: { page: "ready" },
							required: true,
							done: async (viewer) => viewer.principalId !== state.gated,
						});
						gate = (id) => {
							state.gated = id;
							app.onboarding.changed(id);
						};
						return {};
					},
				},
			],
		},
		{
			modelRuntime,
			logger: extras.vault?.logger ?? silentLogger(),
			scheduleApprovals: { firings: true },
		},
	);
	// Defer the real scheduler's first tick until the team and faux provider are ready.
	let start: (() => void | Promise<void>) | undefined;
	const host = new Roundtable(
		defined.options,
		defined.plugins.map((plugin) =>
			plugin.name === "discord" && extras.discord
				? extras.discord(plugin)
				: plugin.name !== "schedules"
					? plugin
					: {
							...plugin,
							async setup(input) {
								const contribution = await plugin.setup(input);
								const services = contribution.services?.map((service) => {
									if (service.name !== "scheduler") return service;
									start = service.start?.bind(service);
									return { ...service, start: undefined };
								});
								return { ...contribution, services };
							},
						},
		),
	);
	const sockets = new Set<RouteSocket<AppSocket>>();
	const close = async () => {
		for (const socket of sockets) socket.close();
		await host.shutdown("test");
	};
	try {
		await host.run();
		const agents = context.services.get(AGENTS);
		const runtime = agents.runtime;
		const run = runtime.runTurn.bind(runtime);
		let started = Promise.withResolvers<void>();
		runtime.runTurn = async (input) => {
			started.resolve();
			state.turns++;
			const result = await run(input);
			await state.settle();
			return result;
		};
		const sql = context.database();
		const surface = need(context.surfaces.of(single));
		if (!(surface instanceof AppSurface))
			throw new Error("missing Web surface");
		const managed = surface.managed;
		const api = need(runtime.managedApprovals);
		const deadline = Date.now() + 5000;
		while (!agents.directory.agent("robin") && Date.now() < deadline)
			await Bun.sleep(10);
		need(agents.directory.agent("robin"));
		async function open(actor = "owner", approvals = false) {
			const accepted = await route.accept(
				new Request(`${ORIGIN}/console/api/socket`, {
					headers: {
						origin: ORIGIN,
						"x-actor": actor,
						"sec-websocket-protocol": approvals
							? `${APP_PROTOCOL}, roundtable.approvals.v1`
							: APP_PROTOCOL,
					},
				}),
			);
			if (accepted instanceof Response) throw new Error("socket refused");
			const frames: ApprovalServerFrame[] = [];
			const ready = Promise.withResolvers<void>();
			const socket: RouteSocket<AppSocket> = {
				data: accepted.data,
				send(message) {
					const frame: ApprovalServerFrame = JSON.parse(String(message));
					frames.push(frame);
					if (frame.type === "ready") ready.resolve();
					return "sent";
				},
				close(code) {
					route.close?.(socket, code ?? 1000, "");
					sockets.delete(socket);
					ready.reject(new Error("socket closed"));
				},
			};
			sockets.add(socket);
			route.open?.(socket);
			await ready.promise;
			const send = async (frame: object) =>
				route.message(socket, JSON.stringify(frame));
			const visit = <T>(use: (proof: ManagedAdmission) => Promise<T>) =>
				need(managed).withAdmission(
					{
						who: { ...viewerOfSocket(socket.data), actor: socket.data.actor },
						...cardLogin(socket.data),
					},
					use,
				);
			return {
				visit,
				list: () => visit((p) => api.list(p)),
				read: (ref: string) => visit((p) => api.read(p, ref)),
				stop: (prompt: string, room: string = single) =>
					send({ type: "approval_stop", prompt, room }),
				socket,
				frames,
				send,
				press: (prompt: string, approved = true) =>
					send({ type: "approval", prompt, approved }),
			};
		}
		const client = await open();
		function script(...answers: string[]) {
			core.setResponses(
				answers.flatMap((answer) => [
					fauxAssistantMessage([fauxToolCall(toolName, { letter: "Sample" })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage(answer),
				]),
			);
		}
		async function issue(room: ChannelKey = single) {
			script(
				...(room === group ? ["@robin over to you", "Waiting."] : ["Waiting."]),
			);
			started = Promise.withResolvers<void>();
			await client.send({
				type: "send",
				room,
				id: crypto.randomUUID(),
				text: room === group ? "@finch please deliver" : "please deliver",
			});
			await started.promise;
			await context.queue.run(room, async () => {});
		}
		async function fire(channel: ChannelKey = single, once = false) {
			const schedules = context.services.get(SCHEDULES);
			const now = new Date();
			const schedule = await schedules.create({
				channel,
				target: "owner",
				title: "Daily",
				prompt: "please deliver",
				createdById: ADA_DISCORD,
				createdByName: "Ada",
				createdTier: "owner",
				nextRun: now,
				recurrence: once
					? {
							kind: "once",
							date: now.toISOString().slice(0, 10),
							time: "00:00",
						}
					: {
							kind: "every",
							startDate: now.toISOString().slice(0, 10),
							time: "00:00",
							everyDays: 1,
						},
			});
			script("Waiting.");
			started = Promise.withResolvers<void>();
			await need(start)();
			await started.promise;
			await context.queue.run(channel, async () => {});
			return { schedule, schedules };
		}
		return {
			core,
			socketPath: join(dataDir, "app.sock"),
			startScheduler: () => need(start)(),
			fire,
			gate,
			sql,
			context,
			agents,
			runtime,
			surface,
			api,
			open,
			client,
			script,
			issue,
			effects,
			state,
			close,
		};
	} catch (error) {
		await close();
		throw error;
	}
}
