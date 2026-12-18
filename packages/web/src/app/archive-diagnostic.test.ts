import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS } from "pi-roundtable";
import { describeDb, recordingLogger, testHost } from "pi-roundtable/testing";
import { admitAs, webConsole } from "../index.ts";
import { ADA, ADA_DISCORD, ORIGIN, rest } from "../testing/e-host.ts";

async function boot(mode: "missing" | "disabled" | "ready-at-start") {
	const dataDir = mkdtempSync(join(tmpdir(), "archive-check-"));
	const socket = join(dataDir, "web.sock");
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	const { logger, lines } = recordingLogger();
	const web = webConsole({
		dataDir,
		assetDir: dataDir,
		origin: ORIGIN,
		panes: ["rooms"],
		verifier: () => admitAs(ADA),
		...(mode !== "disabled" && { archivedHistoryOwnerId: ADA_DISCORD }),
	});
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: crypto.randomUUID() },
			http: { publicUrl: ORIGIN, socketPath: socket },
			agents: [{ name: "guide", displayName: "Guide", prompt: "Guide" }],
			coordinator: "guide",
		},
		plugins: [
			{
				name: "archive-provider",
				requires: [AGENTS],
				setup({ services }) {
					const agents = services.get(AGENTS);
					const { archiveSources } = agents;
					if (!archiveSources)
						throw new Error("missing built-in archive reader");
					delete agents.archiveSources;
					const start = () => {
						if (mode === "ready-at-start")
							agents.archiveSources = archiveSources;
					};
					return { services: [{ name: "archive-provider", start }] };
				},
			},
			{ ...web, setup: (context) => web.setup({ ...context, logger }) },
		],
	});
	return {
		socket,
		diagnostics: () =>
			lines.filter(({ message }) => message.includes("archiveSources")),
		async stop() {
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}

const path = "archive/history?query=private-search";
const headers = { "x-task-principal": ADA_DISCORD };

describeDb("archive capability at web console startup", () => {
	test("warns the operator once before requests, without changing the public 404", async () => {
		const app = await boot("missing");
		try {
			const startup = app.diagnostics();
			expect((await rest(app, "archive")).status).toBe(200);
			for (const route of [
				path,
				`archive/history/app:agent.guide?generation=${"a".repeat(64)}&segment=1`,
			]) {
				const response = await rest(app, route, { headers });
				expect(response.status).toBe(404);
				expect(await response.json()).toEqual({
					error: "There is no such room, knight or file.",
				});
			}
			expect(startup).toEqual([
				{
					level: "warn",
					fields: {},
					message:
						"web-console: archivedHistoryOwnerId is set but archived history is unavailable. Upgrade the host or use an agent server that provides AGENTS.archiveSources.",
				},
			]);
			expect(app.diagnostics()).toEqual(startup);
		} finally {
			await app.stop();
		}
	});

	for (const mode of ["disabled", "ready-at-start"] as const) {
		test(`no warning when ${mode}`, async () => {
			const app = await boot(mode);
			try {
				const response = await rest(app, path, { headers });
				expect(response.status).toBe(mode === "disabled" ? 404 : 200);
				expect(app.diagnostics()).toEqual([]);
			} finally {
				await app.stop();
			}
		});
	}
});
