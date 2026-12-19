import { describe, expect, test } from "bun:test";
import type { BackgroundTurn, ChannelClaim } from "../contract/channels.ts";
import { IdentityError } from "../domain/errors.ts";
import { SYSTEM_PRINCIPAL } from "../identity/principal-store.ts";
import { type Speaker, type Tier, tierAtLeast } from "../identity/speakers.ts";
import { silentLogger } from "../kernel/log.ts";
import { ChannelQueue } from "./channel-queue.ts";
import { ChannelRouter } from "./channel-router.ts";
import { systemTurn } from "./system-turns.ts";

/** A claim of every channel that records the speaker each background turn reached it as. */
function recordingClaim(ran: (Speaker | undefined)[]): ChannelClaim {
	return {
		name: "desk",
		priority: 0,
		owns: () => true,
		admit: () => undefined,
		background: async (turn) => {
			ran.push(turn.speaker);
			return { status: "ran" };
		},
		startFresh: async () => "desk",
	};
}

/** The principals a host knows: Ada an owner, Kai a member, Bo disabled, Noa unseen too long. */
const principals = {
	speakerFor: async (principalId: string, tier?: Tier): Promise<Speaker> => {
		if (principalId === "p_bo")
			throw new IdentityError("principal p_bo is disabled");
		if (principalId === "p_noa")
			throw new IdentityError(
				"principal p_noa holds no lasting role and was last seen more than 30 days ago (access.backgroundStaleDays)",
			);
		const own: Tier | undefined =
			principalId === "p_ada"
				? "owner"
				: principalId === "p_kai"
					? "member"
					: undefined;
		if (!own) throw new IdentityError(`there is no principal ${principalId}`);
		return {
			id: principalId,
			name: principalId,
			tier: tier && tierAtLeast(own, tier) ? tier : own,
			principalId,
		};
	},
};

function routerWith(
	ran: (Speaker | undefined)[],
	options: { principals?: boolean } = {},
) {
	return new ChannelRouter({
		claims: [recordingClaim(ran)],
		targets: (name) =>
			name === "main" ? { name, label: () => "Main" } : undefined,
		queue: new ChannelQueue(),
		logger: silentLogger(),
		...(options.principals === false ? {} : { principals }),
	});
}

const turn = (
	author: BackgroundTurn["author"],
	tier: Tier,
): BackgroundTurn => ({
	channel: "fake:1",
	target: "main",
	author,
	tier,
	turnId: "schedule-1",
	text: "reminder",
});

