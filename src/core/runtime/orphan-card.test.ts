import { afterEach, expect, setSystemTime, test } from "bun:test";
import { CARD_PREFIX, OwnerCards } from "../discord/owner-cards.ts";
import {
	fakeChannel,
	json,
	OWNER,
	press,
} from "../discord/owner-cards-fixture.ts";
import type { HeldCall, PendingConfirmation } from "../domain/conversation.ts";
import type { Speaker } from "../identity/speakers.ts";
import {
	type ApprovedBy,
	type Prompts,
	promptScope,
} from "../interactions/prompts.ts";
import { silentLogger } from "../kernel/log.ts";
import type { ToolTurn } from "../plugin-api/define.ts";
import { type HoldRule, holdChain } from "../plugin-api/holds.ts";
import { describeDb, openTestStore } from "../testing/database.ts";
import { mapIdentity } from "../testing/map-identity.ts";
import { OWNER_SPEAKER as owner, TEST_OWNER } from "../testing/owner.ts";
import {
	ConfirmationGate,
	canonicalJson,
	CONFIRMATION_TTL_MS as day,
} from "./extensions/confirmation-gate.ts";
import { approverOf, type GateDecision } from "./extensions/gate-refusals.ts";
import { PendingConfirmationStore } from "./pending-confirmation-store.ts";
import { toolTiers } from "./tool-tiers.ts";

const id = "100000000000000005";
const sam: Speaker = { id, principalId: id, name: "Sam", tier: "admin" };
const linked = { ...sam, id: "other:7" };
const peer = { ...sam, principalId: "p_other" };
const input = { recipient: "Ada", data: { a: 1, b: [1, 2] } };
const same = { data: { b: [1, 2], a: 1 }, recipient: "Ada" };
const personal: Partial<HoldRule> = {
	describeInTurn: () => ({ text: "private action", approval: "speaker" }),
	approvalTier: () => "admin",
	approversInTurn: () => [id, peer.principalId],
};
const tiers = toolTiers({ send: "member" });
function make(
	batch?: PendingConfirmation,
	rule: Partial<HoldRule> = {},
	table = tiers,
) {
	return new ConfirmationGate(
		holdChain([{ name: "send", describe: () => undefined, ...rule }]),
		TEST_OWNER,
		batch,
		{},
		table,
	);
}
function begin(
	gate: ConfirmationGate,
	who = sam,
	confirmed: boolean | "task-handoff" = false,
	direct = true,
) {
	gate.beginTurn(
		"new",
		confirmed,
		undefined,
		who,
		false,
		() => approverOf(who),
		direct,
	);
}
const turn = (speaker: Speaker) => ({
	toolTurn: () => ({ speaker }) as ToolTurn,
});
const call = (gate: ConfirmationGate, prompts?: Prompts, who = sam) =>
	gate.decide("send", same, prompts && { asker: "agent", prompts }, turn(who));
function blocked(result: GateDecision) {
	expect(result.reason).toBeDefined();
	expect(result.reason).not.toMatch(
		/private action|Ada|p_other|next message|surface error/,
	);
	expect(result.approvedBy).toBeUndefined();
	expect(result.approvedPrompt).toBeUndefined();
	expect(result.approvedOnCard).toBeUndefined();
}
function surface(confirm: Prompts["confirm"]) {
	const cards: Parameters<Prompts["confirm"]>[] = [];
	const prompts: Prompts = {
		ask: async () => undefined,
		confirm: (...args) => {
			cards.push(args);
			return confirm(...args);
		},
	};
	return { cards, prompts };
}
function approved(
	by: ApprovedBy | undefined,
	proof?: string,
	before?: () => void,
) {
	return surface(async (...args) => {
		before?.();
		if (by) args[6]?.approvedBy?.(by);
		if (proof) args[6]?.approvedPrompt?.(proof);
		return "approved";
	});
}
function lost(): PendingConfirmation {
	return {
		selectionId: "original",
		heldAt: new Date(),
		principalId: id,
		speakerId: sam.id,
		calls: [
			{
				tool: "send",
				action: "private action",
				input: canonicalJson(input),
				speakerOnly: true,
				awaitingCard: true,
				minTier: "admin",
				approverIds: [id, peer.principalId],
			},
		],
	};
}
const identity = mapIdentity({ owners: [OWNER], admins: { users: [id] } });
const logger = silentLogger();
afterEach(() => setSystemTime());

