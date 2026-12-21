import { expect, jest, spyOn, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { OwnerDesk } from "../packages/web/src/app/desk.ts";
import { answerCard } from "../packages/web/src/app/socket-cards.ts";
import { Gate } from "../packages/web/src/gate.ts";
import { HostAccess } from "../packages/web/src/host/access.ts";
import { WebAppRegistry } from "../packages/web/src/web-app.ts";
import { CARD_PREFIX, OwnerCards } from "./core/discord/owner-cards.ts";
import {
	fakeChannel,
	json,
	press,
} from "./core/discord/owner-cards-fixture.ts";
import { messages } from "./core/i18n/index.ts";
import type { Speaker } from "./core/identity/speakers.ts";
import {
	type ApprovedBy,
	type PromptScope,
	promptScope,
} from "./core/interactions/prompts.ts";
import { silentLogger } from "./core/kernel/log.ts";
import { ApprovalOperationStore } from "./core/runtime/approval-operation-store.ts";
import { toolTiers } from "./core/runtime/tool-tiers.ts";
import { describeDb } from "./core/testing/database.ts";
import {
	commitReplies,
	managedFixture,
	owner,
	requester,
	required,
	sam,
	stop,
} from "./core/testing/managed-fixture.ts";
import { mapIdentity } from "./core/testing/map-identity.ts";

const tool = "deliver_bundle";
const items = ["a", "b"];
const room = "app:board.shared";
const linked = (person: Speaker) => ({
	...person,
	speakerId: `second:${person.principalId}`,
	actor: { provider: "second", subject: person.principalId, name: person.name },
});

function web(live = false, current = () => true, graceMs = 60_000) {
	const opened = Promise.withResolvers<string>();
	const receipts: string[] = [];
	const resumed: string[] = [];
	const registry = new WebAppRegistry("app");
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async () => ({ read: true, act: true, send: [] }),
	});
	registry.setAccess(
		new HostAccess({
			registry,
			sockets: { each: () => {} },
			logger: silentLogger(),
		}),
	);
	const people = [owner, requester];
	const desk = new OwnerDesk({
		liveApprovals: {
			registry,
			gate: new Gate({ registry }),
			authenticator: {
				async recheck({ actor }) {
					const who = required(
						people.find((p) => p.principalId === actor?.subject),
					);
					return {
						visitor: {
							principal: {
								id: who.principalId,
								displayName: who.name,
								disabled: false,
							},
							speakerId: linked(who).speakerId,
							tier: who.tier,
							roles: [],
						},
					};
				},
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
		graceMs,
		namesOf: async (ids) => [...ids],
		logger: silentLogger(),
	});
	let notices = 0;
	desk.liveApprovals?.watch(() => notices++);
	// Explicit opt-in for this adapter test, not a production issuer.
	const origin = {
		source: "Board",
		requester: requester.name,
		current: () => true,
	};
	return {
		opened,
		receipts,
		resumed,
		notices: () => notices,
		prompts: (scope?: PromptScope) =>
			desk.prompts(room, scope, live ? origin : undefined),
		async answer(id: string, who: Speaker, approved = true, native = false) {
			const login = { who: linked(who), veto: () => !current() };
			if (!live || native)
				return answerCard(
					{ desk, registry },
					login.who,
					{ type: "approval", prompt: id, approved },
					login,
				);
			const source = required(desk.liveApprovals);
			const view = await source.read(login, id);
			if (!view) return "unreadable";
			const receipt = await source.decide(login, {
				ref: id,
				generation: view.generation,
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

function discord(graceMs = 60_000) {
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
		graceMs,
		resume: ({ text }) => resumed.push(text),
	});
	return {
		opened,
		receipts,
		resumed,
		notices: () => fake.sent.length + fake.edits.length,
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

// Delay delivery of a real reservation read *after* its transaction commits.
// A different runtime can publish while the surface is waiting for that reply.
function pauseRead(
	sql: Parameters<typeof commitReplies>[0],
	pass: number,
	loseReply = false,
) {
	const hook = commitReplies(sql);
	const entered = Promise.withResolvers<true>();
	const release = Promise.withResolvers<void>();
	const store = ApprovalOperationStore.prototype;
	const original = store.candidates;
	const read = spyOn(store, "candidates").mockImplementation(async function (
		this: typeof store,
		tx,
		scope,
	) {
		const candidates = await original.call(this, tx, scope);
		if ("savepoint" in tx && --pass === 0)
			hook.replies.set(tx, async () => {
				entered.resolve(true);
				await release.promise;
				if (loseReply) throw new Error("Lost read reply");
			});
		return candidates;
	});
	return {
		entered: entered.promise,
		[Symbol.dispose]() {
			release.resolve();
			read.mockRestore();
			hook[Symbol.dispose]();
		},
	};
}

describeDb("the immediate receipt follows admission of this press", () => {
	const create = managedFixture();
	for (const surface of ["web", "discord", "live"] as const) {
		for (const action of [
			"decline",
			"linked",
			"ordinary",
			"ordinary decline",
			"different input",
			"different session",
			"during approval",
			"during decline",
			"late decline",
			"during late approval",
			"excluded",
			"demoted",
		] as const) {
			const late =
				action === "late decline" || action === "during late approval";
			if (surface === "live" && (late || action === "excluded")) continue;
			test(`${surface}: ${action} after opening an ordinary card`, async () => {
				const ineligible = action === "excluded" || action === "demoted";
				const other =
					action === "different input" || action === "different session";
				const ordinary = action === "ordinary" || action === "ordinary decline";
				const yes = ![
					"decline",
					"late decline",
					"ordinary decline",
					"during decline",
				].includes(action);
				const grace = late ? 1 : 60_000;
				const card =
					surface === "discord"
						? discord(grace)
						: web(surface === "live", undefined, grace);
				// The peer can ask for a higher tier than the separate request.
				let tier: Speaker["tier"] = "member";
				const f = await create(
					true,
					false,
					false,
					{
						prompts: (_channel, scope) => card.prompts(scope),
						get toolTiers() {
							return toolTiers({ [tool]: tier });
						},
					},
					surface === "live",
				);
				f.state.named = async () => [requester.principalId, owner.principalId];
				const api = f.service();
				const prior = required((await f.issue())[0]);
				expect((await api.stop(sam, stop(prior)))?.phase).toBe("cancelled");
				if (action === "demoted") tier = "admin";
				const { runtime } = f.peer();
				const channel =
					action === "different session"
						? (`desk:${crypto.randomUUID()}` as const)
						: f.key;
				const input = action === "different input" ? ["b", "a"] : items;
				async function turn(speaker: Speaker, interactive: boolean) {
					f.state.speakerOnly = false;
					let result = "";
					f.core.setResponses([
						fauxAssistantMessage([fauxToolCall(tool, { items: input })], {
							stopReason: "toolUse",
						}),
						(context) => {
							result = JSON.stringify(context.messages.at(-1));
							return fauxAssistantMessage("Done.");
						},
					]);
					const ran = await runtime.runTurn({
						channel,
						speaker,
						byMessage: true,
						interactive,
						selection: { id: "deliver", tools: [tool], groups: ["extra"] },
						text: "Please deliver.",
					});
					expect(ran.ok).toBe(true);
					return result;
				}
				const named = f.state.named;
				if (action === "excluded")
					f.state.named = async () => [owner.principalId];
				const answering = turn({ ...requester, tier }, true);
				try {
					const id = await card.opened.promise;
					expect(id).not.toBe("");
					if (late) await answering;
					f.state.named = named;
					const models = f.state.models;
					const notices = card.notices();
					const denied =
						surface === "discord" ? messages().cardNotApproved : "forbidden";
					const reserve = async () => {
						f.state.speakerOnly = true;
						const fresh = required(await api.reissue(sam, prior));
						f.state.speakerOnly = false;
						return fresh;
					};
					let reservation: typeof prior | undefined;
					if (
						action === "during approval" ||
						action === "during decline" ||
						action === "during late approval"
					) {
						let pressing: ReturnType<typeof card.answer>;
						{
							// Live checks twice; hold its last admission, not its first.
							using paused = pauseRead(f.sql, surface === "live" ? 2 : 1);
							pressing = card.answer(id, owner, yes);
							expect(await Promise.race([paused.entered, pressing])).toBe(true);
							reservation = await reserve();
						}
						expect(await pressing).toBe(denied);
					} else if (!ordinary) reservation = await reserve();
					const restricted = !!reservation && !other;
					if (restricted) {
						for (const approved of [true, false]) {
							expect(await card.answer(id, owner, approved)).toBe(denied);
							if (surface === "live")
								expect(await card.answer(id, owner, approved, true)).toBe(
									"unknown_prompt",
								);
							if (ineligible)
								expect(
									await card.answer(id, requester, approved),
								).toBeDefined();
						}
						expect(card.receipts).toEqual([]);
						expect(card.notices()).toBe(notices);
						expect(card.resumed).toEqual([]);
						expect(f.state.declines).toBe(0);
						expect(f.state.models).toBe(models);
						expect(f.effects).toEqual([]);
					}
					async function stopPersonal() {
						const fresh = required(reservation);
						f.state.speakerOnly = true;
						expect(await api.read(sam, fresh.ref)).toEqual(fresh);
						expect((await api.stop(sam, stop(fresh)))?.phase).toBe("cancelled");
						f.state.speakerOnly = false;
					}
					if (ineligible) await stopPersonal();
					const by = restricted && !ineligible ? requester : owner;
					if (
						action === "during approval" ||
						action === "during late approval"
					) {
						// A successful retry claims the card under the publication lock.
						// Losing that read's reply must not orphan a release or a receipt.
						let retry: ReturnType<typeof card.answer>;
						{
							using delayed = pauseRead(
								f.sql,
								surface === "live" ? 3 : 2,
								true,
							);
							retry = card.answer(id, by, yes);
							expect(await Promise.race([delayed.entered, retry])).toBe(true);
						}
						expect(await retry).toBeUndefined();
					} else expect(await card.answer(id, by, yes)).toBeUndefined();
					const result = await answering;
					expect(runtime.pendingConfirmation(channel)).toBeUndefined();
					expect(result).not.toContain("The held operation is unavailable.");
					if (late) {
						expect(card.resumed).toHaveLength(1);
						expect(card.resumed[0]).toContain(yes ? "approved" : "declined");
					} else expect(card.resumed).toEqual([]);
					if (reservation && !ineligible) await stopPersonal();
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
					expect(result.includes("approved on its card and ran")).toBe(
						yes && !late,
					);
					expect(result).not.toContain("The turn was stopped.");
					if (surface !== "live")
						expect(await card.answer(id, by)).toBeDefined();
					expect(f.state.declines).toBe(Number(!yes));
					if (late && yes) await turn(requester, false);
					if (yes)
						expect(f.effects[0]).toMatchObject({
							items: input,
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

	// A late Yes records its release before its claim's reply returns. While the
	// turn still runs, a No in that gap must not close the card a second time.
	for (const surface of ["web", "discord"] as const) {
		test(`${surface}: a late approval closes its card once`, async () => {
			const card =
				surface === "discord" ? discord(1) : web(false, undefined, 1);
			const f = await create(true, false, false, {
				prompts: (_channel, scope) => card.prompts(scope),
				toolTiers: toolTiers({ [tool]: "member" }),
			});
			f.state.named = async () => [requester.principalId, owner.principalId];
			f.state.speakerOnly = false;
			const reached = Promise.withResolvers<void>();
			const hold = Promise.withResolvers<void>();
			f.core.setResponses([
				fauxAssistantMessage([fauxToolCall(tool, { items })], {
					stopReason: "toolUse",
				}),
				async () => {
					reached.resolve();
					await hold.promise;
					return fauxAssistantMessage("Waiting.");
				},
			]);
			const answering = f.peer().runtime.runTurn({
				channel: f.key,
				speaker: requester,
				byMessage: true,
				interactive: true,
				selection: { id: "deliver", tools: [tool], groups: ["extra"] },
				text: "Please deliver.",
			});
			try {
				const id = await card.opened.promise;
				await reached.promise;
				let approving: ReturnType<typeof card.answer>;
				{
					using paused = pauseRead(f.sql, 2);
					approving = card.answer(id, owner);
					expect(await Promise.race([paused.entered, approving])).toBe(true);
					expect(await card.answer(id, owner, false)).toBe(
						surface === "discord" ? messages().cardNotApproved : "forbidden",
					);
				}
				expect(await approving).toBeUndefined();
				expect(card.resumed).toHaveLength(1);
				expect(card.resumed[0]).toContain("approved");
				expect(f.state.declines).toBe(0);
				if (surface === "discord") {
					expect(card.receipts).toHaveLength(1);
					expect(card.receipts[0]).toContain(messages().cardApproved);
				} else
					expect(card.receipts).toEqual([
						"history:approved",
						"socket:approved",
					]);
			} finally {
				hold.resolve();
				card.stop?.();
				f.state.withdraw.abort();
				await answering;
			}
		});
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
