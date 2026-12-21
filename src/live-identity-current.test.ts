import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { OwnerDesk } from "../packages/web/src/app/desk.ts";
import { answerCard } from "../packages/web/src/app/socket-cards.ts";
import { createAuthenticator } from "../packages/web/src/auth/authenticator.ts";
import { Gate } from "../packages/web/src/gate.ts";
import { HostAccess } from "../packages/web/src/host/access.ts";
import {
	accessVisitors,
	consoleVisitors,
} from "../packages/web/src/visitors.ts";
import { viewerOf, WebAppRegistry } from "../packages/web/src/web-app.ts";
import { runMigrations } from "./core/db/migrations.ts";
import { identityMigrations } from "./core/identity/identity-schema.ts";
import { PgIdentityService } from "./core/identity/identity-service.ts";
import { identityView } from "./core/identity/identity-view.ts";
import { PgPrincipalStore } from "./core/identity/principal-store.ts";
import { silentLogger } from "./core/kernel/log.ts";
import { describeDb } from "./core/testing/database.ts";
import {
	type ScratchDatabase,
	scratchDatabase,
} from "./core/testing/fixture-database.ts";

const actor = {
	provider: "oidc:issuer",
	subject: "account:7",
	name: "Ada",
	roles: ["app:role:read"],
};
const otherLogin = { provider: "oidc:other", subject: actor.subject };
const room = "app:board.private";
const logger = silentLogger();
let db: ScratchDatabase;
let host: PgIdentityService;

async function card(port: "service" | "plugin", mode: "console" | "access") {
	const identity = port === "service" ? host : identityView(host);
	const identify =
		mode === "console"
			? consoleVisitors(identity, { logger })
			: accessVisitors(identity, { logger, surface: "app" });
	let lookups = 0;
	const authenticator = createAuthenticator({
		identify: (facts) => {
			lookups++;
			return identify(facts);
		},
		auth: { mode: "verifier", verifier: () => ({ admitted: true, actor }) },
		origin: "https://board.example.test",
		mount: "/app",
		title: "Board",
		dataDir: tmpdir(),
		listener: { id: "board", address: undefined },
		logger,
	});
	const login = await authenticator.recheck({ actor });
	if ("refusal" in login) throw new Error(login.refusal);
	if (port === "plugin") {
		expect(Object.isFrozen(identity)).toBe(true);
		expect(Object.isFrozen(login.visitor.principal)).toBe(true);
		expect("store" in identity).toBe(false);
	}
	const who = { ...viewerOf(login.visitor), actor };
	const admission = { who, veto: () => false };
	const registry = new WebAppRegistry("app");
	registry.registerRoomKind({
		kind: "board",
		label: "Board",
		list: async () => undefined,
		access: async () => ({ read: true, act: true, send: [] }),
	});
	registry.setAccess(
		new HostAccess({ registry, sockets: { each: () => {} }, logger }),
	);
	const events: string[] = [];
	const desk = new OwnerDesk({
		liveApprovals: { registry, gate: new Gate({ registry }), authenticator },
		broadcast(frame) {
			if (frame.type === "prompt_closed") events.push(`frame:${frame.outcome}`);
		},
		closed(card) {
			events.push(`history:${card.outcome}`);
		},
		resume() {
			events.push("resumed");
		},
		namesOf: async (ids) => [...ids],
		graceMs: 60_000,
		logger,
	});
	const entered = Promise.withResolvers<"admitting">();
	const release = Promise.withResolvers<boolean>();
	let passes = 0;
	const result = desk
		.prompts(
			room,
			{ ...who, escalate: "owners" },
			{
				source: "Board",
				requester: "Ada",
				current: () => true,
			},
		)
		.confirm(
			"Send?",
			"Send a note",
			undefined,
			"owner",
			{ late: () => "report" },
			undefined,
			{
				admitNow: async () => {
					if (++passes !== 2) return true;
					entered.resolve("admitting");
					return release.promise;
				},
				approvedBy: (by) => events.push(`by:${by.speakerId}`),
				approvedPrompt: (ref) => events.push(`prompt:${ref}`),
			},
		)
		.then((outcome) => events.push(`turn:${outcome}`));
	return {
		admission,
		desk,
		registry,
		events,
		result,
		entered,
		release,
		lookups: () => lookups,
	};
}

const changes = [
	"disable",
	"demote",
	"unlink",
	"unchanged",
	"unrelated",
] as const;
async function duringAdmission(change: (typeof changes)[number]) {
	const { store } = host;
	switch (change) {
		case "disable":
			await store.disable("ada");
			return () => store.enable("ada");
		case "demote":
			expect(await store.revoke("ada", "owner", "cli")).toBe(true);
			return () => store.grant("ada", "owner", "cli");
		case "unlink":
			expect(await store.unlink(actor.provider, actor.subject, "cli")).toBe(
				true,
			);
			return () => store.link("ada", actor, "cli");
		case "unrelated":
			await store.disable("bea");
			expect(await store.revoke("bea", "owner")).toBe(true);
			expect(await store.unlink(otherLogin.provider, otherLogin.subject)).toBe(
				true,
			);
			// Neither losing a lower role nor a write that removes nothing costs Ada her login.
			expect(await store.revoke("ada", "member")).toBe(true);
			expect(await store.revoke("ada", "owner", "config")).toBe(false);
			expect(await store.unlink(actor.provider, actor.subject, "self")).toBe(
				false,
			);
			await store.touch("ada", "owner");
			return;
		case "unchanged":
			return;
	}
}

