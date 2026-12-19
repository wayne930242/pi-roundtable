import { afterEach, expect, test } from "bun:test";
import {
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import type { HeldActionStore } from "../contract/runtime.ts";
import { NO_ATTACHMENTS } from "../domain/attachment.ts";
import type {
	ChannelKey,
	PendingConfirmation,
} from "../domain/conversation.ts";
import type { Speaker } from "../identity/speakers.ts";
import type { Approval, PromptWait } from "../interactions/prompts.ts";
import { silentLogger } from "../kernel/log.ts";
import { ChannelQueue } from "../routing/channel-queue.ts";
import { PendingConfirmationStore } from "../runtime/pending-confirmation-store.ts";
import { describeDb, openTestStore } from "../testing/database.ts";
import { FakeRunner } from "../testing/fake-runner.ts";
import {
	disposeRunnerHosts,
	MEMBER,
	runnerHost,
} from "../testing/fixtures/runner-host.ts";
import { OWNER_SPEAKER as owner, TEST_OWNER } from "../testing/owner.ts";
import { memoryHeldActions } from "../testing/plugin-stand-ins.ts";
import { legacyRows, testPlaces } from "../testing/team-places.ts";
import { AgentConversations } from "./agent-conversations.ts";
import type { Agent, PgAgentStore } from "./agent-store.ts";
import { TeamTurns } from "./team-turns.ts";

const peer = { ...MEMBER, id: "peer", principalId: "p_peer" };
const linked = { ...MEMBER, id: "other:7" };
const original = "echo original > /outside.txt";
const other = "echo distinct > /other.txt";
const agents: Agent[] = ["coordinator", "infra"].map((name, i) => ({
	name,
	displayName: name,
	channelId: String(1000 + i),
	prompt: "",
	avatarPrompt: "",
	status: "active",
}));

afterEach(disposeRunnerHosts);

/** Exercise the real judge boundary and the real Pi tool hooks; only the model and effects are inert. */
async function fixture(
	commands: (string | null)[],
	yolo: boolean,
	confirmations: HeldActionStore = memoryHeldActions(),
	answer: Approval = "unavailable",
) {
	const runner = new FakeRunner();
	const cards: boolean[] = [];
	const waits: PromptWait[] = [];
	const automatic: string[] = [];
	const judged: PendingConfirmation[] = [];
	const prompts: string[] = [];
	const steps: FauxResponseStep[] = commands.flatMap(
		(command): FauxResponseStep[] => [
			(context) => {
				prompts.push(
					JSON.stringify(
						context.messages.findLast((m) => m.role === "user")?.content,
					) ?? "",
				);
				return command
					? fauxAssistantMessage([fauxToolCall("bash", { command })], {
							stopReason: "toolUse",
						})
					: fauxAssistantMessage("response");
			},
			...(command ? [fauxAssistantMessage("response")] : []),
		],
	);
	const runtime = await runnerHost({
		agentTools: "full",
		runner,
		confirmations,
		steps,
		modes: {
			peek: () => ({ yolo, longRunning: false }),
			autoApproved: (event) => {
				automatic.push(event.principalId);
			},
		},
		prompts: {
			confirm: async (_t, _m, _s, _tier, wait, _details, options) => {
				cards.push(!!options?.speakerOnly);
				if (wait) waits.push(wait);
				return answer;
			},
			ask: async () => undefined,
		},
	});
	const store = {
		agent: (name: string) => agents.find((a) => a.name === name),
		agentByChannel: (id: string) => agents.find((a) => a.channelId === id),
		conversations: AgentConversations.memory(),
	} as unknown as PgAgentStore;
	const places = testPlaces({
		store,
		rows: () => legacyRows(agents),
		channels: { post: async () => undefined },
	});
	const channel = places.keysOf("coordinator")[0];
	const separate = places.keysOf("infra")[0];
	if (!channel || !separate) throw new Error("missing agent channels");
	let approve = false;
	const team = new TeamTurns({
		owner: TEST_OWNER,
		store,
		places,
		entryChannel: channel,
		runnerMinTier: "member",
		studio: { url: () => "https://example.invalid/avatar.png" },
		runtime: () => runtime,
		selection: () => ({ id: "agent", tools: ["bash"], groups: [] }),
		confirmations: {
			approves: async (pending) => {
				judged.push(structuredClone(pending));
				return approve;
			},
		},
		scorer: { score: async () => undefined },
		queue: new ChannelQueue(),
		startTyping: () => () => undefined,
		showStop: () => () => undefined,
		logger: silentLogger(),
		changed: () => undefined,
	});
	return {
		cards,
		waits,
		automatic,
		judged,
		prompts,
		channel,
		separate,
		runtime,
		held: () => runtime.heldActions(channel),
		exec: () =>
			runner.calls.flatMap((c) => (c.op === "exec" ? [c.command] : [])),
		async send(
			actor: Speaker,
			confirm = false,
			key: ChannelKey = channel,
			text = "OK",
		) {
			approve = confirm;
			const result = await team.answerOwner(
				key,
				actor,
				text,
				text,
				NO_ATTACHMENTS,
			);
			if (!result.ok) throw result.error;
		},
	};
}

for (const yolo of [true, false]) {
	for (const who of [owner, peer]) {
		test(`another ${who.tier} cannot reissue a personal call, yolo=${yolo}`, async () => {
			const f = await fixture([original, original, original], yolo);
			await f.send(MEMBER);
			const before = structuredClone(await f.held());
			if (!before) throw new Error("missing initial hold");
			expect(before.calls[0]?.speakerOnly).toBe(true);
			await f.send(
				who,
				true,
				f.channel,
				"Write a fresh note in the same location.",
			);
			expect(f.judged).toEqual([]);
			expect(f.automatic).toEqual([]);
			expect(f.cards).toEqual([true]);
			expect(f.exec()).toEqual([]);
			expect(await f.held()).toEqual(before);
			await f.send(linked, true);
			expect(f.judged).toEqual([before]);
			expect(f.exec()).toEqual([original]);
			expect(await f.held()).toBeUndefined();
		});
	}
}

test("a plain reply, an unrelated message from the requester, another channel and a distinct auto-approved operation leave the request intact", async () => {
	const f = await fixture(
		[original, null, null, original, other, original, original],
		true,
	);
	await f.send(MEMBER);
	const before = structuredClone(await f.held());
	await f.send(owner);
	expect(await f.held()).toEqual(before);
	await f.send(linked, false);
	expect(await f.held()).toEqual(before);
	await f.send(owner, false, f.separate);
	await f.send(owner);
	expect(f.exec()).toEqual([original, other]);
	expect(f.automatic).toEqual([owner.principalId, owner.principalId]);
	expect(await f.held()).toEqual(before);
	await f.send(linked, true);
	await f.send(owner);
	expect(f.exec()).toEqual([original, other, original, original]);
	expect(f.automatic).toHaveLength(3);
});

for (const second of [owner, peer]) {
	test(`${second.tier}: a distinct pending action has its own judge and replay`, async () => {
		const f = await fixture([original, other, original, other], false);
		await f.send(MEMBER);
		await f.send(second);
		expect(f.cards).toEqual([true, second.tier !== "owner"]);
		expect((await f.held())?.calls).toHaveLength(2);
		await f.send(linked, true);
		expect(f.judged).toHaveLength(1);
		expect(f.judged[0]?.principalId).toBe(MEMBER.principalId);
		expect(JSON.stringify(f.judged[0])).not.toContain("distinct");
		expect(f.prompts[2]).toContain("Make each call now");
		expect(f.prompts[2]).not.toContain("distinct");
		expect(f.exec()).toEqual([original]);
		expect((await f.held())?.calls).toHaveLength(1);
		await f.send(second, true);
		expect(JSON.stringify(f.judged[1])).not.toContain("outside.txt");
		expect(f.prompts[3]).toContain("distinct");
		expect(f.prompts[3]).not.toContain("outside.txt");
		expect(f.exec()).toEqual([original, other]);
		expect(await f.held()).toBeUndefined();
	});
}

test("an unanswered personal card and its unspent late approval cannot become someone else's fresh work", async () => {
	const f = await fixture(
		[original, original, original, original],
		true,
		undefined,
		"pending",
	);
	await f.send(MEMBER);
	await f.send(owner, true);
	expect(f.automatic).toEqual([]);
	const press = () =>
		f.waits[0]?.late({
			kind: "approval",
			by: linked.name,
			approved: true,
			approvedBy: {
				principalId: linked.principalId,
				speakerId: linked.id,
				name: linked.name,
			},
			prompt: "real-press",
		});
	expect(press()).toContain("Make this call");
	expect(press()).toBeUndefined();
	await f.send(owner, true);
	expect(f.exec()).toEqual([]);
	await f.send(linked);
	expect(f.judged).toEqual([]);
	expect(f.cards).toEqual([true]);
	expect(f.exec()).toEqual([original]);
	expect(await f.held()).toBeUndefined();
});

test("a withdrawal while the next turn saves cannot be undone by that older save", async () => {
	const writing = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const done = Promise.withResolvers<void>();
	let stored: PendingConfirmation | undefined;
	let saves = 0;
	const f = await fixture(
		[original, other],
		true,
		{
			load: async () => structuredClone(stored),
			save: async (_key, held) => {
				const index = ++saves;
				const snapshot = structuredClone(held);
				if (index === 2) {
					writing.resolve();
					await finish.promise;
				}
				stored = snapshot;
				if (index === 3) done.resolve();
			},
		},
		"pending",
	);
	await f.send(MEMBER);
	const sending = f.send(peer);
	await writing.promise;
	const declined = f.waits[0]?.late({
		kind: "approval",
		approved: false,
		by: linked.name,
		approvedBy: {
			principalId: linked.principalId,
			speakerId: linked.id,
			name: linked.name,
		},
	});
	finish.resolve();
	await sending;
	expect(declined).toContain("declined");
	await done.promise;
	expect(stored?.calls.map((c) => c.input)).toEqual([
		JSON.stringify({ command: other }),
	]);
});

describeDb("personal reservations", () => {
	test("cold reads and replay after a database restart keep the first person and the remaining person's action separate", async () => {
		const store = await openTestStore(PendingConfirmationStore);
		try {
			const a = await fixture([original, other], true, store);
			await a.send(MEMBER);
			await a.send(peer);
			a.runtime.dispose?.();
			const b = await fixture([original, other], true, store);
			expect((await b.held())?.calls).toHaveLength(2);
			await b.send(owner, true);
			await b.send(peer, true);
			expect(b.exec()).toEqual([other]);
			expect(JSON.stringify(b.judged)).not.toContain("outside.txt");
			b.runtime.dispose?.();
			const c = await fixture([original], true, store);
			expect((await c.held())?.principalId).toBe(MEMBER.principalId);
			await c.send(linked, true);
			expect(c.exec()).toEqual([original]);
			expect(await store.load(c.channel)).toBeUndefined();
		} finally {
			await store.close();
		}
	});
});
