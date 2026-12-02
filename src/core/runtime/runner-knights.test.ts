import { afterEach, describe, expect, test } from "bun:test";
import {
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import type { AgentTurnScope } from "../domain/ports.ts";
import type { ChannelKey } from "../domain/sessions.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import {
	disposeRunnerHosts,
	runnerHost,
} from "../testing/fixtures/runner-host.ts";
import { OWNER_SPEAKER } from "../testing/owner.ts";

afterEach(disposeRunnerHosts);

const scope = (name: string): AgentTurnScope => {
	const key = `app:agent.${name}` as ChannelKey;
	return { name, session: key, home: key };
};
const INFRA = scope("infra");
const KNIGHT = scope("infra-1");
const OTHER = scope("other");

/** An agent's turn that calls one tool, then reports what the tool answered as its reply. */
function toolTurn(tool: string, args: Parameters<typeof fauxToolCall>[1]) {
	return [
		fauxAssistantMessage([fauxToolCall(tool, args)], { stopReason: "toolUse" }),
		((context) => {
			const found = context.messages.findLast((m) => m.role === "toolResult");
			const text =
				found?.role === "toolResult"
					? found.content
							.map((part) => ("text" in part ? part.text : ""))
							.join("")
					: "nothing";
			return fauxAssistantMessage([fauxText(text)]);
		}) as FauxResponseStep,
	];
}

const run = (
	runtime: Awaited<ReturnType<typeof runnerHost>>,
	agent: AgentTurnScope,
) =>
	runtime.runTurn({
		channel: agent.session,
		agent,
		text: "go",
		speaker: OWNER_SPEAKER,
		selection: { id: "agent", tools: ["read", "write"], groups: [] },
	});

describe("a temp knight's workspace in the runner", () => {
	test("is its origin's: it reads what the agent that made it wrote, which another agent cannot", async () => {
		const runner = new FakeRunner();
		const runtime = await runnerHost({
			agentTools: "full",
			runner,
			// The agent server says the temp knight works in the home of the turn that made it.
			agents: {
				runnerHome: (turn) =>
					turn.name === KNIGHT.name ? INFRA.home : turn.home,
			},
			steps: [
				...toolTurn("write", { path: "notes.txt", content: "the plan" }),
				...toolTurn("read", { path: "notes.txt" }),
				...toolTurn("read", { path: "notes.txt" }),
			],
		});
		expect(await run(runtime, INFRA)).toMatchObject({ ok: true });
		const knight = await run(runtime, KNIGHT);
		expect(knight).toMatchObject({ ok: true, text: "the plan" });
		const other = await run(runtime, OTHER);
		expect(other.ok && other.text).toContain("ENOENT");
		expect(
			runner.calls.map((call) => `${call.op} ${call.conversation}`),
		).toEqual([
			"mkdir app_agent_infra",
			"write app_agent_infra",
			"access app_agent_infra",
			"detect-image app_agent_infra",
			"read app_agent_infra",
			"access app_agent_other",
		]);
	});

	test("once its origin is gone, its next turn works in its own, though its session was open", async () => {
		const runner = new FakeRunner();
		runner.files.set(
			"/roundtable-runner/ws/app_agent_infra/notes.txt",
			Buffer.from("the plan"),
		);
		let following = true;
		const runtime = await runnerHost({
			agentTools: "full",
			runner,
			agents: {
				runnerHome: (turn) =>
					turn.name === KNIGHT.name && following ? INFRA.home : turn.home,
			},
			steps: [
				...toolTurn("read", { path: "notes.txt" }),
				...toolTurn("read", { path: "notes.txt" }),
			],
		});
		expect(await run(runtime, KNIGHT)).toMatchObject({
			ok: true,
			text: "the plan",
		});
		following = false;
		const after = await run(runtime, KNIGHT);
		expect(after.ok && after.text).toContain("ENOENT");
		expect(runner.calls.at(-1)?.conversation).toBe("app_agent_infra-1");
	});

	test("without an origin to follow, it works in its own and does not see the origin's files", async () => {
		const runner = new FakeRunner();
		runner.files.set(
			"/roundtable-runner/ws/app_agent_infra/notes.txt",
			Buffer.from("the plan"),
		);
		const runtime = await runnerHost({
			agentTools: "full",
			runner,
			agents: { runnerHome: (turn) => turn.home },
			steps: toolTurn("read", { path: "notes.txt" }),
		});
		const knight = await run(runtime, KNIGHT);
		expect(knight.ok && knight.text).toContain("ENOENT");
		expect(runner.calls.map((call) => call.conversation)).toEqual([
			"app_agent_infra-1",
		]);
	});
});

describe("an agent's conversation only the owners reach", () => {
	test("keeps the host's shell and files on a host with a runner, and others' go to the runner", async () => {
		const runner = new FakeRunner();
		const runtime = await runnerHost({
			agentTools: "full",
			runner,
			agents: { ownersOnly: (turn) => turn.session === INFRA.session },
			steps: [
				...toolTurn("write", { path: "notes.txt", content: "on the host" }),
				...toolTurn("write", { path: "notes.txt", content: "in the runner" }),
			],
		});
		const own = await run(runtime, INFRA);
		expect(own).toMatchObject({ ok: true });
		expect(own.ok && own.text).toContain("notes.txt");
		expect(runner.calls).toEqual([]);
		expect(await run(runtime, OTHER)).toMatchObject({ ok: true });
		expect(runner.calls.map((call) => call.conversation)).toContain(
			"app_agent_other",
		);
	});
});
