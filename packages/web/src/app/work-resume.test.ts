import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AGENTS,
	agentRoomKey,
	channelKey,
	groupRoomKey,
	SCHEDULES,
	type TurnRequest,
	taskLedger,
} from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import {
	type ArchivedSegment,
	MAX_MESSAGE_CHARS,
	START_OVER_TEXT,
	type WorkMessagesView,
	type WorkSourcesView,
} from "../api-types.ts";
import { admitAs, refuse, WEB_APP, webConsole } from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { Client, ORIGIN, ofType, rest } from "../testing/e-host.ts";
import { RoomLog } from "./room-log.ts";
import { WebThreads } from "./threads.ts";

const teamId = crypto.randomUUID();
const suffix = teamId.slice(0, 8);
const surface = `work-${suffix}`;
const main = `lead-${suffix}`;
const peer = `peer-${suffix}`;
const group = `pair-${suffix}`;
const room = agentRoomKey(surface, main);
const pair = groupRoomKey(surface, group);
const principal = (who: string) => `resume-${suffix}-${who}`;
const owner = principal("owner");
const headers = { "x-task-principal": encodeURIComponent(owner) };
const path = (key: string) => `tasks/sources/${encodeURIComponent(key)}`;
const secret = "this text must not escape";

async function boot(enabled: boolean) {
	const dataDir = mkdtempSync(join(tmpdir(), "work-resume-"));
	const socket = join(dataDir, "web.sock");
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	const controls: {
		gate?: boolean;
		hide?: boolean;
		as?: string;
		hold?: () => Promise<void>;
		running?: () => Promise<void>;
	} = {};
	const turns: TurnRequest[] = [];
	const steered: string[] = [];
	const observed: string[] = [];
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: teamId },
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: ["owner", "other"].map((name) => ({
					name,
					principal: principal(name),
					identities: [`work:${principal(name)}`],
				})),
				admins: { identities: [`work:${principal("admin")}`] },
			},
			agents: [main, peer].map((name) => ({
				name,
				displayName: name,
				prompt: "Instructions",
			})),
			coordinator: main,
		},
		runtime: {
			async runTurn(request) {
				turns.push(request);
				await controls.running?.();
				return { ok: true, text: "reply" };
			},
			async steer(_channel, text) {
				steered.push(text);
				return true;
			},
			async heldActions() {
				await controls.hold?.();
				return undefined;
			},
			stop: () => false,
			startFresh: async () => undefined,
			deleteConversation: async () => undefined,
			pendingConfirmation: () => undefined,
			recentTranscript: async () => [],
		},
		plugins: [
			taskLedger(),
			webConsole({
				dataDir,
				assetDir: dataDir,
				origin: ORIGIN,
				surface,
				admission: "access",
				panes: {
					owner: ["rooms", "schedules", "profile"],
					member: ["profile"],
				},
				appearance: { openCoordinator: enabled },
				exclude: (id) => id === room && !!controls.hide,
				verifier(request) {
					const name = controls.as ?? request.headers.get("x-actor");
					return name
						? admitAs({ provider: "work", subject: principal(name), name })
						: refuse("signed out");
				},
			}),
			{
				name: "resume-probe",
				requires: [WEB_APP],
				setup({ services, observe }) {
					observe({ surface }, (message) => {
						observed.push(message.text);
					});
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async () => !controls.gate,
					});
					return {};
				},
			},
		],
	});
	const { services, queue } = host.context;
	const sql = host.context.database();
	const { team, directory } = services.get(AGENTS);
	await until(async () => directory.agent(peer)?.character);
	return {
		socket,
		controls,
		turns,
		observed,
		steered,
		sql,
		queue,
		team,
		log: new RoomLog(sql),
		threads: new WebThreads(sql),
		schedules: services.get(SCHEDULES),
		async stop() {
			await host.stop();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
}

async function denied(response: Response) {
	expect([400, 401, 403, 404]).toContain(response.status);
	expect(response.headers.get("cache-control")).toContain("no-store");
	expect(await response.text()).not.toContain(secret);
}

function input({ generation, segment }: ArchivedSegment, text = secret) {
	return { generation, segment, text };
}

describeDb("resume an exact owner work source", () => {
	let app: Awaited<ReturnType<typeof boot>>;
	const createGroup = () =>
		app.team.createGroup({
			name: group,
			displayName: "Same group",
			members: [main, peer],
		});
	function send(
		source: ArchivedSegment,
		text = secret,
		init: RequestInit & { who?: string } = {},
	) {
		return rest(app, `${path(source.room)}/resume`, {
			method: "POST",
			headers,
			body: JSON.stringify(input(source, text)),
			...init,
		});
	}
	async function page({ room, generation, segment }: ArchivedSegment) {
		const response = await rest(
			app,
			`${path(room)}?generation=${generation}&segment=${segment}`,
			{ headers },
		);
		expect(response.status).toBe(200);
		return (await response.json()) as WorkMessagesView;
	}
	async function source(channel = room) {
		// Use the database clock so that the first message is after even a freshly created group.
		await app.sql`INSERT INTO web_room_messages (room,kind,author_name,text) VALUES (${channel},'agent','Guide','seed')`;
		const response = await rest(app, "tasks/sources", { headers });
		expect(response.status).toBe(200);
		const { entries } = (await response.json()) as WorkSourcesView;
		const found = entries.find((s) => s.room === channel && s.current);
		if (!found) throw new Error(`no current work in ${channel}`);
		return {
			room: found.room,
			generation: found.generation,
			segment: found.segment,
		};
	}
	const restart = async () => {
		const response = await rest(
			app,
			`rooms/${encodeURIComponent(room)}/start-over`,
			{ method: "POST" },
		);
		expect(response.status).toBe(200);
	};
	const quiet = (key = room) =>
		until(async () => app.queue.size(key) === 0 || undefined);
	async function noDelivery() {
		await Promise.all([quiet(), quiet(pair)]);
		expect(
			await app.sql`SELECT room,text FROM web_room_messages WHERE starts_with(room,${`${surface}:`}) AND text=${secret}`,
		).toHaveLength(0);
		expect(app.turns.map((t) => t.text).join("\n")).not.toContain(secret);
		expect(app.observed).not.toContain(secret);
		expect(app.steered).toEqual([]);
	}
	beforeAll(async () => {
		app = await boot(false);
		try {
			await denied(
				await send({ room, generation: "a".repeat(64), segment: 1 }),
			);
		} finally {
			await app.stop();
		}
		app = await boot(true);
	}, 30000);
	afterAll(async () => app?.stop());

	test("a stale tab's scoped send cannot degrade to a plain room send after another tab starts over", async () => {
		const prior = await source();
		const tab = await Client.open(app, "owner");
		if (!tab) throw new Error("owner socket refused");
		try {
			await tab.take(ofType("ready"));
			await restart();
			tab.send({ type: "send", id: "stale", ...prior, text: "prior draft" });
			const receipt = await tab.take(
				(f) => f.type === "accepted" || f.type === "refused",
			);
			if (receipt.type === "accepted")
				await tab.take(
					(f) => f.type === "message" && f.message.text === "reply",
				);
			const fresh = await app.log.page(room, undefined, 10);
			expect({
				receipt: receipt.type,
				texts: fresh.messages.map((m) => m.text),
				delivered: app.turns.map((t) => t.text),
			}).toEqual({
				receipt: "refused",
				texts: [START_OVER_TEXT],
				delivered: [],
			});
			tab.send({ type: "send", id: "plain", room, text: "room message" });
			await tab.take(ofType("accepted"));
			await tab.take((f) => f.type === "message" && f.message.text === "reply");
			expect(app.turns.at(-1)?.text).toBe("room message");
		} finally {
			tab.close();
		}
	});

	test("rejects the previous segment even with a trailing empty segment, a new report or forged flags", async () => {
		const prior = await source();
		await restart();
		await denied(await send(prior));
		expect(
			(await app.log.page(room, undefined, 5)).messages.map((m) => m.text),
		).toEqual([START_OVER_TEXT]);
		const now = await source();
		await denied(await send(prior));
		await denied(await send({ ...now, room: pair }));
		const second = await app.log.append({
			room,
			kind: "owner",
			author: "Owner",
			text: START_OVER_TEXT,
		});
		await denied(await send({ ...now, segment: second.id }));
		for (const body of [
			{ ...input(prior), readOnly: false, current: true },
			{ ...input(now), room: pair },
			{ ...input(now), uploads: ["anything"] },
			{ ...input(now), segment: 0 },
			{ ...input(now), generation: undefined },
			input(now, "\n"),
			input(now, "\0"),
			input(now, "x".repeat(MAX_MESSAGE_CHARS + 1)),
		])
			await denied(await send(now, secret, { body: JSON.stringify(body) }));
		await noDelivery();
	});

	test("pins the owner, credential, host exclusion and writable room; even an open thread is read only", async () => {
		const now = await source();
		for (const who of ["", "admin", "other"])
			await denied(await send(now, secret, { who }));
		await denied(await send(now, secret, { headers: {} }));
		const thread = await app.threads.open(room, "Dispatch");
		const discussion = await source(channelKey(surface, thread.id));
		expect((await page(discussion)).readOnly).toBe(true);
		await denied(await send(discussion));
		await app.threads.close(thread.id);
		await app.threads.dismiss(thread.id);
		await denied(await send(discussion));
		const old = await source(agentRoomKey(surface, peer));
		await app.team.archive(undefined, peer);
		try {
			await denied(await send(old));
		} finally {
			await app.team.restore(peer);
		}
		await noDelivery();
	});

	// A real channel queue barrier, not a timer. An early refusal is not evidence of revalidation.
	async function pending(request: Promise<Response>, waiting: () => boolean) {
		let settled = false;
		void request.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);
		await until(async () => settled || waiting() || undefined);
		expect(settled).toBe(false);
	}

	test("queues behind a restart, without steering, saving, or running stale input", async () => {
		const prior = await source();
		const release = Promise.withResolvers<void>();
		const blocker = app.queue.run(room, () => release.promise);
		const restarting = restart();
		await until(async () => app.queue.size(room) === 2 || undefined);
		const request = send(prior);
		try {
			await pending(request, () => app.queue.size(room) === 3);
			expect((await page(prior)).messages.some((m) => m.text === secret)).toBe(
				false,
			);
		} finally {
			release.resolve();
			await Promise.all([blocker, restarting]);
		}
		await denied(await request);
		await noDelivery();
	});

	for (const action of [
		"revoke",
		"change actor",
		"sign out",
		"gate",
		"exclude",
		"disconnect",
	]) {
		test(`checks again on delivery after ${action} while queued`, async () => {
			const current = await source();
			const release = Promise.withResolvers<void>();
			const blocker = app.queue.run(room, () => release.promise);
			const abort = new AbortController();
			const request = send(current, secret, { signal: abort.signal });
			try {
				await pending(request, () => app.queue.size(room) === 2);
				if (action === "revoke")
					await app.sql`DELETE FROM principal_roles WHERE principal_id=${owner} AND role='owner'`;
				if (action === "change actor") app.controls.as = "other";
				if (action === "sign out") app.controls.as = "";
				if (action === "gate") app.controls.gate = true;
				if (action === "exclude") app.controls.hide = true;
				if (action === "disconnect") {
					abort.abort();
					await expect(request).rejects.toMatchObject({ name: "AbortError" });
					// Round-trip a separate request before opening the queue.
					await page(current);
				}
				release.resolve();
				if (action !== "disconnect") await denied(await request);
				await noDelivery();
			} finally {
				release.resolve();
				await blocker;
				delete app.controls.as;
				delete app.controls.gate;
				delete app.controls.hide;
				if (action === "revoke")
					await app.sql`INSERT INTO principal_roles(principal_id,role,source) VALUES (${owner},'owner','config') ON CONFLICT DO NOTHING`;
			}
		});
	}

	test("a grant lost during the held-action lookup prevents publication and dispatch", async () => {
		const current = await source();
		const release = Promise.withResolvers<void>();
		let checking = false;
		app.controls.hold = () => {
			checking = true;
			return release.promise;
		};
		const request = send(current);
		try {
			await pending(request, () => checking);
			app.controls.gate = true;
			release.resolve();
			await denied(await request);
			await noDelivery();
		} finally {
			release.resolve();
			delete app.controls.hold;
			delete app.controls.gate;
		}
	});

	test("same-name group recreation cannot accept a queued draft, or a fresh segment with the old generation", async () => {
		await createGroup();
		const prior = await source(pair);
		const release = Promise.withResolvers<void>();
		const blocker = app.queue.run(pair, () => release.promise);
		const request = send(prior);
		try {
			await pending(request, () => app.queue.size(pair) === 2);
			await app.team.archive(undefined, group);
			await app.team.remove(group);
			await createGroup();
		} finally {
			release.resolve();
			await blocker;
		}
		await denied(await request);
		const replacement = await source(pair);
		expect(replacement.generation).not.toBe(prior.generation);
		await denied(await send({ ...replacement, generation: prior.generation }));
		await noDelivery();
		const text = `@${main} resume this group`;
		expect((await send(replacement, text)).status).toBe(200);
		await quiet(pair);
		expect(app.turns.at(-1)?.channel).toBe(pair);
		expect(app.turns.at(-1)?.text).toContain(text);
		expect((await page(replacement)).messages.map((m) => m.text)).toEqual([
			"seed",
			text,
			"reply",
		]);
	});

	test("resumes only this segment once with two schedules intact; acceptance does not wait for the reply", async () => {
		const old = await source();
		const before = await page(old);
		await restart();
		const current = await source();
		for (const title of ["First", "Second"])
			await app.schedules.create({
				title,
				channel: room,
				target: main,
				prompt: "report",
				precheckTools: [],
				recurrence: { kind: "weekly", weekdays: ["mon"], time: "09:00" },
				nextRun: new Date("2099-07-01T09:00:00Z"),
				createdById: owner,
				createdByName: "Owner",
				createdTier: "owner",
			});
		const schedules = await app.schedules.all();
		expect((await page(current)).schedules).toHaveLength(2);
		const release = Promise.withResolvers<void>();
		app.controls.running = () => release.promise;
		const text = "continue work";
		const first = app.turns.length;
		try {
			const receipt = await send(current, ` ${text} `);
			expect(receipt.status).toBe(200);
			expect(receipt.headers.get("cache-control")).toContain("no-store");
			const saved = (await page(current)).messages.at(-1);
			expect(saved).toMatchObject({ text, kind: "owner", principalId: owner });
			expect(await receipt.json()).toEqual({ ...current, message: saved?.id });
		} finally {
			release.resolve();
			delete app.controls.running;
		}
		await quiet();
		expect(app.turns.slice(first)).toMatchObject([
			{
				channel: room,
				text,
				speaker: { tier: "owner", principalId: owner },
				agent: { name: main, session: room },
			},
		]);
		expect(app.observed.filter((s) => s === text)).toHaveLength(1);
		expect((await page(current)).messages.map((m) => m.text)).toEqual([
			"seed",
			text,
			"reply",
		]);
		expect((await page(old)).messages).toEqual(before.messages);
		expect(await app.schedules.all()).toEqual(schedules);
		await noDelivery();
	});
});