describe("scheduled approval routing", () => {
	const kai = { principalId: "p_kai", id: "kai", name: "Kai" };
	const approval: NonNullable<BackgroundTurn["approval"]> = {
		proof: "source-1",
		occasion: { kind: "schedule", proof: "claim-1" },
		producer: {
			begin() {
				throw new Error("only the turn runner begins an origin");
			},
		},
	};
	const bound = { ...turn(kai, "owner"), approval };

	function setup() {
		const ran: (Speaker | undefined)[] = [];
		const checked: Speaker[] = [];
		const received: BackgroundTurn[] = [];
		let owner = "legacy";
		const queue = new ChannelQueue();
		const legacy: ChannelClaim = {
			...recordingClaim(ran),
			name: "agent-server",
			owns: () => owner === "legacy",
			backgroundRefusal: ({ speaker }) => {
				checked.push(speaker);
				return undefined;
			},
		};
		const trusted = {
			...recordingClaim(ran),
			owns: () => owner === "trusted",
			backgroundWithApproval: async (given: BackgroundTurn) => {
				received.push(given);
				return { status: "ran" } as const;
			},
		};
		const router = new ChannelRouter({
			claims: [legacy, trusted],
			queue,
			principals,
			logger: silentLogger(),
			targets: (name) => ({ name, label: () => "Main" }),
		});
		return {
			router,
			queue,
			ran,
			checked,
			received,
			own: (name: string) => {
				owner = name;
			},
		};
	}

	for (const owner of ["legacy", "none"]) {
		test(`${owner}: no approval precheck`, async () => {
			const h = setup();
			h.own(owner);
			expect(await h.router.runsAs(bound)).toMatchObject({
				skipped: expect.any(String),
			});
			expect(h.checked).toEqual([]);
		});
		test(`${owner}: no approval dispatch or fallback`, async () => {
			const h = setup();
			h.own(owner);
			expect((await h.router.background(bound)).status).toBe("skipped");
			expect(h.ran).toEqual([]);
			expect(h.checked).toEqual([]);
		});
	}

	test("a successful precheck cannot outlive ownership in the queue", async () => {
		const h = setup();
		h.own("trusted");
		expect(await h.router.runsAs(bound)).toMatchObject({
			speaker: { tier: "member" },
		});
		const gate = Promise.withResolvers<void>();
		const first = h.queue.run(bound.channel, () => gate.promise);
		const pending = h.router.background(bound);
		h.own("legacy");
		gate.resolve();
		await first;
		expect((await pending).status).toBe("skipped");
		expect(h.received).toEqual([]);
		expect(h.ran).toEqual([]);
	});

	for (const [handoff, expected] of [
		["speakerFor", ["speakerFor"]],
		["recoverFresh", ["speakerFor", "first:check", "recover:fake:1"]],
		[
			"never",
			["speakerFor", "first:check", "recover:fake:1", "first:approval"],
		],
	] as const) {
		test(`two approval-capable claims: handoff at ${handoff}`, async () => {
			const events: string[] = [];
			let owner = "first";
			const claim = (name: string): ChannelClaim => ({
				name,
				priority: 0,
				owns: () => owner === name,
				admit: () => undefined,
				startFresh: async () => name,
				backgroundRefusal: () => {
					events.push(`${name}:check`);
					return undefined;
				},
				background: async () => {
					events.push(`${name}:background`);
					return { status: "ran" };
				},
				backgroundWithApproval: async () => {
					events.push(`${name}:approval`);
					return { status: "ran" };
				},
			});
			const router = new ChannelRouter({
				claims: [claim("first"), claim("second")],
				queue: new ChannelQueue(),
				logger: silentLogger(),
				targets: (name) => ({ name, label: () => "Main" }),
				principals: {
					speakerFor: async (id, tier) => {
						events.push("speakerFor");
						if (handoff === "speakerFor") owner = "second";
						return principals.speakerFor(id, tier);
					},
				},
				surfaces: {
					of: (channel) =>
						channel === bound.channel
							? {
									surface: "fake",
									start: async () => {},
									sendReply: async () => {},
									recoverFresh: async (key) => {
										events.push(`recover:${key}`);
										if (handoff === "recoverFresh") owner = "second";
									},
								}
							: undefined,
				},
			});
			const outcome = await router.background(bound);
			expect(events).toEqual([...expected]);
			expect(outcome.status).toBe(handoff === "never" ? "ran" : "skipped");
		});
	}

	test("only the explicit handler gets the binding, once, with the capped speaker", async () => {
		const h = setup();
		h.own("trusted");
		expect(await h.router.background(bound)).toEqual({ status: "ran" });
		expect(h.received).toEqual([
			{ ...bound, speaker: { ...kai, tier: "member" } },
		]);
		expect(h.received[0]?.approval).toBe(approval);
		expect(h.ran).toEqual([]);
	});

	test("unbound work still calls the legacy handler", async () => {
		const h = setup();
		expect(await h.router.background(turn(kai, "owner"))).toEqual({
			status: "ran",
		});
		expect(h.checked).toEqual([{ ...kai, tier: "member" }]);
		expect(h.ran).toEqual(h.checked);
	});
});

