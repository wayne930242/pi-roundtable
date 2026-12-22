import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { PgAgentStore } from "../agents/agent-store.ts";
import { AgentServerTeam } from "../agents/agent-team.ts";
import { agentRoomKey, groupRoomKey } from "../agents/team-keys.ts";
import { TASK_LEDGER, taskLedger } from "../builtin/task-ledger.ts";
import { NO_ATTACHMENTS } from "../domain/attachment.ts";
import type { AgentTurnScope, ToolSelection } from "../domain/sessions.ts";
import { taskHelperChannel } from "../domain/task-channel.ts";
import { silentLogger } from "../kernel/log.ts";
import { AGENT_TEAM_SERVICE } from "../plugin-api/agent-server-ids.ts";
import { defineTool } from "../plugin-api/define.ts";
import type { PluginContext, RoundtablePlugin } from "../plugin-api/plugin.ts";
import { AGENTS, IDENTITY } from "../plugin-api/services.ts";
import { describeDb, testDatabaseUrl } from "../testing/database.ts";
import { fauxModel } from "../testing/prompt-capture-model.ts";
import { appRooms } from "../testing/prompt-capture-rooms.ts";
import { defineRoundtable } from "./define-roundtable.ts";
import { Roundtable } from "./host.ts";

const room = (name: string) => agentRoomKey("app", name);
const own = (name: string) => ({ name, session: room(name), home: room(name) });
const presetTools = (tools: readonly string[]) =>
	tools.filter((tool) => tool.startsWith("preset_")).sort();
const defaults = ["preset_default", "preset_legacy"];

function probe(mixed: boolean) {
	const ready = Promise.withResolvers<PluginContext>();
	const both = Promise.withResolvers<void>();
	const observed: { scope: AgentTurnScope; tools: string[] }[] = [];
	const builds: string[] = [];
	const legacyCalls: unknown[][] = [];
	const scopedCalls: unknown[][] = [];
	let revised = false;
	// Hold the first turn until the other session has activated its own tools.
	const observe = (scope: AgentTurnScope, tools: string[]) => {
		observed.push({ scope, tools });
		if (observed.length === 2) both.resolve();
		if (mixed) return both.promise;
	};
	const selectors: RoundtablePlugin = {
		name: "selectors",
		setup: (context) => ({
			events: {
				serviceStarted(event) {
					if (event.service === AGENT_TEAM_SERVICE) ready.resolve(context);
				},
			},
			agentSelection: () => ({ tools: ["preset_default"], groups: [] }),
			piPackages: ["pi-self-compact"],
			fixedEntrySelection(...args: [string]): ToolSelection {
				scopedCalls.push(args);
				const [name] = args;
				return {
					tools: [`preset_${name}${revised && name === "guide" ? "_new" : ""}`],
					groups: [`group-${name}`],
				};
			},
			tools: [
				"default",
				"guide",
				"scribe",
				"guide_new",
				"a",
				"b",
				"c",
				"legacy",
			].map((key) =>
				defineTool({
					name: `preset_${key}`,
					description: `Preset tool ${key}`,
					parameters: Type.Object({}),
					minTier: "owner",
					agent: false,
					run: async () => key,
				}),
			),
			sessionTools: [
				{
					name: "preset-groups",
					phase: "tools",
					snapshot: () => ({
						revision: 0,
						groups: [
							{
								name: "group-guide",
								tools: [revised ? "preset_c" : "preset_a"],
							},
							{ name: "group-scribe", tools: ["preset_b"] },
						],
						factory: ({ agent: scope }) => {
							if (!scope) return null;
							return (pi) => {
								builds.push(scope.session);
								pi.on("agent_start", () => observe(scope, pi.getActiveTools()));
							};
						},
					}),
				},
			],
		}),
	};
	const legacy: RoundtablePlugin = {
		name: "legacy",
		setup: () => ({
			agentSelection(...args: unknown[]) {
				legacyCalls.push(args);
				return { tools: ["preset_legacy"], groups: [] };
			},
		}),
	};
	return {
		ready,
		observed,
		builds,
		legacyCalls,
		scopedCalls,
		plugins: [legacy, selectors],
		revise: () => {
			revised = true;
		},
	};
}

