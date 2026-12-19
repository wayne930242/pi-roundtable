import { expect, jest, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { OwnerDesk } from "../../../packages/web/src/app/desk.ts";
import { Gate } from "../../../packages/web/src/gate.ts";
import { WebAppRegistry } from "../../../packages/web/src/web-app.ts";
import { CARD_PREFIX, OwnerCards } from "../discord/owner-cards.ts";
import { fakeChannel, json, press } from "../discord/owner-cards-fixture.ts";
import { messages } from "../i18n/index.ts";
import type { Speaker } from "../identity/speakers.ts";
import {
	type ApprovedBy,
	type PromptScope,
	promptScope,
} from "../interactions/prompts.ts";
import { silentLogger } from "../kernel/log.ts";
import { describeDb } from "../testing/database.ts";
import {
	managedFixture,
	owner,
	requester,
	required,
	sam,
	stop,
} from "../testing/managed-fixture.ts";
import { mapIdentity } from "../testing/map-identity.ts";

const tool = "deliver_bundle";
const items = ["a", "b"];
const room = "app:board";
const linked = (person: Speaker) => ({
	...person,
	speakerId: `second:${person.principalId}`,
	actor: { provider: "second", subject: person.principalId, name: person.name },
});

function web(live = false, current = () => true) {
	const opened = Promise.withResolvers<string>();
	const receipts: string[] = [];
	const resumed: string[] = [];
	const registry = new WebAppRegistry("app");
	registry.setAccess({ read: async () => false, readNow: () => false });
	const login = { who: linked(owner), veto: () => !current() };
	const desk = new OwnerDesk({
		liveApprovals: {
			registry,
			gate: new Gate({ registry }),
			authenticator: {
				recheck: async () => ({
					visitor: {
						principal: {
							id: owner.principalId,
							displayName: owner.name,
							disabled: false,
						},
						speakerId: login.who.speakerId,
						tier: owner.tier,
						roles: [],
					},
				}),
			},
		},
		broadcast(frame) {
			if (frame.type === "prompt") opened.resolve(frame.prompt.id);
			if (frame.type === "prompt_closed")
				receipts.push(`socket:${frame.outcome}`);
		},
		closed(card) {
			receipts.push(`history:${card.outcome}`);
		},
		resume(_room, _by, text) {
			resumed.push(text);
		},
		graceMs: 60_000,
		namesOf: async (ids) => [...ids],
		logger: silentLogger(),
	});
	const origin = {
		source: "Board",
		requester: requester.name,
		current: () => true,
	};
	return {
		opened,
		receipts,
		resumed,
		prompts: (scope?: PromptScope) =>
			desk.prompts(room, scope, live ? origin : undefined),
		async answer(id: string, who: Speaker, approved = true) {
			if (!live) return desk.approve(linked(who), id, approved);
			const source = required(desk.liveApprovals);
			const current = required(await source.read(login, id));
			const receipt = await source.decide(login, {
				ref: id,
				generation: current.generation,
				revision: 1,
				requestId: crypto.randomUUID(),
				choice: approved ? "approve" : "decline",
			});
			if (!receipt) return "forbidden";
			receipts.push(`live:${receipt.outcome}`);
		},
		stop: () => desk.stop(),
	};
}

function discord() {
	const opened = Promise.withResolvers<string>();
	const receipts: string[] = [];
	const resumed: string[] = [];
	const fake = fakeChannel();
	const cards = new OwnerCards({
		ownerId: owner.principalId,
		identity: mapIdentity({
			owners: [owner.principalId],
			members: { users: [requester.principalId] },
		}),
		async channel() {
			const channel = await fake.channel();
			return {
				async send(payload) {
					const message = await channel.send(payload);
					opened.resolve(fake.cardId());
					return message;
				},
			};
		},
		logger: silentLogger(),
		graceMs: 60_000,
		resume: ({ text }) => resumed.push(text),
	});
	return {
		opened,
		receipts,
		resumed,
		prompts: (scope?: PromptScope) => cards.prompts("discord:555", scope),
		async answer(id: string, who: Speaker, approved = true) {
			const button = press(
				"button",
				`${CARD_PREFIX}${id}:${approved ? "yes" : "no"}`,
				{ user: who.principalId },
			);
			await cards.handle(button.interaction);
			receipts.push(...button.drawn.map(json));
			return button.notices[0];
		},
		stop: undefined,
	};
}

describeDb("the immediate receipt follows admission of this press", () => {
	const create = managedFixture();
	for (const surface of ["web", "discord", "live"] as const) {
		for (const action of ["decline", "linked", "ordinary"] as const) {
			if (surface === "live" && action === "linked") continue;
			test(`${surface}: ${action} after opening an ordinary card`, async () => {
				const card =
					surface === "discord" ? discord() : web(surface === "live");
				const f = await create(
					true,
					false,
					false,
					{
						prompts: (_channel, scope) => card.prompts(scope),
					},
					surface === "live",
				);
				f.state.named = async () => [requester.principalId, owner.principalId];
				const api = f.service();
				const prior = required((await f.issue())[0]);
				expect((await api.stop(sam, stop(prior)))?.phase).toBe("cancelled");
				const { runtime } = f.peer();
				async function turn(speaker: Speaker, interactive: boolean) {
					f.state.speakerOnly = false;
					let result = "";
					f.core.setResponses([
						fauxAssistantMessage([fauxToolCall(tool, { items })], {
							stopReason: "toolUse",
						}),
						(context) => {
							result = JSON.stringify(context.messages.at(-1));
							return fauxAssistantMessage("Done.");
						},
					]);
					const ran = await runtime.runTurn({
						channel: f.key,
						speaker,
						byMessage: true,
						interactive,
						selection: { id: "deliver", tools: [tool], groups: ["extra"] },
						text: "Please deliver.",
					});
					expect(ran.ok).toBe(true);
					return result;
				}
				const answering = turn(requester, true);
				try {
					const id = await card.opened.promise;
					expect(id).not.toBe("");
					// The original turn is waiting on a real ordinary card when a peer
					// publishes a personal reservation for exactly the same operation.
					f.state.speakerOnly = true;
					const reservation =
						action === "ordinary"
							? undefined
							: required(await api.reissue(sam, prior));
					f.state.speakerOnly = false;
					const first = await card.answer(id, owner);
					const before = [...card.receipts];
					const by = action === "linked" ? requester : owner;
					const second = reservation
						? await card.answer(id, by, action !== "decline")
						: undefined;
					const result = await answering;
					expect(runtime.pendingConfirmation(f.key)).toBeUndefined();
					expect(card.resumed).toEqual([]);
					if (reservation) {
						f.state.speakerOnly = true;
						expect(await api.read(sam, reservation.ref)).toEqual(reservation);
						expect((await api.stop(sam, stop(reservation)))?.phase).toBe(
							"cancelled",
						);
						expect({
							first,
							before,
							unavailable: result.includes(
								"The held operation is unavailable.",
							),
							effects: f.effects.length,
						}).toEqual({
							first:
								surface === "discord"
									? messages().cardNotApproved
									: "forbidden",
							before: [],
							unavailable: false,
							effects: Number(action === "linked"),
						});
					} else expect(first).toBeUndefined();
					expect(second).toBeUndefined();
					const yes = action !== "decline";
					const outcome = yes ? "approved" : "declined";
					if (surface === "discord") {
						expect(card.receipts).toHaveLength(1);
						expect(card.receipts[0]).toContain(
							yes ? messages().cardApproved : messages().cardDeclined,
						);
					} else
						expect(card.receipts).toEqual([
							`history:${outcome}`,
							`socket:${outcome}`,
							...(surface === "live" ? [`live:${outcome}`] : []),
						]);
					expect(result.includes("approved on its card and ran")).toBe(yes);
					expect(result).not.toContain("The turn was stopped.");
					if (surface !== "live")
						expect(await card.answer(id, by)).toBeDefined();
					expect(f.state.declines).toBe(Number(!yes));
					if (yes)
						expect(f.effects[0]).toMatchObject({
							items,
							turn: {
								approvedPrompt: id,
								approvedBy: {
									principalId: by.principalId,
									speakerId:
										surface === "discord"
											? by.principalId
											: linked(by).speakerId,
								},
							},
						});
					await turn(owner, false);
					expect(f.effects).toHaveLength(Number(yes));
				} finally {
					card.stop?.();
					f.state.withdraw.abort();
					await answering;
				}
			});
		}
	}
});

// Pin the interleavings independently of database and transport timing.
for (const surface of ["web", "discord", "live"] as const) {
	for (const event of [
		"grace",
		"withdraw",
		"stop",
		"decline",
		"expire",
		"revoke",
		"failure",
	] as const) {
		if (event === "expire" && surface === "discord") continue;
		if (event === "revoke" && surface !== "live") continue;
		test(`${surface}: ${event} during an immediate check cannot publish an approval`, async () => {
			jest.useFakeTimers();
			let current = true;
			const card =
				surface === "discord"
					? discord()
					: web(surface === "live", () => current);
			const abort = new AbortController();
			const withdraw = new AbortController();
			const entered = Promise.withResolvers<true>();
			const release = Promise.withResolvers<void>();
			const accepted: string[] = [];
			const options = {
				supersede: withdraw.signal,
				approvedBy: (by: ApprovedBy) => accepted.push(by.principalId),
				approvedPrompt: (id: string) => accepted.push(id),
				async admitNow() {
					entered.resolve(true);
					await release.promise;
					if (event === "failure") throw new Error("private");
					return true;
				},
			};
			const prompts = required(card.prompts(promptScope(requester)));
			const result = prompts.confirm(
				"Run?",
				"Action",
				abort.signal,
				"member",
				event === "expire"
					? undefined
					: {
							late: () => "unchecked",
							approveLate: async () => "late",
						},
				undefined,
				options,
			);
			try {
				const id = await card.opened.promise;
				const pending = card.answer(id, owner);
				expect(await Promise.race([entered.promise, pending])).toBe(true);
				expect(card.receipts).toEqual([]);
				if (event === "grace") jest.advanceTimersByTime(60_000);
				if (event === "expire") jest.advanceTimersByTime(24 * 3_600_000);
				if (event === "withdraw") withdraw.abort();
				if (event === "stop") abort.abort();
				if (event === "revoke") current = false;
				if (event === "decline") await card.answer(id, owner, false);
				release.resolve();
				await pending;
				expect(accepted).toEqual([]);
				expect(card.receipts.join(" ")).not.toMatch(/approved/i);
				expect(card.resumed).toEqual([]);
				if (event === "failure" || event === "revoke") {
					expect(card.receipts).toEqual([]);
					abort.abort();
				}
				const outcome = {
					grace: "pending",
					decline: "declined",
					expire: "expired",
				} as const;
				expect(await result).toBe(
					event === "grace" || event === "decline" || event === "expire"
						? outcome[event]
						: "cancelled",
				);
				if (event === "grace" && surface !== "live") {
					await card.answer(id, owner);
					expect(card.resumed).toEqual(["late"]);
				}
			} finally {
				release.resolve();
				withdraw.abort();
				card.stop?.();
				jest.useRealTimers();
			}
		});
	}
}