describeDb("a disconnected personal card", () => {
	for (const held of [true, false]) {
		for (const who of [owner, sam, linked]) {
			test(`restart, current hold=${held}, retry by ${who.id}`, async () => {
				const store = await openTestStore(PendingConfirmationStore);
				const key = `test:${crypto.randomUUID()}` as const;
				const fake = fakeChannel(true);
				const resumed: string[] = [];
				const original = new OwnerCards({
					ownerId: OWNER,
					identity,
					channel: fake.channel,
					logger,
					graceMs: 2,
					resume: (t) => resumed.push(t.text),
				});
				try {
					const first = make(undefined, personal);
					begin(first);
					const prompts = original.prompts("discord:555", promptScope(sam));
					if (!prompts) throw new Error("missing prompt surface");
					expect(
						(
							await first.decide(
								"send",
								input,
								{ asker: "agent", prompts },
								turn(sam),
							)
						).refused,
					).toBe("pending");
					first.endTurn();
					const stale = fake.cardId();
					expect(stale).toBeTruthy();
					await store.save(key, first.pending());
					first.abandon();
					await original.handle(
						press("button", `${CARD_PREFIX}${stale}:yes`, { user: id })
							.interaction,
					);
					expect(resumed).toEqual([]);
					const batch = await store.load(key);
					expect(batch?.calls[0]?.awaitingCard).toBe(true);
					const gate = make(batch, held ? personal : {});
					const transport = await fake.channel();
					const denied: number[] = [];
					const cards = new OwnerCards({
						ownerId: OWNER,
						identity,
						logger,
						channel: async () => ({
							thread: true,
							async send(payload) {
								const message = await transport.send(payload);
								const button = `${CARD_PREFIX}${fake.cardId()}:yes`;
								const substitute = press("button", button);
								await cards.handle(substitute.interaction);
								denied.push(substitute.notices.length);
								await cards.handle(
									press("button", button, { user: id }).interaction,
								);
								return message;
							},
						}),
					});
					begin(gate, who);
					const result = await call(
						gate,
						cards.prompts("discord:555", promptScope(who)),
						who,
					);
					gate.endTurn();
					if (who === owner) {
						blocked(result);
						expect(fake.sent).toHaveLength(1);
						expect(gate.pending()).toEqual(batch);
					} else {
						expect(fake.sent).toHaveLength(2);
						expect(fake.cardId()).not.toBe(stale);
						expect(json(fake.sent[1])).toContain("private action");
						expect(denied).toEqual([1]);
						expect(result).toEqual({
							approvedOnCard: true,
							approvedBy: { principalId: id, speakerId: id, name: id },
							approvedPrompt: fake.cardId(),
						});
						expect(gate.pending()).toBeUndefined();
						const replay = press(
							"button",
							`${CARD_PREFIX}${fake.cardId()}:yes`,
							{ user: id },
						);
						await cards.handle(replay.interaction);
						expect(replay.notices).toHaveLength(1);
					}
					await store.save(key, gate.pending());
					expect(await store.load(key)).toEqual(
						who === owner ? batch : undefined,
					);
				} finally {
					await store.save(key, undefined);
					await store.close();
				}
			});
		}
	}
});