async function exercise(mixed: boolean) {
	const dir = mkdtempSync(join(tmpdir(), "fixed-entry-"));
	let host: Roundtable | undefined;
	try {
		const { modelRuntime, capture } = await fauxModel(dir);
		const {
			ready,
			observed,
			builds,
			legacyCalls,
			scopedCalls,
			plugins,
			revise,
		} = probe(mixed);
		const defined = await defineRoundtable(
			{
				database: { url: testDatabaseUrl },
				dataDir: dir,
				workDir: dir,
				model: "faux/faux-1",
				thinking: "off",
				team: { id: crypto.randomUUID() },
				access: { owners: [{ name: "Ada", principal: "ada" }] },
				coordinator: "guide",
				agents: ["guide", "scribe", "other"].map((name) => ({
					name,
					displayName: name,
					prompt: "Answer as guide.",
					fixedEntry: mixed && name === "scribe",
				})),
				plugins: [appRooms, taskLedger(), ...plugins],
			},
			{ logger: silentLogger(), modelRuntime },
		);
		host = new Roundtable(defined.options, defined.plugins);
		await host.run();
		const { services, sessions, queue } = await ready.promise;
		const { team, directory } = services.get(AGENTS);
		if (
			!(team instanceof AgentServerTeam) ||
			!(directory instanceof PgAgentStore)
		)
			throw new Error("expected the built-in team");
		const ada = await services.get(IDENTITY).speakerFor("ada");
		const direct = (name: string, speaker = ada) =>
			queue.run(room(name), async () => {
				const result = await team.answerOwner(
					room(name),
					speaker,
					"preset_guide",
					"preset_guide",
					NO_ATTACHMENTS,
				);
				expect(result).toMatchObject({ ok: true });
			});
		const active = (name: string) =>
			observed.findLast(({ scope }) => scope.name === name)?.tools ?? [];
		expect(presetTools(sessions().agentSelection().tools)).toEqual(defaults);
		expect(presetTools(team.selection().tools)).toEqual(defaults);
		if (!mixed) {
			await capture(() => direct("guide"));
			expect(presetTools(active("guide"))).toEqual(defaults);
			expect(active("guide")).toContain("task_assign");
			expect(scopedCalls).toEqual([]);
		} else {
			await capture(() => Promise.all([direct("guide"), direct("scribe")]));
			expect(presetTools(active("guide"))).toEqual([
				"preset_a",
				"preset_guide",
				"preset_legacy",
			]);
			expect(presetTools(active("scribe"))).toEqual([
				"preset_b",
				"preset_legacy",
				"preset_scribe",
			]);
			expect(active("guide")).toContain("task_assign");
			expect(active("scribe")).toContain("task_create");
			expect(active("scribe")).not.toContain("task_assign");
			revise();
			await capture(() => direct("guide"));
			expect(builds.filter((key) => key === room("guide"))).toHaveLength(1);
			expect(presetTools(active("guide"))).toEqual([
				"preset_c",
				"preset_guide_new",
				"preset_legacy",
			]);
			await capture(() => direct("scribe", { ...ada, tier: "member" }));
			expect(presetTools(active("scribe"))).toEqual([]);
			expect(active("scribe")).not.toContain("task_create");
			expect(scopedCalls.slice(0, 2).sort()).toEqual([["guide"], ["scribe"]]);
			expect(scopedCalls.slice(2)).toEqual([["guide"], ["scribe"]]);
			scopedCalls.length = 0;
			await capture(() => direct("other"));
			expect(presetTools(active("other"))).toEqual(defaults);
			await directory.createAgent({
				name: "temp",
				displayName: "Temp",
				prompt: "Guide",
				parent: "guide",
				origin: room("guide"),
			});
			await capture(() => direct("temp"));
			expect(presetTools(active("temp"))).toEqual(defaults);
			expect(active("temp")).not.toContain("helper_create");
			await team.createGroup({
				name: "crew",
				displayName: "Crew",
				members: ["guide", "scribe"],
				host: "guide",
			});
			const group = groupRoomKey("app", "crew");
			await capture(() =>
				queue.run(group, () =>
					team.answerGroup(
						group,
						ada,
						"@guide hello",
						"@guide hello",
						NO_ATTACHMENTS,
						undefined,
					),
				),
			);
			const seats = observed.filter(({ scope }) => scope.group === "crew");
			expect(seats.length).toBeGreaterThan(0);
			for (const seat of seats)
				expect(presetTools(seat.tools)).toEqual(defaults);
			const book = services.get(TASK_LEDGER).forOwner(ada);
			const task = await book.change(await book.create({ assignee: "other" }), {
				kind: "newSession",
			});
			const link = task.sessions[0];
			if (!link) throw new Error("missing task session");
			const handle = await team.taskConversation(
				ada,
				book,
				link.conversationId,
			);
			await capture(() => handle.handoff("guide"));
			expect(active("other")).toContain("task_current");
			expect(presetTools(active("other"))).toEqual(defaults);
			for (const scope of [
				{ ...own("scribe"), name: "guide" },
				{ ...own("guide"), session: room("scribe") },
				{ ...own("guide"), group: "crew" },
				{
					...own("guide"),
					task: { taskId: task.id, conversationId: link.conversationId },
				},
			])
				expect(presetTools(team.selection(scope).tools)).toEqual(defaults);
			const child = taskHelperChannel();
			expect(
				presetTools(
					team.selection({ name: "guide", home: child, session: child }).tools,
				),
			).toEqual([]);
			await directory.archiveAgent("scribe");
			expect(presetTools(team.selection(own("scribe")).tools)).toEqual(
				defaults,
			);
			expect(scopedCalls).toEqual([]);
		}
		expect(legacyCalls.length).toBeGreaterThan(0);
		for (const args of legacyCalls) expect(args).toEqual([]);
	} finally {
		await host?.shutdown("test");
		rmSync(dir, { recursive: true, force: true });
	}
}

describeDb("fixed entry tool selection", () => {
	test(
		"concurrent rooms select different tools on live and cached sessions, never on seats, helpers or tasks",
		() => exercise(true),
		30000,
	);
	test(
		"without fixed entries even the coordinator keeps the unscoped tools",
		() => exercise(false),
		30000,
	);
});
