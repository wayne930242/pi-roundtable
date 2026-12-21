import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	IDENTITY,
	TASK_LEDGER,
	type TurnRequest,
	type TurnResult,
	taskLedger,
} from "pi-roundtable";
import { testHost } from "pi-roundtable/testing";
import { admitAs, refuse } from "../verifier.ts";
import { type LinkProver, WEB_APP } from "../web-app.ts";
import { webConsole } from "../web-plugin.ts";
import { until } from "./app-fixture.ts";
import { ORIGIN } from "./e-host.ts";

export const principal = (name: string) => `task-runs-${name}`;

export async function boot(
	locale?: string,
	link?: LinkProver,
	isolated?: {
		team: string;
		database: string;
		root: string;
		fixedEntry?: string;
		openCoordinator?: boolean;
	},
) {
	const dataDir = mkdtempSync(join(isolated?.root ?? tmpdir(), "task-runs-"));
	const socket = join(dataDir, "app.sock");
	const assetDir = join(dataDir, "assets");
	mkdirSync(assetDir);
	writeFileSync(join(assetDir, "index.html"), "<html>app</html>");
	const turns: TurnRequest[] = [];
	const stops: string[] = [];
	const holds: string[] = [];
	const holdsAtDispatch: number[] = [];
	const checks = new Map<string, Promise<void>>();
	const expiresAt = new Date(Date.now() + 3_600_000);
	const pending = new Map<string, (value: TurnResult) => void>();
	const actor = { provider: "runs", subject: "owner", name: "owner" };
	const switching = { provider: "runs", subject: "switch", name: "Switch" };
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: isolated?.team ?? crypto.randomUUID() },
			...(isolated && {
				database: { url: isolated.database },
				scratchDir: join(dataDir, "scratch"),
			}),
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: ["owner", "other", "gated", "switch"].map((name) => ({
					name,
					principal: principal(name),
					identities: [`runs:${name}`],
				})),
				admins: { identities: ["runs:admin"] },
				members: { identities: ["runs:member"] },
				provisioning: { app: "admitted" },
			},
			agents: ["guide", "scout"].map((name) => ({
				name,
				...(isolated?.fixedEntry === name && { fixedEntry: true }),
				displayName: name,
				prompt: "private instructions",
			})),
			coordinator: "guide",
		},
		runtime: {
			async runTurn(request) {
				holdsAtDispatch.push(holds.length);
				turns.push(request);
				if (request.text.includes("hold-open"))
					return new Promise<TurnResult>((resolve) =>
						pending.set(request.channel, resolve),
					);
				if (request.text.includes("fail-turn"))
					return {
						ok: false,
						error: new Error("private failure /private/error"),
					};
				return {
					ok: true,
					text: "visible answer",
					thinking: "private reasoning",
				};
			},
			stop(channel) {
				stops.push(channel);
				const finish = pending.get(channel);
				if (!finish) return false;
				pending.delete(channel);
				finish({ ok: false, stopped: true, error: new Error("private stop") });
				return true;
			},
			heldActions: async (channel) => {
				holds.push(channel);
				await checks.get(channel);
				return undefined;
			},
			steer: async () => false,
			startFresh: async () => undefined,
			deleteConversation: async () => undefined,
			pendingConfirmation: () => undefined,
			recentTranscript: async () => [
				{ role: "assistant", text: "private runtime transcript" },
			],
		},
		plugins: [
			taskLedger(),
			webConsole({
				dataDir,
				assetDir,
				origin: ORIGIN,
				admission: "access",
				...(link && { onboarding: { links: { [link.provider]: "required" } } }),
				panes: { owner: ["rooms", "profile"], member: ["profile"] },
				appearance: { openCoordinator: isolated?.openCoordinator ?? true },
				...(locale && { presentation: { locale } }),
				verifier(request) {
					const name = request.headers.get("x-actor");
					if (!name) return refuse("not signed in");
					if (name === "owner") return admitAs(actor, expiresAt);
					if (name === "switch") {
						switching.subject = name;
						return admitAs(switching);
					}
					return admitAs({ provider: "runs", subject: name, name }, expiresAt);
				},
			}),
			{
				name: "task-proof",
				requires: [WEB_APP],
				setup({ services }) {
					if (link) services.get(WEB_APP).registerLinkProver(link);
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async (viewer) => {
							if (viewer.principalId === principal("switch"))
								switching.subject = "other";
							return viewer.principalId !== principal("gated");
						},
					});
					return {};
				},
			},
		],
	});
	const { services, queue } = host.context;
	const { team, directory } = services.get(AGENTS);
	await until(async () => directory.agent("scout"));
	const speaker = await services.get(IDENTITY).speakerFor(principal("owner"));
	const ledger = services.get(TASK_LEDGER);
	return {
		socket,
		turns,
		holds,
		holdsAtDispatch,
		checks,
		actor,
		expiresAt,
		queue,
		stops,
		pending,
		speaker,
		team,
		ledger,
		book: ledger.forOwner(speaker),
		switchBook: ledger.forOwner(
			await services.get(IDENTITY).speakerFor(principal("switch")),
		),
		seedTaskTurn: host.seedTaskTurn,
		onboarding: services.get(WEB_APP).onboarding,
		async stop() {
			for (const finish of pending.values())
				finish({ ok: true, text: "cleanup" });
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}