for (const held of [true, false]) {
	const policy = held ? personal : {};
	test(`only a direct, unconfirmed redo of the original call can recover (held=${held})`, async () => {
		const before = lost();
		const gate = make(before, policy);
		const fresh = approved(approverOf(sam), "fresh");
		for (const [who, confirmed, direct] of [
			[sam, true, true],
			[sam, "task-handoff", true],
			[sam, false, false],
			[owner, false, true],
			[peer, false, true],
			[{ ...sam, tier: "member" }, false, true],
		] as const) {
			begin(gate, who, confirmed, direct);
			blocked(await call(gate, fresh.prompts, who));
			gate.endTurn();
			expect(gate.pending()).toEqual(before);
		}
		begin(gate);
		blocked(await call(gate));
		expect(gate.hold("send", input)).toBeDefined();
		blocked(await call(gate, fresh.prompts, peer));
		expect(fresh.cards).toEqual([]);
		expect(gate.pending()).toEqual(before);
	});

	test(`a missing, automatic, substituted or failed press never turns into a text hold (held=${held})`, async () => {
		for (const attempt of [
			approved(undefined, "card"),
			approved(approverOf(owner), "card"),
			approved(approverOf(peer), "card"),
			approved({ ...(approverOf(sam) as ApprovedBy), auto: "yolo" }, "card"),
			approved(approverOf(sam)),
			approved(approverOf(sam), "  "),
			surface(async () => "unavailable"),
			surface(async () => "expired"),
			surface(async () => {
				throw new Error("surface error");
			}),
		]) {
			const before = lost();
			const gate = make(before, policy);
			begin(gate);
			blocked(await call(gate, attempt.prompts));
			expect(attempt.cards).toHaveLength(1);
			gate.endTurn();
			expect(gate.pending()).toEqual(before);
			expect(gate.releasable(linked)?.calls ?? []).toEqual([]);
			begin(gate, linked, true);
			blocked(await call(gate, undefined, linked));
			gate.endTurn();
			begin(gate);
			expect(
				(await call(gate, approved(approverOf(linked), "new").prompts))
					.approvedPrompt,
			).toBe("new");
		}
	});

	test(`both audiences, tool rights and approval tiers still apply; unknown policy cannot open a card (held=${held})`, async () => {
		for (const rule of [
			{ ...policy, approversInTurn: () => [peer.principalId] },
			{ ...policy, approvalTier: () => "owner" as const },
			{
				...policy,
				approversInTurn: async () => {
					throw new Error("no lookup");
				},
			},
			{
				...policy,
				describeInTurn: async () => {
					throw new Error("no description");
				},
			},
		]) {
			const before = lost();
			const gate = make(before, rule);
			begin(gate);
			const card = approved(approverOf(sam), "no");
			blocked(await call(gate, card.prompts));
			expect(card.cards).toEqual([]);
			expect(gate.pending()).toEqual(before);
		}
		const restricted = lost();
		for (const c of restricted.calls) c.approverIds = [peer.principalId];
		for (const gate of [
			make(restricted, policy),
			make(lost(), policy, toolTiers({ send: "owner" })),
			new ConfirmationGate(holdChain([]), TEST_OWNER, lost()),
		]) {
			begin(gate);
			const card = approved(approverOf(sam), "no");
			blocked(await call(gate, card.prompts));
			expect(card.cards).toEqual([]);
		}
	});

	test(`reissue retains original selection, named audience, tier, sibling and deadline (held=${held})`, async () => {
		const now = Date.now();
		setSystemTime(new Date(now));
		const before = lost();
		const original = before.calls[0];
		if (!original) throw new Error("missing original");
		original.personalHold = {
			selectionId: "old selection",
			heldAt: now - day + 1000,
			speakerId: id,
		};
		original.originalPrincipalId = id;
		const sibling: HeldCall = {
			tool: "send",
			input: "{}",
			action: "sibling",
			speakerOnly: true,
			originalPrincipalId: peer.principalId,
			awaitingCard: true,
		};
		before.calls.push(sibling);
		before.principalId = peer.principalId;
		const gate = make(before, {
			...policy,
			approversInTurn: () => [id, "another"],
		});
		begin(gate, linked);
		const pending = surface(async () => "pending");
		const result = await call(gate, pending.prompts, linked);
		expect(result.refused).toBe("pending");
		expect(pending.cards[0]?.[3]).toBe("admin");
		expect(pending.cards[0]?.[6]).toMatchObject({
			speakerOnly: true,
			approvers: [id],
		});
		expect(gate.pending()?.calls[0]?.personalHold).toEqual(
			original.personalHold,
		);
		expect(gate.pending()?.calls[1]).toEqual(sibling);
		gate.endTurn();
		const wait = pending.cards[0]?.[4];
		if (!wait) throw new Error("missing reissued card callback");
		const press = (prompt?: string) =>
			wait.late({
				kind: "approval",
				by: sam.name,
				approved: true,
				approvedBy: approverOf(sam),
				prompt,
			});
		expect(press()).toBeUndefined();
		begin(gate);
		const duplicate = approved(approverOf(sam), "duplicate");
		blocked(await call(gate, duplicate.prompts));
		expect(duplicate.cards).toEqual([]);
		gate.endTurn();
		setSystemTime(new Date(now + 1000));
		expect(press("late")).toBeUndefined();
		expect(gate.pending()?.calls).toEqual([sibling]);
	});

	test(`neither an ended turn nor a revoked speaker may use a reissue (held=${held})`, async () => {
		for (const finish of [
			"end",
			"next",
			"abandon",
			"abort",
			"tier",
			"deadline",
		]) {
			const before = lost();
			const gate = make(before, policy);
			const who = { ...sam };
			begin(gate, who);
			const stop = new AbortController();
			const card = approved(approverOf(who), "old", () => {
				if (finish === "end") gate.endTurn();
				if (finish === "next") begin(gate, peer);
				if (finish === "abandon") gate.abandon();
				if (finish === "abort") stop.abort();
				if (finish === "tier") who.tier = "member";
				if (finish === "deadline")
					setSystemTime(new Date(before.heldAt.getTime() + day));
			});
			blocked(
				await gate.decide(
					"send",
					same,
					{ prompts: card.prompts, asker: "agent" },
					{ ...turn(who), signal: stop.signal },
				),
			);
			expect(card.cards).toHaveLength(1);
			expect(gate.pending()).toEqual(
				finish === "deadline" ? undefined : before,
			);
		}
	});
}

