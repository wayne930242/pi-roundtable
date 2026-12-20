import { expect, test } from "bun:test";
import type { ManagedCard } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { ADA_DISCORD, BOB_DISCORD } from "../testing/app-host.ts";
import {
	barrier,
	group,
	managedWeb,
	need,
	single,
	toolName,
} from "../testing/managed-web.ts";

type Host = Awaited<ReturnType<typeof managedWeb>>;
async function run(check: (h: Host) => Promise<void>, enabled = true) {
	const h = await managedWeb(enabled);
	try {
		await check(h);
	} finally {
		await h.close();
	}
}
async function only(h: Host) {
	const cards = need(await h.client.list());
	expect(cards).toHaveLength(1);
	return need(cards[0]);
}
const decision = (
	card: ManagedCard,
	choice: "approve" | "decline" = "approve",
) => ({
	ref: card.ref,
	generation: card.generation,
	requestId: crypto.randomUUID(),
	choice,
});
const drain = (h: Host) => h.context.queue.run(single, async () => {});

function example(title: string, check: (h: Host) => Promise<void>) {
	test(title, () => run(check), 30000);
}

describeDb("Web origin on the registered managed runtime", () => {
	example(
		"the native prompt spends a bound operation once without another turn",
		async (h) => {
			expect(h.surface.surface).toBe("app");
			expect(h.api.coverage()).toContain(toolName);
			const settle = barrier();
			h.state.settle = settle.wait;
			const issuing = h.issue();
			await settle.reached;
			try {
				expect(await h.client.list()).toEqual([]);
				expect(h.client.frames.some((f) => f.type === "prompt")).toBe(false);
			} finally {
				settle.release();
				await issuing;
			}
			expect(h.state.turns).toBe(1);
			const shown = need(h.client.frames.find((f) => f.type === "prompt"));
			expect(shown).toMatchObject({
				room: single,
				prompt: {
					kind: "approval",
					purpose: "action",
					approval: {
						tool: toolName,
						input: { letter: "Sample" },
						copy: { text: "Sample" },
					},
				},
			});
			const op = await only(h);
			expect(op).toMatchObject({
				prompt: shown.prompt.id,
				presenter: "finch",
				phase: "open",
				requester: "Ada",
			});
			expect(op.ref).not.toBe(op.prompt);
			const counts = [h.state.models, h.state.turns];
			const actor = await h.open("owner2");
			// Past the configured 20 ms grace, still the original UUID and not a text resumption.
			await Bun.sleep(35);
			await actor.press(shown.prompt.id);
			await drain(h);
			expect(h.effects).toHaveLength(1);
			expect(h.effects[0]).toMatchObject({
				channel: single,
				agent: { name: "finch", session: single },
				speaker: { principalId: ADA_DISCORD },
				approvedBy: {
					principalId: BOB_DISCORD,
					speakerId: `discord:${BOB_DISCORD}`,
				},
				approvedPrompt: shown.prompt.id,
			});
			expect([h.state.models, h.state.turns]).toEqual(counts);
			expect(
				h.client.frames.filter((f) => f.type === "prompt_closed"),
			).toMatchObject([
				{ prompt: shown.prompt.id, outcome: "approved", by: "Bob" },
			]);
			expect(await h.client.read(op.ref)).toMatchObject({ phase: "succeeded" });
		},
	);
	example(
		"a native and projected press share one receipt, even after socket replay",
		async (h) => {
			await h.issue();
			const card = await only(h);
			const other = await h.open();
			const before = [h.state.turns, h.state.models];
			const req = decision(card);
			const prompt = need(card.prompt);
			await Promise.all([
				other.press(prompt),
				h.client.visit((p) => h.api.decide(p, req)),
			]);
			await drain(h);
			expect(other.frames.filter((f) => f.type === "prompt")).toMatchObject([
				{ prompt: { id: prompt } },
			]);
			expect(h.effects).toHaveLength(1);
			expect(await h.client.read(card.ref)).toMatchObject({
				decision: { choice: "approve" },
				phase: "succeeded",
			});
			await h.client.press(prompt, false);
			await h.client.visit((p) => h.api.decide(p, req));
			await drain(h);
			expect(h.effects).toHaveLength(1);
			expect(h.state.declines).toBe(0);
			expect([h.state.turns, h.state.models]).toEqual(before);
			expect(
				other.frames.filter((f) => f.type === "prompt_closed"),
			).toHaveLength(1);
		},
	);
	example(
		"each group seat owns one native UUID and its own Stop",
		async (h) => {
			await h.agents.team.createGroup({
				name: "wings",
				displayName: "Wings",
				members: ["finch", "robin"],
			});
			await h.issue(group);
			const cards = need(await h.client.list());
			expect(cards.map((c) => c.presenter)).toEqual(["finch", "robin"]);
			expect(new Set(cards.map((c) => c.prompt)).size).toBe(2);
			expect(
				h.client.frames
					.filter((f) => f.type === "prompt")
					.map((f) => f.prompt.id),
			).toEqual(cards.map((c) => need(c.prompt)));
			const a = need(cards[0]),
				b = need(cards[1]);
			await h.client.stop(need(a.prompt), single);
			expect(await h.client.list()).toHaveLength(2);
			await h.client.stop(need(a.prompt), group);
			expect(await only(h)).toMatchObject({ ref: b.ref });
			await h.client.press(need(a.prompt));
			const ran = Promise.withResolvers<void>();
			h.state.effect = async () => ran.resolve();
			await h.client.press(need(b.prompt));
			await ran.promise;
			const effect = need(h.effects[0]);
			await h.context.queue.run(need(effect.agent).session, async () => {});
			expect(effect).toMatchObject({
				channel: group,
				agent: { name: "robin", group: "wings" },
				approvedPrompt: b.prompt,
			});
			expect(h.effects).toHaveLength(1);
			expect(h.state.turns).toBe(2);
			expect(h.state.declines).toBe(0);
		},
	);
	example(
		"a true scheduler firing is managed without creating a fictitious interactive prompt",
		async (h) => {
			await h.fire();
			const card = await only(h);
			expect(card.presenter).toBe("finch");
			expect(card.prompt).toBeUndefined();
			expect(h.client.frames.some((f) => f.type === "prompt")).toBe(false);
			const answer = await h.client.visit((p) =>
				h.api.decide(p, decision(card)),
			);
			expect(answer?.decision?.choice).toBe("approve");
			await drain(h);
			expect(h.effects).toHaveLength(1);
			expect(h.effects[0]?.approvedPrompt).toBeUndefined();
			expect(h.state.turns).toBe(1);
		},
	);
	example(
		"a schedule edit while its approved occurrence is queued prevents execution",
		async (h) => {
			const { schedules, schedule } = await h.fire();
			const op = await only(h);
			await stalled(h, async () => {
				const receipt = await h.client.visit((p) =>
					h.api.decide(p, decision(op)),
				);
				expect(receipt?.phase).toBe("queued");
				expect(await schedules.remove(schedule.id, single)).toBeDefined();
			});
			expect(h.effects).toEqual([]);
			expect(h.state.turns).toBe(1);
		},
	);
	example(
		"decline closes the source once, concurrent requests never call a second hook",
		async (h) => {
			await h.issue();
			const op = await only(h);
			const req = decision(op, "decline");
			await Promise.all([
				h.client.press(need(op.prompt), false),
				h.client.visit((p) => h.api.decide(p, req)),
			]);
			await h.client.visit((p) => h.api.decide(p, req));
			expect(h.state.declines).toBe(1);
			expect(await h.client.read(op.ref)).toMatchObject({
				phase: "declined",
				decision: { choice: "decline" },
			});
			expect(
				h.client.frames.filter((f) => f.type === "prompt_closed"),
			).toMatchObject([{ prompt: op.prompt, outcome: "declined" }]);
			expect(h.effects).toEqual([]);
			expect(h.state.turns).toBe(1);
		},
	);
	example(
		"a personal decision is not a room read; another owner still has exact Stop",
		async (h) => {
			h.state.speakerOnly = true;
			const other = await h.open("owner2");
			await h.issue();
			const card = await only(h);
			const prompt = need(card.prompt);
			expect(
				other.frames.some((f) => f.type === "prompt" && f.prompt.id === prompt),
			).toBe(true);
			expect(await other.list()).toEqual([]);
			expect(await other.read(card.ref)).toBeUndefined();
			await other.press(prompt);
			expect(await only(h)).toMatchObject({ ref: card.ref });
			await other.stop(prompt);
			expect(await h.client.list()).toEqual([]);
			await h.client.press(prompt);
			expect(h.effects).toEqual([]);
			expect(h.state.declines).toBe(0);
		},
	);
	example(
		"queued Stop retains the native target, duplicate A cannot stop B",
		async (h) => {
			await h.issue();
			const a = await only(h);
			const first = need(a.prompt);
			await stalled(h, async () => {
				await h.client.press(first);
				expect(await h.client.read(a.ref)).toMatchObject({
					phase: "queued",
					target: a.target,
				});
				await h.client.stop(first);
			});
			expect(h.effects).toEqual([]);
			await h.issue();
			const b = await only(h);
			const second = need(b.prompt);
			expect(second).not.toBe(first);
			const active = barrier();
			h.state.effect = active.wait;
			await h.client.press(second);
			await active.reached;
			try {
				const signal = need(h.effects[0]?.signal);
				await h.client.stop(first);
				await h.client.send({ type: "stop", room: single, prompt: first });
				expect(signal.aborted).toBe(false);
				await h.client.stop(second);
				expect(signal.aborted).toBe(true);
			} finally {
				active.release();
				await drain(h);
			}
			expect(h.effects).toHaveLength(1);
			expect(h.state.turns).toBe(2);
		},
	);
	for (const change of [
		"display name",
		"requester link",
		"group host",
	] as const) {
		example(
			`the original owner's Stop survives a ${change} change only for an already approved call`,
			async (h) => {
				const actor = await h.open("owner2");
				const room = change === "group host" ? group : single;
				if (room === group)
					await h.agents.team.createGroup({
						name: "wings",
						displayName: "Wings",
						members: ["finch", "robin"],
					});
				await h.issue(room);
				if (room === single) await h.issue();
				const cards = need(await actor.list());
				expect(cards).toHaveLength(2);
				const [a, b] = [need(cards[0]), need(cards[1])];
				const active = barrier();
				h.state.effect = active.wait;
				await actor.press(need(a.prompt));
				await active.reached;
				const { agent, signal } = need(h.effects[0]);
				try {
					if (change === "display name")
						await h.agents.team.update("finch", { displayName: "Finch Two" });
					else if (change === "requester link")
						await h.sql`DELETE FROM principal_identities WHERE principal_id=${ADA_DISCORD}`;
					else await h.agents.team.updateGroup("wings", { host: "robin" });
					expect(await actor.visit((p) => h.api.control(p, b))).toBeUndefined();
					await actor.stop(need(b.prompt), room);
					expect(need(signal).aborted).toBe(false);
					expect(await actor.visit((p) => h.api.control(p, a))).toEqual({
						target: need(a.target),
					});
					await actor.stop(need(a.prompt), room);
					expect(need(signal).aborted).toBe(true);
				} finally {
					active.release();
					await h.context.queue.run(need(agent).session, async () => {});
				}
				expect(h.effects).toHaveLength(1);
			},
		);
	}
	for (const choice of ["approve", "decline"] as const)
		example(
			`receipt exclusion hides the entire ${choice} result without changing the decision`,
			async (h) => {
				const actor = await h.open("owner2");
				await h.issue();
				const op = await only(h);
				await actor.press(need(op.prompt), choice === "approve");
				await drain(h);
				const receipt = need(await actor.read(op.ref));
				expect(receipt).toMatchObject({
					ref: op.ref,
					phase: choice === "approve" ? "succeeded" : "declined",
					decision: { choice },
				});
				h.state.excluded = true;
				expect(await actor.read(op.ref)).toBeUndefined();
				h.state.excluded = false;
				expect(await actor.read(op.ref)).toEqual(receipt);
				expect(await actor.list()).toEqual([]);
				expect([h.effects.length, h.state.declines]).toEqual(
					choice === "approve" ? [1, 0] : [0, 1],
				);
			},
		);
	example(
		"receipt exclusion takes effect during the final audience lookup",
		async (h) => {
			const actor = await h.open("owner2");
			await h.issue();
			const op = await only(h);
			await actor.press(need(op.prompt));
			await drain(h);
			expect((await actor.read(op.ref))?.phase).toBe("succeeded");
			const lookup = barrier();
			h.state.audience = lookup.wait;
			const reading = actor.read(op.ref);
			await lookup.reached;
			h.state.excluded = true;
			lookup.release();
			expect(await reading).toBeUndefined();
			expect(h.effects).toHaveLength(1);
		},
	);
	example(
		"receipt exclusion hides a running target but does not revoke its exact Stop",
		async (h) => {
			const actor = await h.open("owner2");
			await h.issue();
			const op = await only(h);
			const prompt = need(op.prompt);
			const active = barrier();
			h.state.effect = active.wait;
			await actor.press(prompt);
			await active.reached;
			try {
				const signal = need(h.effects[0]?.signal);
				expect((await actor.read(op.ref))?.target).toBe(need(op.target));
				h.state.excluded = true;
				const hidden = await actor.read(op.ref);
				expect(signal.aborted).toBe(false);
				await actor.stop(prompt);
				expect(signal.aborted).toBe(true);
				expect(hidden).toBeUndefined();
			} finally {
				active.release();
				await drain(h);
			}
			expect(h.effects).toHaveLength(1);
		},
	);
	example(
		"a room rename leaves the authorized original receipt readable, not spendable",
		async (h) => {
			const actor = await h.open("owner2");
			await h.issue();
			const op = await only(h);
			await actor.press(need(op.prompt));
			await drain(h);
			await h.agents.team.update("finch", { displayName: "Finch Two" });
			expect(await actor.read(op.ref)).toMatchObject({
				phase: "succeeded",
				decision: { choice: "approve" },
			});
			expect(await actor.visit((p) => h.api.control(p, op))).toBeUndefined();
			await actor.press(need(op.prompt));
			await drain(h);
			expect(h.effects).toHaveLength(1);
		},
	);
	example(
		"no approval after a group edit and restore, even with the same names and host",
		async (h) => {
			const { team } = h.agents;
			await team.createGroup({
				name: "wings",
				displayName: "Wings",
				members: ["finch", "robin"],
			});
			await h.issue(group);
			const cards = need(await h.client.list());
			expect(cards).toHaveLength(2);
			await team.updateGroup("wings", { host: "robin" });
			await team.updateGroup("wings", { host: "finch" });
			expect(await h.client.list()).toEqual([]);
			for (const card of cards) {
				await h.client.press(need(card.prompt));
				expect(
					await h.client.visit((p) => h.api.decide(p, decision(card))),
				).toBeUndefined();
			}
			expect(h.effects).toEqual([]);
		},
	);
	example(
		"stale generation, excluded source, withdrawn policy or changed target buys nothing",
		async (h) => {
			await h.issue();
			const op = await only(h);
			expect(
				await h.client.visit((p) =>
					h.api.decide(p, { ...decision(op), generation: crypto.randomUUID() }),
				),
			).toBeUndefined();
			h.state.excluded = true;
			expect(await h.client.list()).toEqual([]);
			const reconnect = await h.open();
			await reconnect.send({ type: "hello", visible: true });
			expect(reconnect.frames.some((frame) => frame.type === "prompt")).toBe(
				false,
			);
			await h.client.press(need(op.prompt));
			h.state.excluded = false;
			h.state.target = "box:2";
			await h.client.press(need(op.prompt));
			expect(await h.client.read(op.ref)).toBeUndefined();
			h.state.target = "box:1";
			h.state.supersede.abort();
			await h.client.press(need(op.prompt));
			await drain(h);
			expect(h.effects).toEqual([]);
			expect(h.state.turns).toBe(1);
		},
	);
	for (const revoke of [
		"socket",
		"approver link",
		"requester link",
		"definition",
	] as const)
		example(
			`a committed decision cannot outlive ${revoke} revocation before dispatch`,
			async (h) => {
				const approver = await h.open("owner2");
				await h.issue();
				const op = await only(h);
				await stalled(h, async () => {
					await approver.press(need(op.prompt));
					expect(await h.client.read(op.ref)).toMatchObject({
						phase: "queued",
					});
					if (revoke === "socket") approver.socket.close();
					else if (revoke === "definition")
						await h.agents.team.update("finch", {
							prompt: "A different role.",
						});
					else
						await h.sql`DELETE FROM principal_identities WHERE principal_id=${revoke === "approver link" ? BOB_DISCORD : ADA_DISCORD}`;
				});
				expect(h.effects).toEqual([]);
				expect(h.state.turns).toBe(1);
			},
		);
	example(
		"a gate change in the final tool hook vetoes execution and projected reads",
		async (h) => {
			const actor = await h.open("owner2");
			await h.issue();
			const op = await only(h);
			let called = 0;
			h.state.before = async () => {
				called++;
				h.gate(BOB_DISCORD);
			};
			await actor.press(need(op.prompt));
			await drain(h);
			expect(called).toBe(1);
			expect(h.effects).toEqual([]);
			expect(await actor.read(op.ref)).toBeUndefined();
		},
	);
	example(
		"an edited occurrence is no longer waiting and does not grant a new decision",
		async (h) => {
			const { schedule, schedules } = await h.fire();
			const card = await only(h);
			expect(await h.runtime.hasHeldActions?.(single)).toBe(true);
			await schedules.remove(schedule.id, single);
			expect(await h.runtime.hasHeldActions?.(single)).toBe(false);
			expect(await h.client.list()).toEqual([]);
			expect(
				await h.client.visit((p) => h.api.decide(p, decision(card))),
			).toBeUndefined();
			expect(h.effects).toEqual([]);
		},
	);
	example(
		"a foreign or unverified source never receives a producer",
		async (h) => {
			const speaker = {
				id: `discord:${ADA_DISCORD}`,
				principalId: ADA_DISCORD,
				name: "Ada",
				tier: "owner" as const,
			};
			const login = { provider: "discord", subject: ADA_DISCORD };
			for (const channel of [
				"remote:agent.finch",
				"app:thread.fake",
				"app:host.other",
				"app:agent.missing",
				"todo:finch",
			] as const) {
				expect(
					h.surface.approvals?.({ kind: "agent", channel, speaker, login }),
				).toBeUndefined();
			}
			expect(
				h.surface.approvals?.({ kind: "agent", channel: single, speaker }),
			).toBeUndefined();
			expect(
				h.surface.approvals?.({
					kind: "group",
					channel: single,
					speaker,
					login,
				}),
			).toBeUndefined();
			expect(
				h.surface.approvals?.({
					kind: "agent",
					channel: single,
					speaker: { ...speaker, tier: "member" },
					login,
				}),
			).toBeUndefined();
			expect(await h.client.list()).toEqual([]);
		},
	);
	test(
		"without opt-in the ordinary native card still uses the existing desk",
		() =>
			run(async (h) => {
				expect(h.api.coverage()).toEqual([]);
				expect(h.surface.approvals).toBeUndefined();
				await h.issue();
				const shown = h.client.frames.filter((f) => f.type === "prompt");
				expect(shown.at(-1)?.prompt).toMatchObject({
					kind: "approval",
					late: true,
				});
				expect(h.effects).toEqual([]);
			}, false),
		30000,
	);
});

async function stalled(h: Host, work: () => Promise<void>) {
	const block = barrier();
	const held = h.context.queue.run(single, block.wait);
	await block.reached;
	try {
		await work();
	} finally {
		block.release();
		await held;
		await drain(h);
	}
}
