import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
	fx,
	settle,
	useTeamFixture,
} from "./core/agents/agent-team-fixture.ts";
import { agentRoomKey } from "./core/agents/team-keys.ts";
import { NO_ATTACHMENTS } from "./core/domain/attachment.ts";
import type { TurnRequest } from "./core/domain/ports.ts";
import type { TurnCause } from "./core/domain/turn.ts";
import { SYSTEM_PRINCIPAL } from "./core/identity/principal-store.ts";
import { silentLogger } from "./core/kernel/log.ts";
import { holdChain } from "./core/plugin-api/holds.ts";
import { toolTurn } from "./core/plugin-api/tool-turn.ts";
import { ConfirmationGate } from "./core/runtime/extensions/confirmation-gate.ts";
import { PromptSlot } from "./core/runtime/prompt-slot.ts";
import {
	type RunningTurn,
	runningTurn,
	turnInput,
} from "./core/runtime/running-turn.ts";
import type {
	ChannelSession,
	PiAgentRuntimeOptions,
	WorkerScope,
} from "./core/runtime/runtime-types.ts";
import { SessionFactory } from "./core/runtime/session-factory.ts";
import { sessionDeps } from "./core/runtime/session-factory-deps.ts";
import { turnBudget } from "./core/runtime/turn-budget.ts";
import { describeDb } from "./core/testing/database.ts";
import { context } from "./core/testing/module-sessions.ts";
import { OWNER_SPEAKER, TEST_OWNER } from "./core/testing/owner.ts";
import { memoryHeldActions } from "./core/testing/plugin-stand-ins.ts";
import { fauxModel } from "./core/testing/prompt-capture-model.ts";
import { must } from "./core/testing/task-background-fixture.ts";

const channel = "desk:room";
const turns = new Map<typeof channel, RunningTurn>();
const slot = new PromptSlot();
const dir = mkdtempSync(join(tmpdir(), "owner-turn-"));
let room: ChannelSession;
let worker: ChannelSession;

beforeAll(async () => {
	const { modelRuntime } = await fauxModel(dir);
	const holds = holdChain([]);
	const options: PiAgentRuntimeOptions = {
		owner: { ...TEST_OWNER, id: OWNER_SPEAKER.principalId },
		agentDir: dir,
		dataDir: dir,
		modelRuntime,
		model: { provider: "faux", id: "faux-1" },
		thinking: "off",
		effort: { judge: async () => "off" },
		confirmations: memoryHeldActions(),
		logger: silentLogger(),
		sessions: () => ({
			holds,
			piPackages: [],
			plan: { tools: [], mcp: [] },
			seeds: [],
			prompt: [],
			persona: () => undefined,
			requiredTools: [],
			agentTools: [],
			agentSelection: () => ({ tools: [], groups: [] }),
		}),
	};
	const sessions = new SessionFactory(
		options,
		sessionDeps(options, turns, async () => ""),
	);
	const create = (scope?: WorkerScope) =>
		sessions.create(
			channel,
			SessionManager.inMemory(dir),
			new ConfirmationGate(holds, TEST_OWNER),
			scope ? new PromptSlot() : slot,
			dir,
			undefined,
			"owner",
			{ visibility: "shared" },
			scope,
		);
	room = await create();
	worker = await create({
		turn: channel,
		memory: room.memory,
		draws: room.draws,
	});
}, 15000);

afterAll(async () => {
	await worker?.dispose();
	await room?.dispose();
	rmSync(dir, { recursive: true, force: true });
});

function call(fields: Partial<TurnRequest>, session = room) {
	const request = turnInput({
		channel,
		selection: { id: "test", tools: [], groups: [] },
		speaker: OWNER_SPEAKER,
		text: "Read it.",
		...fields,
	});
	turns.set(channel, runningTurn(request, request.speaker.tier, false));
	return toolTurn(must(session.managed).context, undefined);
}

describeDb("a message between agents", () => {
	useTeamFixture({ local: true });
	test("neither the request nor its report inherits the owner's words", async () => {
		const home = agentRoomKey("app", "coordinator");
		fx.runtime.during = (request) => {
			fx.runtime.during = undefined;
			fx.team.message(must(request.agent), "infra", "Check the disk");
		};
		await fx.team.answerOwner(home, OWNER_SPEAKER, "go", "go", NO_ATTACHMENTS);
		await settle();
		expect(
			fx.runtime.turns.map((request) => [
				request.agent?.name,
				call(request).byMessage,
			]),
		).toEqual([
			["coordinator", true],
			["infra", false],
			["coordinator", false],
		]);
	});
});

const message = { byMessage: true };
test("only an owner's own words count, even when the session is reused", () => {
	expect(call(message).byMessage).toBe(true);
	expect(call({ messageSource: { label: "Direct" } }).byMessage).toBe(true);
	expect(
		call({ ...message, speaker: { ...OWNER_SPEAKER, tier: "member" } })
			.byMessage,
	).toBe(false);
	expect(
		call({
			...message,
			speaker: { ...OWNER_SPEAKER, principalId: SYSTEM_PRINCIPAL },
		}).byMessage,
	).toBe(false);
	expect(call({ ...message, provenance: "handoff" }).byMessage).toBe(false);
	expect(call({ ...message, messageSource: false }).byMessage).toBe(false);
	expect(call({ unattended: true }).byMessage).toBe(false);
	expect(call({ interactive: true }).byMessage).toBe(false);
	expect(call(message, worker).byMessage).toBe(false);
	expect(call(message).byMessage).toBe(true);
	turns.clear();
	expect(toolTurn(must(room.managed).context, undefined).byMessage).toBe(false);
});

for (const kind of ["schedule", "hook", "report"] satisfies TurnCause["kind"][])
	test(`a ${kind} is not a message, even with a direct source label`, () => {
		const handle = { cause: { kind, name: "Weather" }, onEnd() {} };
		expect(call({ handle, ...message }).byMessage).toBe(false);
	});

test("a button or a late answer can spend a late approval without being the owner's own words", () => {
	const handle = { generated: true as const, onEnd() {} };
	expect(call({ handle, ...message }).byMessage).toBe(false);
	expect(must(room.managed).context.byMessage?.()).toBe(true);
});

test("five minutes waiting for the owner do not exhaust a one-minute turn; then its clock runs again", async () => {
	const before = Date.now();
	setSystemTime(new Date(before));
	slot.bind(undefined, "Guide");
	const budget = turnBudget(60_000, 60_000, slot, () => {});
	try {
		const wait = must(call(message).waitForOwner);
		const answer = await wait(async () => {
			setSystemTime(new Date(before + 300_000));
			expect(budget.capped()).toBe(false);
			return "allow";
		});
		expect(answer).toBe("allow");
		expect(budget.workedMs()).toBe(0);
		setSystemTime(new Date(before + 360_000));
		expect(budget.capped()).toBe(true);
	} finally {
		budget.cancel();
		slot.unbind();
		setSystemTime();
	}
});

test("a session without a slot still asks once and passes through failures", async () => {
	const turn = toolTurn(context(), undefined);
	expect(turn.byMessage).toBe(false);
	const wait = must(turn.waitForOwner);
	let calls = 0;
	expect(await wait(async () => ++calls)).toBe(1);
	await expect(
		wait(async () => {
			throw new Error("stopped");
		}),
	).rejects.toThrow("stopped");
	expect(calls).toBe(1);
});