test("a personal card keeps the original tool minimum even when tool and hold both relax", async () => {
	const gate = make(
		undefined,
		{ describeInTurn: personal.describeInTurn },
		toolTiers({ send: "admin" }),
	);
	begin(gate);
	expect(
		(await call(gate, surface(async () => "pending").prompts)).refused,
	).toBe("pending");
	gate.endTurn();
	const before = gate.pending();
	gate.abandon();
	const restored = make(before);
	const member: Speaker = { ...sam, tier: "member" };
	begin(restored, member);
	const card = approved(approverOf(member), "never");
	blocked(await call(restored, card.prompts, member));
	expect(card.cards).toEqual([]);
	expect(restored.pending()).toEqual(before);
});

test("a retry while the recovered card is open points to that card, not another request", async () => {
	const gate = make(lost());
	const first = surface(async () => "pending");
	begin(gate);
	expect((await call(gate, first.prompts)).refused).toBe("pending");
	gate.endTurn();
	const snapshot = structuredClone(gate.pending());
	begin(gate, linked);
	const retry = await call(gate, first.prompts, linked);
	blocked(retry);
	expect(first.cards).toHaveLength(1);
	expect(gate.pending()).toEqual(snapshot);
	expect(retry.refused).toBe("pending");
	expect(retry.reason).toContain("still open");
	expect(retry.reason).not.toContain("needs its own approval card");
});

test("a reissued pending card can release once, but not on revoked rights, text, stale callbacks or mismatched input", async () => {
	let revoked = false;
	const gate = make(lost(), { approversInTurn: () => (revoked ? [] : [id]) });
	begin(gate);
	const fresh = surface(async () => "pending");
	expect((await call(gate, fresh.prompts)).refused).toBe("pending");
	gate.endTurn();
	const wait = fresh.cards[0]?.[4];
	if (!wait) throw new Error("no wait handler");
	const late = (actor: Speaker) =>
		wait.late({
			kind: "approval",
			approved: true,
			by: actor.name,
			prompt: "late-proof",
			approvedBy: approverOf(actor),
		});
	expect(late(owner)).toBeUndefined();
	expect(late(linked)).toContain("Make this call");
	expect(late(sam)).toBeUndefined();
	const card = approved(approverOf(sam), "duplicate");
	begin(gate, sam, true);
	blocked(await call(gate, card.prompts));
	gate.endTurn();
	revoked = true;
	begin(gate);
	blocked(await call(gate, card.prompts));
	gate.endTurn();
	revoked = false;
	begin(gate);
	expect(
		await gate.decide(
			"send",
			{ ...input, data: { a: 1, b: [2, 1] } },
			undefined,
			turn(sam),
		),
	).toEqual({});
	expect(await gate.decide("other", input, undefined, turn(sam))).toEqual({});
	expect(await call(gate)).toEqual({
		approvedBy: approverOf(linked),
		approvedPrompt: "late-proof",
	});
	blocked(await call(gate, card.prompts));
	expect(card.cards).toEqual([]);
	expect(gate.pending()).toBeUndefined();
});

