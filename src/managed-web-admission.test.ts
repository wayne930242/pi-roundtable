import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import type { LiveAdmission } from "../packages/web/src/app/live-approval-access.ts";
import { registerWebAdmissions } from "../packages/web/src/app/managed-admission.ts";
import { createAuthenticator } from "../packages/web/src/auth/authenticator.ts";
import { OidcLogin } from "../packages/web/src/auth/oidc.ts";
import { WebSessions } from "../packages/web/src/auth/sessions.ts";
import { Gate } from "../packages/web/src/gate.ts";
import { checkAuth } from "../packages/web/src/options-auth.ts";
import {
	accessVisitors,
	type LoginWatch,
} from "../packages/web/src/visitors.ts";
import { viewerOf, WebAppRegistry } from "../packages/web/src/web-app.ts";
import { runMigrations } from "./core/db/migrations.ts";
import { identityMigrations } from "./core/identity/identity-schema.ts";
import { PgIdentityService } from "./core/identity/identity-service.ts";
import { identityView } from "./core/identity/identity-view.ts";
import { PgPrincipalStore } from "./core/identity/principal-store.ts";
import { silentLogger } from "./core/kernel/log.ts";
import type { ManagedAdmission } from "./core/plugin-api/managed-approvals.ts";
import { describeDb } from "./core/testing/database.ts";
import {
	managedFixture,
	press,
	requester,
	required,
	sam,
	stop,
} from "./core/testing/managed-fixture.ts";

const surface = "board";
const origin = "https://board.example.test";
const logger = silentLogger();
const actor = {
	provider: "oidc:issuer",
	subject: "account:7",
	name: "Sam",
	roles: ["board:role:read"],
};
const id = requester.principalId;

