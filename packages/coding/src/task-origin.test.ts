import { afterEach, expect, test } from "bun:test";
import type {
	ExtensionAPI,
	ExtensionToolContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { type HeldCall, THE_SPEAKER } from "pi-roundtable";
import { OWNER_SPEAKER, testPlugin } from "pi-roundtable/testing";
import type { CodingResult } from "./coding-desk.ts";
import { coding } from "./coding-plugin.ts";
import { gate, surface } from "./testing/coding-fixture.ts";
import { fixture, removeTemp } from "./testing/repo-fixture.ts";

afterEach(removeTemp);

const channel = "test:room";
const input = { repo: "sample/project", task: "Check the project" };
const calls: HeldCall[] = [
	{ tool: "bash", input: "{}", action: "query", holdClasses: ["shell.query"] },
	{ tool: "write", input: "{}", action: "write", holdClasses: ["shell.write"] },
	{
		tool: "bash",
		input: "{}",
		action: "privileged",
		holdClasses: ["shell.privilege"],
	},
	{
		tool: "write",
		input: "{}",
		action: "named",
		holdClasses: ["shell.write"],
		approverIds: ["reviewer"],
	},
];

// runTool supplies a speaker but no agent. Register the tool in the agent's actual session scope.
async function start(
	harness: Awaited<ReturnType<typeof testPlugin>>,
	task: boolean,
	handoff: boolean,
) {
	const tool = harness.contribution.tools?.find(
		(item) => item.name === "repo_task",
	);
	if (!tool?.agent) throw new Error("missing agent repo_task");
	const factory = tool.session.snapshot().factory({
		kind: "agent",
		homeChannel: channel,
		turnChannel: channel,
		agent: {
			name: "knight",
			home: channel,
			session: channel,
			...(task
				? { task: { taskId: "task", conversationId: "conversation" } }
				: {}),
		},
		compaction: { wrap: (item) => item },
		conversation: { visibility: "shared" },
		addressee: THE_SPEAKER,
		memory: "speaker",
		speaker: () => OWNER_SPEAKER,
		provenance: () => (handoff ? "handoff" : undefined),
		runTask: async () => "",
	});
	let registered: Pick<ToolDefinition, "execute"> | undefined;
	await factory?.({
		registerTool: (definition) => {
			registered = definition;
		},
	} as ExtensionAPI);
	if (!registered) throw new Error("repo_task was not registered");
	const answer = await registered.execute(
		"call",
		input,
		undefined,
		undefined,
		{} as ExtensionToolContext,
	);
	return answer.content;
}

for (const kind of [
	"direct",
	"task",
	"queued task",
	"task handoff",
	"no modes",
]) {
	test(`repo_task follows the starting turn's yolo eligibility: ${kind}`, async () => {
		const { shelf } = await fixture();
		await shelf.add(input.repo);
		const queued = kind === "queued task";
		const task = kind !== "direct" && kind !== "no modes";
		const handoff = kind === "task handoff";
		const release = gate<string>();
		const delivered = gate<CodingResult>();
		const logged: string[] = [];
		let enabled = !queued;
		let cards = 0;
		const chat = surface({
			confirm: async () => {
				cards++;
				return "declined";
			},
			ask: async () => undefined,
		});
		const harness = await testPlugin(
			coding({
				shelfDir: shelf.dir,
				model: "faux/worker",
				maxWorkers: 1,
				maxQueued: 1,
				modes:
					kind === "no modes"
						? undefined
						: {
								peek: (key) => ({
									yolo: enabled && key === channel,
									longRunning: true,
								}),
								autoApproved: (entry) => logged.push(...entry.classes),
							},
				autonomy: { yolo: { allow: ["shell.query"] } },
				resolveRun: async (turn) => {
					if (turn.agent) expect(Boolean(turn.agent.task)).toBe(task);
					return {
						channel: "test:report",
						model: "faux/worker",
						thinking: "off",
					};
				},
				worker: {
					run: async (job, _signal, review) => {
						if (!job.agent) return release.promise;
						const answers = [];
						for (const call of calls) answers.push(await review(call));
						return answers.join(",");
					},
				},
				onResult: async (result) => {
					if (result.job.agent) delivered.resolve(result);
				},
			}),
			{ surfaces: [chat] },
		);
		try {
			if (queued)
				expect(await harness.runTool("repo_task", input)).toContain(
					"Started coding task",
				);
			const content = await start(harness, task, handoff);
			expect(content).toMatchObject([
				{
					text: expect.stringContaining(
						queued ? "Queued coding task" : "Started coding task",
					),
				},
			]);
			enabled = true;
			release.resolve("done");
			const result = await delivered.promise;
			expect(result.job.channel).toBe("test:report");
			expect(result.job.starter?.channel).toBe(channel);
			expect(result.job.starter?.provenance).toBe(
				handoff ? "handoff" : undefined,
			);
			const auto = kind === "direct";
			expect(result.outcome).toEqual({
				ok: true,
				report: auto
					? "approved,approved,declined,declined"
					: "declined,declined,declined,declined",
			});
			expect(result.job.starter?.taskScoped).toBe(task ? true : undefined);
			expect(cards).toBe(auto ? 2 : 4);
			expect(logged).toEqual(auto ? ["shell.query", "shell.write"] : []);
			expect(result.autoApproved ?? []).toHaveLength(auto ? 2 : 0);
		} finally {
			release.resolve("done");
			await harness.stop();
		}
	});
}