test("a failed post leaves the request withdrawable even when the next policy no longer holds it", async () => {
	const stop = new AbortController();
	const gate = make(lost(), {
		describeInTurn: () => ({ text: "private action", supersede: stop.signal }),
	});
	begin(gate);
	blocked(
		await call(
			gate,
			surface(async () => {
				throw new Error("surface error");
			}).prompts,
		),
	);
	gate.endTurn();
	stop.abort();
	expect(gate.pending()).toBeUndefined();
	expect(gate.watching).toBe(0);
});

test("invalid rights, a missing requester or a relay cannot recover the old call", async () => {
	for (const condition of ["missing", "system", "unknown minimum", "relay"]) {
		const before = lost();
		if (condition === "missing") delete before.principalId;
		if (condition === "system") before.principalId = "system";
		if (condition === "unknown minimum")
			for (const item of before.calls)
				Object.assign(item, { minTier: "unknown" });
		const gate = make(before);
		begin(gate);
		const card = approved(approverOf(sam), "blocked");
		blocked(
			await gate.decide(
				"send",
				input,
				{ prompts: card.prompts, asker: "agent" },
				{
					toolTurn: () =>
						({
							speaker: sam,
							...(condition === "relay" && { provenance: "handoff" }),
						}) as ToolTurn,
				},
			),
		);
		expect(card.cards).toEqual([]);
		expect(gate.pending()).toEqual(before);
	}
});

test("one current request, one new card even with overlapping lookups", async () => {
	const gate = make(lost(), { describeInTurn: async () => undefined });
	begin(gate);
	const card = approved(approverOf(sam), "fresh");
	const results = await Promise.all([
		call(gate, card.prompts),
		call(gate, card.prompts),
	]);
	expect(card.cards).toHaveLength(1);
	expect(results.filter((r) => !r.reason)).toEqual([
		{
			approvedBy: approverOf(sam),
			approvedPrompt: "fresh",
			approvedOnCard: true,
		},
	]);
	expect(gate.pending()).toBeUndefined();
});

test("an unheld lookup resolving after expiry or another turn never becomes an unheld run", async () => {
	for (const end of ["expiry", "turn"]) {
		const before = lost();
		const lookup = Promise.withResolvers<undefined>();
		const gate = make(before, { describeInTurn: () => lookup.promise });
		begin(gate);
		const card = approved(approverOf(sam), "stale");
		const deciding = call(gate, card.prompts);
		if (end === "turn") {
			gate.endTurn();
			begin(gate, peer);
		} else setSystemTime(new Date(before.heldAt.getTime() + day));
		lookup.resolve(undefined);
		blocked(await deciding);
		expect(card.cards).toEqual([]);
	}
});

test("a withdrawn retry has no card authority, even if the surface returns approved", async () => {
	for (const early of [true, false]) {
		const stop = new AbortController();
		const gate = make(lost(), {
			describeInTurn: () => ({ text: "new", supersede: stop.signal }),
		});
		begin(gate);
		if (early) stop.abort();
		const card = approved(approverOf(sam), "fresh", () => stop.abort());
		blocked(await call(gate, card.prompts));
		expect(card.cards).toHaveLength(early ? 0 : 1);
		expect(gate.pending()).toBeUndefined();
		expect(gate.watching).toBe(0);
	}
});
