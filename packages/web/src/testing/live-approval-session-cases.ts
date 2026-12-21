import { expect, jest, test } from "bun:test";
import type { ChannelKey, RouteSocket } from "pi-roundtable";
import { partial, silentLogger } from "pi-roundtable/testing";
import { APP_PROTOCOL, type ServerFrame } from "../api-types.ts";
import { OwnerDesk } from "../app/desk.ts";
import { SocketRoute, type SocketRouteOptions } from "../app/socket.ts";
import { type AppSocket, Sockets } from "../app/sockets.ts";
import type { Authenticator } from "../auth/authenticator.ts";
import { Gate } from "../gate.ts";
import type { Visitor } from "../visitors.ts";
import { WebAppRegistry } from "../web-app.ts";

const HOUR = 3_600_000;
interface Login {
	auth: Authenticator;
	cookie: string;
	origin: string;
	path: string;
	idle: number;
	at(elapsed: number): void;
	logout(): Promise<void>;
	replace(): Promise<void>;
}

type SignIn = (
	reauthHours: number | undefined,
	beforeIdentity: (visitor: Visitor) => Promise<void>,
	daysAfterRestart?: number,
) => Promise<Login>;

/** Drive the actual upgrade, rechecks and native approval; only the transport is in memory. */
async function open(login: Login) {
	const { auth: authenticator, cookie, origin, path } = login;
	const logger = silentLogger();
	const registry = new WebAppRegistry("app");
	registry.setAccess({ read: async () => false, readNow: () => false });
	const gate = new Gate({ registry });
	const sockets = new Sockets(logger);
	const desk = new OwnerDesk({
		liveApprovals: { registry, gate, authenticator },
		broadcast: (frame) => sockets.deliver(frame, { owners: true }),
		graceMs: 60_000,
		namesOf: async (ids) => [...ids],
		resume: () => {},
		logger,
	});
	const route = new SocketRoute({
		origin,
		path,
		authenticator,
		registry,
		gate,
		sockets,
		desk,
		surface: partial<SocketRouteOptions["surface"]>({}),
		rooms: partial<SocketRouteOptions["rooms"]>({}),
		uploads: partial<SocketRouteOptions["uploads"]>({ maxBytes: 1 }),
		blockAnswers: partial<SocketRouteOptions["blockAnswers"]>({}),
		conversations: partial<SocketRouteOptions["conversations"]>({}),
		audienceOf: () => ({ owners: true }),
		logger,
	}).route();
	const accepted = await route.accept(
		new Request(`${origin}${path}`, {
			headers: { cookie, origin, "sec-websocket-protocol": APP_PROTOCOL },
		}),
	);
	if (accepted instanceof Response) throw new Error("upgrade refused");
	const { data } = accepted;
	const ready = Promise.withResolvers<void>();
	const sent: ServerFrame[] = [];
	const closed: number[] = [];
	const socket: RouteSocket<AppSocket> = {
		data,
		send: (message) => {
			const frame: ServerFrame = JSON.parse(String(message));
			sent.push(frame);
			if (frame.type === "ready") ready.resolve();
			return "sent";
		},
		close: (code) => {
			closed.push(code ?? 1000);
			route.close?.(socket, code ?? 1000, "");
			ready.reject(new Error("socket closed before ready"));
		},
	};
	route.open?.(socket);
	await ready.promise;
	const prompts = desk.prompts(
		"app:agent.guide" as ChannelKey,
		{
			principalId: data.principal.id,
			speakerId: data.speakerId,
			tier: data.tier,
			escalate: "none",
		},
		{ source: "Guide", requester: "Ada", current: () => true },
	);
	return {
		sent,
		closed,
		confirm() {
			const result = prompts.confirm("Send?", "Note");
			const frame = sent.at(-1);
			if (frame?.type !== "prompt") throw new Error("card not sent");
			const prompt = frame.prompt.id;
			expect(desk.liveApprovals?.native(prompt, true)).toBeDefined();
			const press = () =>
				route.message(
					socket,
					JSON.stringify({ type: "approval", prompt, approved: true }),
				);
			return { prompt, press, result, room: () => desk.roomOf(prompt) };
		},
		check: () => authenticator.recheck(data),
		visit: async () => {
			const visit = await authenticator.authenticate(
				new Request(`${origin}/console/api/session`, { headers: { cookie } }),
			);
			expect("session" in visit && visit.session === data.session).toBe(true);
		},
		close() {
			socket.close();
			desk.stop();
			expect(sockets.size).toBe(0);
			expect(data.recheck).toBeUndefined();
			expect(data.expiry).toBeUndefined();
		},
	};
}

