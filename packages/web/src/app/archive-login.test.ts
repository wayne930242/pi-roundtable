import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, agentRoomKey } from "pi-roundtable";
import { describeDb, testHost } from "pi-roundtable/testing";
import { WebSessions } from "../auth/sessions.ts";
import {
	cloudflareAccess,
	cloudflareAccessIdentity,
	WEB_APP,
	type WebAuthOptions,
	webConsole,
} from "../index.ts";
import { until } from "../testing/app-fixture.ts";
import { ORIGIN, rest } from "../testing/e-host.ts";
import {
	ACCESS_PROVIDER,
	AUDIENCE,
	accessKeys,
	OWNER_EMAIL,
	TEAM,
} from "../testing/fixtures.ts";
import { RoomLog } from "./room-log.ts";

const path = "archive/history";
const text = "archived-private-text";

async function boot(auth: WebAuthOptions, subject: string) {
	const dataDir = mkdtempSync(join(tmpdir(), "archive-login-"));
	const socket = join(dataDir, "web.sock");
	writeFileSync(join(dataDir, "index.html"), "<html></html>");
	const owner = `reader-${subject}`;
	const name = `old-${subject.slice(0, 8)}`;
	const room = agentRoomKey("app", name);
	const controls: {
		party?: boolean;
		exclude?: boolean;
		onGate?: () => Promise<void>;
		selections?: number;
	} = {};
	const host = await testHost({
		discord: false,
		config: {
			dataDir,
			team: { id: crypto.randomUUID() },
			http: { publicUrl: ORIGIN, socketPath: socket },
			access: {
				owners: [
					{
						name: "Reader",
						principal: owner,
						identities: [cloudflareAccessIdentity(TEAM, subject)],
					},
				],
			},
			agents: ["guide", name].map((name) => ({
				name,
				displayName: name,
				prompt: "Guide",
			})),
			coordinator: "guide",
		},
		plugins: [
			webConsole({
				auth,
				dataDir,
				assetDir: dataDir,
				origin: ORIGIN,
				panes: ["rooms"],
				archivedHistoryOwnerId: owner,
				exclude: (key) => {
					if (key !== room) return false;
					if (controls.selections !== undefined) controls.selections++;
					return !!controls.exclude;
				},
				features: {
					party: {
						contains: (key) => !!controls.party && key === room,
						list: async () => [],
					},
				},
			}),
			{
				name: "archive-login-probe",
				requires: [WEB_APP],
				setup({ services }) {
					services.get(WEB_APP).registerStep({
						id: "ready",
						label: "Ready",
						required: true,
						open: { page: "ready" },
						done: async () => {
							await controls.onGate?.();
							return true;
						},
					});
					return {};
				},
			},
		],
	});
	const sql = host.context.database();
	const stop = async () => {
		await host.stop();
		rmSync(dataDir, { recursive: true, force: true });
	};
	try {
		const { team, directory } = host.context.services.get(AGENTS);
		await until(async () => directory.agent(name)?.character);
		await new RoomLog(sql).append({
			kind: "owner",
			principalId: owner,
			author: "Reader",
			room,
			text,
		});
		await team.archive(undefined, name);
		return {
			sql,
			owner,
			controls,
			stop,
			get: (headers: Record<string, string>, url = path) =>
				rest({ socket }, url, {
					headers: {
						...headers,
						"x-task-principal": encodeURIComponent(owner),
					},
				}),
		};
	} catch (error) {
		await stop();
		throw error;
	}
}

async function open(response: Response) {
	expect(response.status).toBe(200);
	const { entries } = (await response.json()) as {
		entries: { room: string; generation: string; segment: number }[];
	};
	expect(entries).toMatchObject([{ preview: text }]);
	const [entry] = entries;
	if (!entry) throw new Error("missing entry");
	return `${path}/${encodeURIComponent(entry.room)}?generation=${entry.generation}&segment=${entry.segment}`;
}

async function denied(response: Response) {
	expect([401, 403, 404]).toContain(response.status);
	expect(await response.text()).not.toContain(text);
}

describeDb("archive credentials", () => {
	test("Cloudflare Access verifies the signed assertion for both reads; exclusions still apply", async () => {
		const { keys, sign, strangerKey } = await accessKeys();
		const sub = crypto.randomUUID();
		const app = await boot(
			{
				mode: "verifier",
				verifier: cloudflareAccess({
					teamDomain: TEAM,
					audience: AUDIENCE,
					email: OWNER_EMAIL,
					keys,
				}),
			},
			sub,
		);
		try {
			const headers = { "cf-access-jwt-assertion": await sign({ sub }) };
			const page = await open(await app.get(headers));
			expect(await (await app.get(headers, page)).text()).toContain(text);
			await denied(
				await app.get(
					{ "cf-access-jwt-assertion": await sign({ sub }, strangerKey) },
					page,
				),
			);
			for (const option of ["party", "exclude"] as const) {
				app.controls[option] = true;
				expect(await (await app.get(headers)).json()).toEqual({
					entries: [],
					more: false,
				});
				await denied(await app.get(headers, page));
				delete app.controls[option];
			}
		} finally {
			await app.stop();
		}
	}, 20_000);

	test("OIDC requires the same live session, principal and actor through delivery", async () => {
		const issuer = `https://${TEAM}`;
		const discovery = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () =>
				Response.json({
					issuer,
					authorization_endpoint: `${issuer}/auth`,
					token_endpoint: `${issuer}/token`,
					jwks_uri: `${issuer}/keys`,
				}),
		});
		const subject = crypto.randomUUID();
		const app = await boot(
			{
				mode: "oidc",
				issuer,
				discoveryUrl: discovery.url.href,
				clientId: "archive",
			},
			subject,
		).finally(() => discovery.stop(true));
		try {
			const { sql, owner } = app;
			const actor = { provider: ACCESS_PROVIDER, subject, name: "Reader" };
			const sessions = new WebSessions(sql, { days: 1 });
			const make = async (principal = owner) => {
				const { token, session } = await sessions.create(actor, principal);
				return {
					token,
					id: Buffer.from(session.id, "hex"),
					headers: { cookie: `__Secure-rt_session=${token}` },
				};
			};
			const valid = await make();
			const page = await open(await app.get(valid.headers));
			expect(await (await app.get(valid.headers, page)).text()).toContain(text);
			await sessions.end(valid.token);
			const expired = await make();
			await sql`UPDATE web_sessions SET expires_at = now() - interval '1 hour' WHERE id_hash = ${expired.id}`;
			const mismatch = await make("another-principal");
			for (const url of [path, page]) {
				for (const { headers } of [valid, expired, mismatch])
					await denied(await app.get(headers, url));
				const changed = await make();
				// Only the delivery gate follows the second selection, even if the outer gate's memo expired.
				app.controls.selections = 0;
				app.controls.onGate = async () => {
					if (app.controls.selections === 2)
						await sql`UPDATE web_sessions SET actor = jsonb_set(actor, '{subject}', '"changed"') WHERE id_hash = ${changed.id}`;
				};
				await denied(await app.get(changed.headers, url));
				expect(app.controls.selections).toBe(2);
				delete app.controls.onGate;
				delete app.controls.selections;
			}
		} finally {
			await app.stop();
		}
	}, 20_000);
});