describeDb("managed Web login on the original channel queue", () => {
	const make = managedFixture();
	async function setup(customQueue = false) {
		const f = await make(true, customQueue);
		const { sql } = f;
		await runMigrations(sql, [
			{ name: "identity", migrations: identityMigrations({ owners: [] }) },
		]);
		await WebSessions.migration.up(sql);
		await sql`TRUNCATE principal_roles, principal_identities, principals CASCADE`;
		const host = new PgIdentityService(
			await PgPrincipalStore.attach(sql),
			{ owners: [], provisioning: "linked", backgroundStaleDays: 30 },
			{ logger },
		);
		const { store } = host;
		await store.create({ id, displayName: actor.name });
		await store.link(id, actor, "cli");
		await store.grant(id, "member", "cli");
		let now = Date.now();
		const sessions = new WebSessions(sql, { days: 1, now: () => now });
		const { token } = await sessions.create(actor, id);
		const renew = async () => {
			now += 3_600_001;
			expect(await sessions.touch(token)).toBeDefined();
			now += 86_400_000 - 3_600_001;
		};
		const registry = new WebAppRegistry(surface);
		const gate = new Gate({ registry });
		const state = { allowed: true, veto: false, gates: 0, watches: 0 };
		registry.registerStep({
			id: "access",
			label: "Access",
			required: true,
			open: { page: "access" },
			done: async () => state.allowed,
		});
		const released = Promise.withResolvers<void>();
		const subscribe = gate.onChanged.bind(gate);
		gate.onChanged = (listener) => {
			const off = subscribe(listener);
			state.gates++;
			return () => {
				state.gates--;
				off();
				if (!state.gates) released.resolve();
			};
		};
		const track = (watch: LoginWatch) => {
			state.watches++;
			return {
				veto: watch.veto,
				close() {
					state.watches--;
					watch.close();
				},
			};
		};
		const open = host.watchRevocations.bind(host);
		host.watchRevocations = (...args) => track(open(...args));
		const watch = sessions.watch.bind(sessions);
		sessions.watch = (...args) => track(watch(...args));
		const identity = identityView(host);
		const identify = accessVisitors(identity, { surface, logger });
		const settings = checkAuth({
			origin,
			auth: { mode: "oidc", issuer: origin, clientId: "local" },
		});
		if (settings.mode !== "oidc") throw new Error("missing session settings");
		const options = {
			origin,
			mount: "/board",
			title: "Board",
			logger,
			identify,
		};
		const login = new OidcLogin({
			...options,
			surface,
			settings,
			sessions,
			routing: "hash",
			key: Buffer.alloc(32),
			metadata: {
				authorizationEndpoint: origin,
				tokenEndpoint: origin,
				jwksUri: origin,
			},
		});
		const authenticator = createAuthenticator({
			...options,
			auth: settings,
			oidc: { login, sessions },
			dataDir: tmpdir(),
			listener: { id: "web", address: undefined },
		});
		const checked = await authenticator.authenticate(
			new Request(origin, {
				headers: { cookie: `__Secure-rt_session=${token}` },
			}),
		);
		if ("refusal" in checked) throw new Error(checked.refusal);
		const admission: LiveAdmission = {
			who: { ...viewerOf(checked.visitor), actor: checked.actor },
			session: checked.session,
			watchSession: checked.watchSession,
			veto: () => state.veto,
		};
		const service = f.service();
		const ports = {
			registry,
			identity,
			gate,
			authenticator,
			authMode: settings.mode,
		};
		const issue = registerWebAdmissions(service, ports);
		const card = required((await f.issue())[0]);
		const use = <T>(work: (proof: ManagedAdmission) => Promise<T>) =>
			issue(admission, async (proof) => {
				f.state.logins.set(proof, {
					...requester,
					id: checked.visitor.speakerId,
				});
				return work(proof);
			});
		const closed = () => expect([state.gates, state.watches]).toEqual([0, 0]);
		const changes = {
			disable: async () => {
				await store.disable(id);
				await store.enable(id);
			},
			demote: () => store.revoke(id, "member", "cli"),
			unlink: () => store.unlink(actor.provider, actor.subject, "cli"),
			signout: () => sessions.end(token),
			expire: () => {
				now += 86_400_001;
			},
			session: () => {
				admission.session = "other";
			},
			actor: () => {
				required(admission.who.actor).subject = "other";
			},
			roles: () => {
				required(admission.who.actor).roles = [];
			},
			gate: () => {
				state.allowed = false;
			},
			notice: () => gate.changed(id),
			veto: () => {
				state.veto = true;
			},
			remoteLogout: async () => {
				await sql`DELETE FROM web_sessions`;
			},
		};
		return {
			f,
			service,
			card,
			ports,
			use,
			admission,
			changes,
			closed,
			state,
			released: released.promise,
			renew,
		};
	}
	type Change = keyof Awaited<ReturnType<typeof setup>>["changes"];
	async function queued(change?: Change, late = false) {
		const { f, service, card, use, changes, closed, state } = await setup();
		const unblock = Promise.withResolvers<void>();
		const busy = f.queue.run(f.key, () => unblock.promise);
		let reached = false;
		const request = press(card);
		try {
			expect((await use((a) => service.decide(a, request)))?.phase).toBe(
				"queued",
			);
			expect([state.gates, state.watches]).toEqual([1, 2]);
			expect(f.effects).toHaveLength(0);
			if (change && late)
				f.state.before = async () => {
					reached = true;
					await changes[change]();
				};
			else if (change) await changes[change]();
			else
				expect((await use((a) => service.decide(a, request)))?.phase).toBe(
					"queued",
				);
		} finally {
			unblock.resolve();
			await busy;
			await f.drain();
		}
		expect(reached).toBe(late);
		expect(f.effects).toHaveLength(change ? 0 : 1);
		const status = required(await service.read(sam, card.ref));
		if (change) expect(["stale", "failed"]).toContain(status.phase);
		else expect(status.phase).toBe("succeeded");
		closed();
	}
	test("same authenticated login spends exactly once after the response", () =>
		queued());
	for (const change of [
		"disable",
		"demote",
		"unlink",
		"signout",
		"expire",
		"session",
		"actor",
		"roles",
		"gate",
		"notice",
		"veto",
		"remoteLogout",
	] as const) {
		test(`${change} behind the queue barrier`, () => queued(change));
		test(`${change} at the final tool hook`, () => queued(change, true));
	}
	test("copies and another issuer have no rights; Stop never implies decision access", async () => {
		const { f, card, service, use, ports, closed } = await setup();
		const peer = f.peer().service;
		registerWebAdmissions(peer, ports);
		const control = await use(async (proof) => {
			expect(Object.isFrozen(proof)).toBe(true);
			expect(proof.surface).toBe(surface);
			expect(await service.read(proof, card.ref)).toBeDefined();
			const copy = Object.freeze({ ...proof });
			f.state.logins.set(copy, required(f.state.logins.get(proof)));
			expect(await service.decide(copy, press(card))).toBeUndefined();
			expect(await peer.read(proof, card.ref)).toBeUndefined();
			f.state.canStop = false;
			expect(await service.control(proof, card)).toBeUndefined();
			expect(await service.stop(proof, stop(card))).toBeUndefined();
			f.state.canDecide = false;
			f.state.canStop = true;
			expect(await service.list(proof)).toEqual([]);
			expect(await service.read(proof, card.ref)).toBeUndefined();
			expect(
				await service.decide(proof, press(card, "decline")),
			).toBeUndefined();
			expect(await service.control(proof, card)).toEqual({
				target: required(card.target),
			});
			return service.stop(proof, stop(card));
		});
		expect(control?.phase).toBe("cancelled");
		closed();
	});
	test("a visit already extended this same login before the old socket deadline", async () => {
		const { renew, service, card, use, closed } = await setup();
		await renew();
		expect((await use((a) => service.read(a, card.ref)))?.phase).toBe("open");
		closed();
	});
	test("an OIDC identity without its session does not become an actor-only login", async () => {
		const { use, admission, closed } = await setup();
		admission.session = undefined;
		admission.watchSession = undefined;
		expect(await use(async () => true)).toBeUndefined();
		closed();
	});
	for (const failure of ["queue rejection", "disposal"])
		test(`${failure} retires the retained session without dispatch`, async () => {
			const { f, card, service, use, closed, released } = await setup(true);
			const unblock = Promise.withResolvers<void>();
			f.state.enqueue = async () => {
				if (failure === "queue rejection") throw new Error("queue refused");
				await unblock.promise;
			};
			try {
				await use((a) => service.decide(a, press(card)));
				if (failure === "disposal") f.runtime().dispose();
				await released;
				closed();
				expect((await f.peer().service.read(sam, card.ref))?.phase).toBe(
					"stale",
				);
			} finally {
				unblock.resolve();
			}
			expect(f.effects).toHaveLength(0);
		});
	for (const loss of ["remoteLogout", "notice"] as const)
		test(`${loss} after dispatch claim cannot report success`, async () => {
			const { f, card, service, use, changes, closed } = await setup();
			let reached = false;
			f.state.check = async (event) => {
				if (event.kind !== "effect") return;
				reached = true;
				if (loss === "remoteLogout") await changes.remoteLogout();
				else
					f.state.named = async () => {
						changes.notice();
						return [id];
					};
			};
			await use((a) => service.decide(a, press(card)));
			await f.drain();
			expect(reached).toBe(true);
			expect(f.effects).toHaveLength(0);
			expect((await service.read(sam, card.ref))?.phase).toBe("failed");
			closed();
		});
	test("a decline and a failed request release their own watches", async () => {
		const { service, card, use, closed } = await setup();
		await expect(
			use(async () => {
				throw new Error("failed request");
			}),
		).rejects.toThrow("failed request");
		closed();
		expect(
			(await use((a) => service.decide(a, press(card, "decline"))))?.phase,
		).toBe("declined");
		closed();
	});
	test("exact Stop drops the queue hold without waiting for the blocked lane", async () => {
		const { f, service, card, use, closed } = await setup();
		const unblock = Promise.withResolvers<void>();
		const busy = f.queue.run(f.key, () => unblock.promise);
		try {
			expect((await use((a) => service.decide(a, press(card))))?.phase).toBe(
				"queued",
			);
			expect((await use((a) => service.stop(a, stop(card))))?.phase).toBe(
				"stopped",
			);
			closed();
		} finally {
			unblock.resolve();
			await busy;
			await f.drain();
		}
		expect(f.effects).toHaveLength(0);
	});
});
