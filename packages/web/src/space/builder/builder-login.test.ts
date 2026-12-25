import { afterAll, beforeAll, expect, test } from "bun:test";
import { describeDb } from "pi-roundtable/testing";
import { WebSessions } from "../../auth/sessions.ts";
import { until } from "../../testing/app-fixture.ts";
import {
	type BuilderHost,
	builderHost,
	heldRecords,
	onePageMore,
	seenOf,
	uuid,
} from "../../testing/builder-host.ts";
import { FakeModel } from "../../testing/fake-completions.ts";
import { ACCESS_PROVIDER, TEAM } from "../../testing/fixtures.ts";
import { OWNER } from "../../testing/space-host.ts";
import { seedSpace } from "../../testing/space-seed.ts";
import type { PlanState, PlanTurn, TalkAsked } from "../api-types.ts";
import { health } from "../example/health.ts";
import { BUILDER } from "./limits.ts";

describeDb("a run goes on under the session that asked for it", () => {
	const issuer = `https://${TEAM}`;
	const team = uuid();
	const model = new FakeModel();
	const { sweepMs } = BUILDER;
	let host: BuilderHost;
	async function start() {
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
		host = await builderHost(
			{
				team,
				oidc: {
					provider: ACCESS_PROVIDER,
					auth: {
						mode: "oidc",
						issuer,
						discoveryUrl: discovery.url.href,
						clientId: "spaces",
					},
				},
			},
			model,
		).finally(() => discovery.stop(true));
	}
	beforeAll(async () => {
		Object.assign(BUILDER, { sweepMs: 100 });
		await start();
	}, 30_000);
	afterAll(async () => {
		Object.assign(BUILDER, { sweepMs });
		await host?.stop();
	});

	/** A page of the owner's, signed in on its own. */
	async function signedIn() {
		const { token } = await new WebSessions(host.sql, { days: 1 }).create(
			{ provider: ACCESS_PROVIDER, subject: "owner", name: "Owner" },
			OWNER,
		);
		const headers = { cookie: `__Secure-rt_session=${token}` };
		const asked = async <T>(path: string, method = "GET", body?: object) => {
			const response = await host.request(path, method, body, "", headers);
			expect([path, response.status]).toEqual([path, 200]);
			return (await response.json()) as T;
		};
		return {
			ask: (text: string, space: string) =>
				asked<TalkAsked>("/talk", "POST", { requestId: uuid(), text, space }),
			build: async (id: string) =>
				asked<PlanTurn>(`/plans/${id}/build`, "POST", {
					requestId: uuid(),
					...seenOf(await asked<PlanTurn>(`/plans/${id}`)),
				}),
			settled: (id: string, state: PlanState) =>
				until(async () => {
					const now = await asked<PlanTurn>(`/plans/${id}`);
					return now.state === state ? now : undefined;
				}, 8000),
			signOut: () => new WebSessions(host.sql, { days: 1 }).end(token),
		};
	}
	const seeded = () =>
		seedSpace(host.sql, { team, owner: OWNER, defs: [health] });
	const live = async (space: string) => {
		const [row] =
			await host.sql`SELECT cur FROM web_spaces WHERE id = ${space}`;
		return row.cur;
	};

	test("also after the host has started again", async () => {
		const space = await seeded();
		const page = await signedIn();
		const { turn } = await page.ask("Weight", space);
		await model.next();
		await host.stop();
		await start();
		(await model.next()).answer(JSON.stringify(onePageMore()));
		await page.settled(turn.id, "open");
		await page.build(turn.id);
		await page.settled(turn.id, "live");
		expect(await live(space)).toBe(2);
	}, 60_000);

	test("and ends with it, whoever else is signed in", async () => {
		const space = await seeded();
		const [page, other] = [await signedIn(), await signedIn()];
		const { turn } = await page.ask("Weight", space);
		(await model.next()).answer(JSON.stringify(onePageMore()));
		await page.settled(turn.id, "open");
		const free = await heldRecords(host.sql);
		try {
			await page.build(turn.id);
			await page.signOut();
		} finally {
			await free();
		}
		expect(await other.settled(turn.id, "failed")).toMatchObject({
			why: "signed_out",
			may: "build",
		});
		expect(await live(space)).toBe(1);
		// Pressed on the page that is still signed in, it goes on under that one.
		await other.build(turn.id);
		await other.settled(turn.id, "live");
		expect(await live(space)).toBe(2);
	});
});
