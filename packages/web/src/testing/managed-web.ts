import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
	AGENTS,
	type ChannelKey,
	defineRoundtable,
	defineTool,
	type PluginContext,
	Roundtable,
	type RouteSocket,
	type ToolTurn,
	type WebSocketRoute,
} from "pi-roundtable";
import { silentLogger, testDatabaseUrl } from "pi-roundtable/testing";
import { Type } from "typebox";
import type { ServerFrame } from "../api-types.ts";
import { APP_PROTOCOL } from "../app/protocol.ts";
import type { AppSocket } from "../app/sockets.ts";
import { webConsole } from "../web-plugin.ts";
import { ADA_DISCORD, BOB_DISCORD, ORIGIN, verifier } from "./app-host.ts";

export const single = "app:agent.finch";
export const group = "app:group.wings";
export const toolName = "deliver_letter";
export function need<T>(value: T | null | undefined): T {
	if (value === undefined || value === null)
		throw new Error("missing fixture value");
	return value;
}

/** Only the socket transport and the model's answers are synthetic. */
export async function managedWeb(enabled = true) {
	const dataDir = mkdtempSync(join(tmpdir(), "mw-"));
	writeFileSync(join(dataDir, "index.html"), "<html>app</html>");
	const modelRuntime = await ModelRuntime.create({
		authPath: join(dataDir, "auth.json"),
		modelsPath: null,
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	const core = createFauxCore({ provider: "faux", models: [{ id: "faux-1" }] });
	const state = {
		models: 0,
		declines: 0,
		turns: 0,
		speakerOnly: false,
		target: "box:1",
		before: async () => {},
		effect: async (_turn: ToolTurn) => {},
	};
	modelRuntime.registerProvider("faux", {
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
			...(state.speakerOnly ? { approval: "speaker" as const } : {}),
			onDeclined: () => {
				state.declines++;
			},
		}),
		approvers: async () => [],
		run: async (_, turn) => {
			effects.push(turn);
			await state.effect(turn);
			return "sent";
		},
	});
	const options = {
		origin: ORIGIN,
		verifier,
		dataDir,
		assetDir: dataDir,
		panes: ["rooms"] as const,
		cardGraceSeconds: 0.02,
		...(enabled ? { managedApprovals: { tools: [toolName] } } : {}),
	};
	const plugin = webConsole(options);
	let context!: PluginContext;
	let route!: WebSocketRoute<AppSocket>;
	const defined = await defineRoundtable(
		{
			dataDir,
			database: { url: testDatabaseUrl },
			http: { publicUrl: ORIGIN, socketPath: join(dataDir, "app.sock") },
			model: "faux/faux-1",
			effortPolicy: () => ({ fixed: "off" }),
			agentServer: { tools: "chat-only" },
			skills: false,
			access: {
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
			agents: ["finch", "robin"].map((name) => ({
				name,
				displayName: name,
				prompt: "You deliver letters.",
			})),
			plugins: [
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
			],
		},
		{
			modelRuntime,
			logger: silentLogger(),
			scheduleApprovals: { firings: true },
		},
	);
	const host = new Roundtable(defined.options, defined.plugins);
	const sockets = new Set<RouteSocket<AppSocket>>();
	const close = async () => {
		for (const socket of sockets) socket.close();
		await host.shutdown("test");
		rmSync(dataDir, { recursive: true, force: true });
	};
	try {
		await host.run();
		const agents = context.services.get(AGENTS);
		const runtime = agents.runtime;
		const run = runtime.runTurn.bind(runtime);
		runtime.runTurn = (input) => {
			state.turns++;
			return run(input);
		};
		const surface = need(context.surfaces.of(single));
		const api = need(runtime.managedApprovals);
		const deadline = Date.now() + 5000;
		while (!agents.directory.agent("robin") && Date.now() < deadline)
			await Bun.sleep(10);
		need(agents.directory.agent("robin"));
		async function open(actor = "owner") {
			const accepted = await route.accept(
				new Request(`${ORIGIN}/console/api/socket`, {
					headers: {
						origin: ORIGIN,
						"x-actor": actor,
						"sec-websocket-protocol": APP_PROTOCOL,
					},
				}),
			);
			if (accepted instanceof Response) throw new Error("socket refused");
			const frames: ServerFrame[] = [];
			const ready = Promise.withResolvers<void>();
			const socket: RouteSocket<AppSocket> = {
				data: accepted.data,
				send(message) {
					const frame: ServerFrame = JSON.parse(String(message));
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
			return {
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
			await client.send({
				type: "send",
				room,
				id: crypto.randomUUID(),
				text: room === group ? "@finch please deliver" : "please deliver",
			});
			await context.queue.run(room, async () => {});
		}
		return {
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
