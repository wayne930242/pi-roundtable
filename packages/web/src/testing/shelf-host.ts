import { type NewSchedule, SCHEDULES } from "pi-roundtable";
import type { SpaceArchived, SpaceReturned } from "../api-types.ts";
import { health } from "../space/example/health.ts";
import { until } from "./app-fixture.ts";
import { personOf } from "./shared-space.ts";
import { OWNER, type SpaceHost } from "./space-host.ts";
import { seedSpace } from "./space-seed.ts";

/** What an owner does with his Spaces as a whole, on a host that has them. */
export function shelfOf(host: Omit<SpaceHost, "press">) {
	const store = host.services.get(SCHEDULES);
	const once = (requestId = crypto.randomUUID() as string) => ({ requestId });
	const post = <T>(path: string, body: object, method = "POST") =>
		host.ok<T>(host.request(path, method, body));
	return {
		store,
		once,
		async scheduled(title = "Morning look", more: Partial<NewSchedule> = {}) {
			const { id } = await store.create({
				channel: "app:agent.health",
				target: "owner",
				title,
				prompt: "Look at the night.",
				createdById: OWNER,
				createdByName: "Owner",
				createdTier: "owner",
				nextRun: new Date(Date.now() + 86_400_000),
				recurrence: { kind: "weekly", weekdays: ["mon"], time: "07:00" },
				...more,
			});
			return id;
		},
		/** A Space whose page shows this schedule, or these. */
		showing(schedules: number | number[], owner = OWNER) {
			const def = structuredClone(health);
			const [page] = def.pages;
			for (const [at, id] of [schedules].flat().entries()) {
				const el = at ? `recovery_${at}` : "recovery";
				if (at) page?.side.push(el);
				if (page)
					page.els[el] = { type: "Schedule", props: { schedule: `${id}` } };
			}
			return seedSpace(host.sql, { team: host.team, owner, defs: [def] });
		},
		paused: async (id: number) => Boolean((await store.get(id))?.paused),
		archive: (space: string, body = once()) =>
			post<SpaceArchived>(`/${space}/archive`, body),
		/** With `undo`, the request that archived it. */
		restore: (space: string, undo?: string, body = once()) =>
			post<SpaceReturned>(`/${space}/restore`, {
				...body,
				...(undo !== undefined && { undo }),
			}),
		async share(space: string, name: string, method = "PUT") {
			const person = await personOf(host, name);
			return post<object>(`/${space}/shares/${person}`, once(), method);
		},
		/** The status of a person's read of it. */
		reads: async (space: string, who: string) =>
			(await host.request(`/${space}`, "GET", undefined, who)).status,
		/** Lets `then` happen while what is asked waits for the Space, and gives the answer to that. */
		async meanwhile(
			space: string,
			ask: () => Promise<Response>,
			then: (tx: SpaceHost["sql"]) => Promise<unknown>,
		): Promise<Response> {
			let answer: Promise<Response> | undefined;
			await host.sql.begin(async (tx) => {
				await tx`SELECT 1 FROM web_spaces WHERE id = ${space} FOR UPDATE`;
				const [{ pid }] = await tx`SELECT pg_backend_pid() AS pid`;
				answer = ask();
				await until(async () => {
					const [waits] = await host.sql`SELECT 1 FROM pg_stat_activity
						WHERE ${pid} = ANY(pg_blocking_pids(pid)) LIMIT 1`;
					return waits;
				});
				await then(tx);
			});
			if (!answer) throw new Error("nothing was asked");
			return answer;
		},
	};
}