describe("ChannelRouter checking whom a background turn runs as", () => {
	test("a turn runs as its author's principal, at its tier or theirs, whichever is lower, under the name and id it carries", async () => {
		const ran: (Speaker | undefined)[] = [];
		const routing = routerWith(ran);
		const kai = { principalId: "p_kai", id: "966666600000000003", name: "Kai" };
		expect(await routing.background(turn(kai, "owner"))).toEqual({
			status: "ran",
		});
		expect(await routing.background(turn(kai, "member"))).toEqual({
			status: "ran",
		});
		expect(ran).toEqual([
			{ id: kai.id, name: "Kai", tier: "member", principalId: "p_kai" },
			{ id: kai.id, name: "Kai", tier: "member", principalId: "p_kai" },
		]);
	});

	test("a turn of a disabled principal, of one unseen past backgroundStaleDays, or of no principal is skipped, saying why", async () => {
		const ran: (Speaker | undefined)[] = [];
		const routing = routerWith(ran);
		for (const [principalId, why] of [
			["p_bo", "disabled"],
			["p_noa", "access.backgroundStaleDays"],
			["p_gone", "there is no principal p_gone"],
		] as const) {
			const outcome = await routing.background(
				turn({ principalId, id: principalId, name: principalId }, "member"),
			);
			expect(outcome.status).toBe("skipped");
			expect(outcome.status === "skipped" && outcome.reason).toContain(why);
		}
		expect(ran).toEqual([]);
	});

	test("the channel's claim can refuse a checked speaker, and runsAs says so before the turn starts", async () => {
		const ran: (Speaker | undefined)[] = [];
		const asked: Speaker[] = [];
		const claim: ChannelClaim = {
			...recordingClaim(ran),
			backgroundRefusal: (given) => {
				asked.push(given.speaker);
				return given.speaker.tier === "owner" ? undefined : "owners only";
			},
		};
		const routing = new ChannelRouter({
			claims: [claim],
			targets: (name) =>
				name === "main" ? { name, label: () => "Main" } : undefined,
			queue: new ChannelQueue(),
			logger: silentLogger(),
			principals,
		});
		const kai = { principalId: "p_kai", id: "p_kai", name: "Kai" };
		const ada = { principalId: "p_ada", id: "p_ada", name: "Ada" };
		expect(await routing.runsAs(turn(kai, "member"))).toEqual({
			skipped: "owners only",
		});
		expect(await routing.runsAs(turn(ada, "owner"))).toMatchObject({
			speaker: { principalId: "p_ada", tier: "owner" },
		});
		// The claim is asked with the speaker the router checked, never with an unchecked author.
		expect(asked.map((s) => s.principalId)).toEqual(["p_kai", "p_ada"]);
		const bo = { principalId: "p_bo", id: "p_bo", name: "Bo" };
		expect(await routing.runsAs(turn(bo, "member"))).toMatchObject({
			skipped: expect.stringContaining("disabled"),
		});
		expect(asked).toHaveLength(2);
		expect(ran).toEqual([]);
	});

	test("a turn without its author's principal or a tier, as 0.8 wrote one, is skipped and reaches no claim", async () => {
		const ran: (Speaker | undefined)[] = [];
		const routing = routerWith(ran);
		// SAFETY: the 0.8 shape, which a caller outside TypeScript still sends.
		const old = {
			channel: "fake:1",
			target: "main",
			author: { id: "p_ada", name: "Ada" },
			turnId: "schedule-1",
			text: "reminder",
		} as unknown as BackgroundTurn;
		const outcome = await routing.background(old);
		expect(outcome).toMatchObject({ status: "skipped" });
		expect(outcome.status === "skipped" && outcome.reason).toContain(
			"author.principalId",
		);
		const untiered = await routing.background({
			...turn({ principalId: "p_ada", id: "p_ada", name: "Ada" }, "owner"),
			tier: undefined as unknown as Tier,
		});
		expect(untiered.status).toBe("skipped");
		expect(ran).toEqual([]);
	});

	test("the speaker a caller puts on the turn is replaced by the one the router checked", async () => {
		const ran: (Speaker | undefined)[] = [];
		const routing = routerWith(ran);
		await routing.background({
			...turn({ principalId: "p_kai", id: "p_kai", name: "Kai" }, "member"),
			speaker: { id: "x", name: "x", tier: "owner", principalId: "p_ada" },
		});
		expect(ran).toEqual([
			{ id: "p_kai", name: "Kai", tier: "member", principalId: "p_kai" },
		]);
	});

	test("only the host itself runs a turn as the system principal, at the tier its starter gives", async () => {
		const ran: (Speaker | undefined)[] = [];
		const routing = routerWith(ran);
		const forged = await routing.background(
			turn(
				{ principalId: SYSTEM_PRINCIPAL, id: "assistant", name: "Zed" },
				"owner",
			),
		);
		expect(forged.status).toBe("skipped");
		expect(forged.status === "skipped" && forged.reason).toContain(
			"only the host itself",
		);
		expect(ran).toEqual([]);
		const report = systemTurn({
			channel: "fake:1",
			target: "main",
			author: { id: "assistant", name: "Zed" },
			tier: "owner",
			turnId: "error-1",
			text: "a logged error",
			report: true,
		});
		expect(report.author.principalId).toBe(SYSTEM_PRINCIPAL);
		expect(await routing.background(report)).toEqual({ status: "ran" });
		// A copy of the host's turn is no longer the host's.
		expect((await routing.background({ ...report })).status).toBe("skipped");
		expect(ran).toEqual([
			{
				id: SYSTEM_PRINCIPAL,
				name: "Zed",
				tier: "owner",
				principalId: SYSTEM_PRINCIPAL,
			},
		]);
	});

	test("without an identity service, a person's turn is skipped and the host's own still runs", async () => {
		const ran: (Speaker | undefined)[] = [];
		const routing = routerWith(ran, { principals: false });
		const outcome = await routing.background(
			turn({ principalId: "p_ada", id: "p_ada", name: "Ada" }, "owner"),
		);
		expect(outcome.status).toBe("skipped");
		const report = systemTurn({
			channel: "fake:1",
			target: "main",
			author: { id: "assistant", name: "Zed" },
			tier: "owner",
			turnId: "error-2",
			text: "a logged error",
		});
		expect(await routing.background(report)).toEqual({ status: "ran" });
		expect(ran.map((speaker) => speaker?.principalId)).toEqual([
			SYSTEM_PRINCIPAL,
		]);
	});

	test("a failure to read whom the turn runs as fails the turn instead of skipping it", async () => {
		const ran: (Speaker | undefined)[] = [];
		const routing = new ChannelRouter({
			claims: [recordingClaim(ran)],
			targets: (name) => ({ name, label: () => name }),
			queue: new ChannelQueue(),
			logger: silentLogger(),
			principals: {
				speakerFor: async () => {
					throw new Error("database down");
				},
			},
		});
		expect(
			await routing.background(
				turn({ principalId: "p_ada", id: "p_ada", name: "Ada" }, "owner"),
			),
		).toEqual({ status: "failed", error: "Error: database down" });
		expect(ran).toEqual([]);
	});
});
