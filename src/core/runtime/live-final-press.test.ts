import { expect, test } from "bun:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { OwnerDesk } from "../../../packages/web/src/app/desk.ts";
import { answerCard } from "../../../packages/web/src/app/socket-cards.ts";
import { Gate } from "../../../packages/web/src/gate.ts";
import { HostAccess } from "../../../packages/web/src/host/access.ts";
import { WebAppRegistry } from "../../../packages/web/src/web-app.ts";
import type { Speaker } from "../identity/speakers.ts";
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

const login = (person: Speaker) => ({
	who: {
		...person,
		speakerId: `second:${person.principalId}`,
		actor: {
			provider: "second",
			subject: person.principalId,
			name: person.name,
		},
	},
	veto: () => false,
});

function liveDesk() {
	const opened = Promise.withResolvers<string>();
	const receipts: string[] = [];
	const resumed: string[] = [];
	const registry = new WebAppRegistry("app");
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async () => ({ read: true, act: false, send: [] }),
	});
	registry.setAccess(
		new HostAccess({
			registry,
			sockets: { each: () => {} },
			logger: silentLogger(),
		}),
	);
	const state = { beforeLogin: async () => {} };
	const desk = new OwnerDesk({
		liveApprovals: {
			registry,
			gate: new Gate({ registry }),
			authenticator: {
				async recheck({ actor }) {
					await state.beforeLogin();
					const person = required(
						[owner, requester].find((p) => p.principalId === actor?.subject),
					);
					return {
						visitor: {
							principal: {
								id: person.principalId,
								displayName: person.name,
								disabled: false,
							},
							speakerId: login(person).who.speakerId,
							tier: person.tier,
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
		graceMs: 60_000,
		namesOf: async (ids) => [...ids],
		logger: silentLogger(),
	});
	return { desk, registry, state, opened, receipts, resumed };
}

describeDb("a personal reservation during the final live login lookup", () => {
	const create = managedFixture();
	for (const entry of ["projected", "native"]) {
		test(`${entry}: no false receipt; the linked requester can still answer once`, async () => {
			const { desk, registry, state, opened, receipts, resumed } = liveDesk();
			const source = required(desk.liveApprovals);
			const origin = {
				source: "Board",
				requester: requester.name,
				current: () => true,
			};
			const f = await create(
				true,
				false,
				false,
				{
					prompts: (_room, scope) =>
						desk.prompts("app:board.private1", scope, origin),
				},
				true,
			);
			const api = f.service();
			const prior = required((await f.issue())[0]);
			expect((await api.stop(sam, stop(prior)))?.phase).toBe("cancelled");
			const { runtime } = f.peer();
			const tool = "deliver_bundle";
			const items = ["a", "b"];
			let result = "";
			f.state.speakerOnly = false;
			f.core.setResponses([
				fauxAssistantMessage([fauxToolCall(tool, { items })], {
					stopReason: "toolUse",
				}),
				(context) => {
					result = JSON.stringify(context.messages.at(-1));
					return fauxAssistantMessage("Done.");
				},
			]);
			const answering = runtime.runTurn({
				channel: f.key,
				speaker: requester,
				byMessage: true,
				interactive: true,
				selection: { id: "deliver", tools: [tool], groups: ["extra"] },
				text: "Please deliver.",
			});
			try {
				const ref = await opened.promise;
				const other = login(owner);
				const card = required(await source.read(other, ref));
				expect(card.revision).toBe(1);
				const decision = {
					ref,
					generation: card.generation,
					revision: 1,
					choice: "approve" as const,
					requestId: crypto.randomUUID(),
				};
				// Initial identity, first room pass, then the last login after admission.
				let lookups = 0;
				const reserved: (typeof prior)[] = [];
				state.beforeLogin = async () => {
					if (++lookups !== 3) return;
					f.state.speakerOnly = true;
					reserved.push(required(await api.reissue(sam, prior)));
					f.state.speakerOnly = false;
				};
				const first =
					entry === "native"
						? await answerCard(
								{ desk, registry },
								other.who,
								{ type: "approval", prompt: ref, approved: true },
								other,
							)
						: await source.decide(other, decision);
				const reservation = required(reserved[0]);
				expect({
					first,
					receipts,
					resumed,
					effects: f.effects.length,
					result,
				}).toEqual({
					first: entry === "native" ? "unknown_prompt" : undefined,
					receipts: [],
					resumed: [],
					effects: 0,
					result: "",
				});
				const original = login(requester);
				expect(await source.read(original, ref)).toEqual(card);
				const retry = { ...decision, requestId: crypto.randomUUID() };
				const receipt = await source.decide(original, retry);
				expect(receipt).toMatchObject({
					outcome: "approved",
					requestId: retry.requestId,
				});
				expect(await source.decide(original, retry)).toEqual(receipt);
				expect((await answering).ok).toBe(true);
				expect(result).toContain("approved on its card and ran");
				expect(receipts).toEqual(["history:approved", "socket:approved"]);
				expect(resumed).toEqual([]);
				expect(f.effects).toHaveLength(1);
				expect(f.effects[0]?.turn.approvedPrompt).toBe(ref);
				expect(f.effects[0]?.turn.approvedBy).toEqual({
					principalId: requester.principalId,
					speakerId: original.who.speakerId,
					name: requester.name,
				});
				expect(runtime.pendingConfirmation(f.key)).toBeUndefined();
				f.state.speakerOnly = true;
				expect(await api.read(sam, reservation.ref)).toEqual(reservation);
				expect((await api.stop(sam, stop(reservation)))?.phase).toBe(
					"cancelled",
				);
			} finally {
				desk.stop();
				f.state.withdraw.abort();
				await answering;
			}
		});
	}
});