export function liveApprovalSessionCases(signIn: SignIn) {
	test("live approval: a visit renewed the login before the original socket deadline", async () => {
		let untilJump = 0;
		let jumpTo = 0;
		const login = await signIn(undefined, async () => {
			if (untilJump > 0 && --untilJump === 0) login.at(jumpTo);
		});
		jest.useFakeTimers();
		try {
			const connection = await open(login);
			try {
				login.at(HOUR);
				await connection.visit();
				// Cross the old deadline before the press, then at different identity
				// reads within a press. Every instant is inside the same renewed login.
				let seed = 366;
				for (let round = 0; round < 12; round++) {
					login.at(login.idle - 1);
					const card = connection.confirm();
					seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
					untilJump = round === 0 ? 0 : seed % 5;
					jumpTo = login.idle + (round === 0 ? 0 : seed % HOUR);
					if (!untilJump) {
						login.at(jumpTo);
						expect(await connection.check()).toHaveProperty("visitor");
					}
					await card.press();
					expect(connection.sent.at(-1)).toMatchObject({
						type: "prompt_closed",
						prompt: card.prompt,
						outcome: "approved",
					});
					expect(untilJump).toBe(0);
					expect(await card.result).toBe("approved");
				}
				// Neither the socket nor its answer counts as another visit.
				login.at(login.idle + HOUR);
				expect(await connection.check()).toMatchObject({ status: 401 });
			} finally {
				connection.close();
			}
			expect(jest.getTimerCount()).toBe(0);
		} finally {
			jest.useRealTimers();
		}
	});

	for (const loss of [
		"logout",
		"replacement",
		"principal",
		"speaker",
		"idle expiry",
		"shorter idle policy",
		"reauth",
	]) {
		test(`live approval: ${loss} during the last identity lookup still vetoes a press`, async () => {
			let remaining = 0;
			const login = await signIn(
				loss === "reauth" ? 12 : undefined,
				async (visitor) => {
					if (remaining === 0 || --remaining !== 0) return;
					if (loss === "logout") await login.logout();
					else if (loss === "replacement") await login.replace();
					else if (loss === "principal") visitor.principal.id = "other";
					else if (loss === "speaker") visitor.speakerId = "token:other";
					else if (loss === "reauth") login.at(12 * HOUR + 1);
					else login.at(login.idle + HOUR);
				},
				loss === "shorter idle policy" ? 1 : undefined,
			);
			const connection = await open(login);
			try {
				login.at(HOUR);
				await connection.visit();
				if (loss === "reauth") login.at(12 * HOUR);
				else if (loss === "shorter idle policy")
					login.at(login.idle + HOUR - 1);
				else login.at(login.idle - 1);
				const card = connection.confirm();
				const before = [...connection.sent];
				// The socket rechecks once, then the live guard checks three times.
				remaining = 4;
				await card.press();
				expect(remaining).toBe(0);
				if (loss === "shorter idle policy")
					expect(await connection.check()).toMatchObject({ status: 401 });
				if (loss === "principal") {
					// A terminal socket must not even receive a refusal for the old prompt.
					expect(connection.closed).toEqual([4401]);
					expect(connection.sent).toEqual(before);
					expect(card.room()).toBe("app:agent.guide");
				} else {
					expect(connection.sent.at(-1)).toMatchObject({
						type: "refused",
						prompt: card.prompt,
					});
				}
				expect(connection.sent.some((f) => f.type === "prompt_closed")).toBe(
					false,
				);
				if (loss === "logout" || loss === "replacement")
					expect(await connection.check()).toMatchObject({ status: 401 });
			} finally {
				connection.close();
			}
		});
	}
}