describeDb("a live press across a local identity write", () => {
	beforeAll(async () => {
		db = await scratchDatabase();
		await runMigrations(db.sql, [
			{ name: "identity", migrations: identityMigrations({ owners: [] }) },
		]);
	});
	afterAll(() => db.drop());
	beforeEach(async () => {
		await db.sql`TRUNCATE principal_roles, principal_identities, principals CASCADE`;
		host = new PgIdentityService(
			await PgPrincipalStore.attach(db.sql),
			{
				owners: [],
				provisioning: "linked",
				members: { everyone: ["app"] },
				backgroundStaleDays: 30,
			},
			{ logger },
		);
		const { store } = host;
		await store.create({ id: "ada", displayName: "Ada" });
		await store.create({ id: "bea", displayName: "Bea" });
		await store.link("ada", actor, "cli");
		await store.link("ada", otherLogin, "cli");
		await store.grant("ada", "member", "cli");
		await store.grant("ada", "owner", "cli");
		await store.grant("bea", "owner", "cli");
	});

	test("overlapping checks release only their own watches, even on a rejected admission", async () => {
		const open = host.watchRevocations.bind(host);
		const watches: ReturnType<typeof open>[] = [];
		host.watchRevocations = (...args) => {
			const watch = open(...args);
			watches.push(watch);
			return watch;
		};
		const closed = () => watches.map((watch) => watch.veto());
		const f = await card("plugin", "access");
		try {
			expect(closed()).toEqual([]);
			const source = f.desk.liveApprovals;
			if (!source) throw new Error("missing live approvals");
			const [original] = await source.list(f.admission);
			if (!original) throw new Error("missing card");
			const { ref, revision, generation } = original;
			const pending = source.decide(f.admission, {
				ref,
				revision,
				generation,
				choice: "approve",
				requestId: crypto.randomUUID(),
			});
			expect(await Promise.race([f.entered.promise, pending])).toBe(
				"admitting",
			);
			expect(await source.read(f.admission, ref)).toEqual(original);
			expect(closed()).toEqual([true, false, true]);
			f.release.reject(new Error("admission failed"));
			expect(await pending).toBeUndefined();
			expect(closed()).toEqual([true, true, true]);
			expect(f.events).toEqual([]);
		} finally {
			f.release.resolve(false);
			f.desk.stop();
			await f.result;
		}
	});

	test("a lasting role can be revoked without lowering the tier of this contact", async () => {
		await host.store.revoke("ada", "owner");
		const identify = accessVisitors(identityView(host), {
			logger,
			surface: "app",
		});
		const initial = await identify(actor);
		if ("refusal" in initial) throw new Error(initial.refusal);
		expect(initial.visitor.tier).toBe("member");
		const watch = initial.watchRevocations?.();
		if (!watch) throw new Error("no login watch");
		try {
			expect(await host.store.revoke("ada", "member")).toBe(true);
			expect(await identify(actor)).toMatchObject({
				visitor: { tier: "member" },
			});
			expect(watch.veto()).toBe(false);
			await host.store.disable("ada");
			await host.store.enable("ada");
			expect(watch.veto()).toBe(true);
		} finally {
			watch.close();
		}
	});

	for (const port of ["service", "plugin"] as const)
		for (const mode of ["console", "access"] as const)
			for (const entry of ["native", "projected"])
				for (const change of changes)
					test(`${port} ${mode} ${entry}: ${change} during last admission`, () =>
						checkPress(port, mode, entry, change));
});

async function checkPress(
	port: "service" | "plugin",
	mode: "console" | "access",
	entry: string,
	change: (typeof changes)[number],
) {
	const f = await card(port, mode);
	const { desk, admission, registry, events } = f;
	try {
		const source = desk.liveApprovals;
		if (!source) throw new Error("missing live approvals");
		const [original] = await source.list(admission);
		if (!original) throw new Error("missing card");
		const { ref, generation, revision } = original;
		const command = {
			ref,
			generation,
			revision,
			choice: "approve" as const,
			requestId: crypto.randomUUID(),
		};
		const press = () =>
			entry === "native"
				? answerCard(
						{ desk, registry },
						admission.who,
						{ type: "approval", prompt: ref, approved: true },
						admission,
					)
				: source.decide(admission, command);
		const pending = press();
		expect(await Promise.race([f.entered.promise, pending])).toBe("admitting");
		const checks = f.lookups();
		const restore = await duringAdmission(change);
		// No second frame, room signal, gate change, list or login refresh.
		f.release.resolve(true);
		let reply = await pending;
		expect(f.lookups()).toBe(checks);
		if (restore) {
			expect({ reply, events, open: desk.roomOf(ref) }).toEqual({
				reply: entry === "native" ? "unknown_prompt" : undefined,
				events: [],
				open: room,
			});
			await restore();
			expect(await source.read(admission, ref)).toEqual(original);
			reply = await press();
		}
		if (entry === "native") expect(reply).toBeUndefined();
		else
			expect(reply).toMatchObject({
				outcome: "approved",
				requestId: command.requestId,
			});
		await f.result;
		expect(await source.decide(admission, command)).toMatchObject({
			outcome: "approved",
			generation,
		});
		expect(events).toEqual([
			"history:approved",
			"frame:approved",
			`by:${admission.who.speakerId}`,
			`prompt:${ref}`,
			"turn:approved",
		]);
	} finally {
		f.release.resolve(false);
		desk.stop();
		await f.result;
	}
}
