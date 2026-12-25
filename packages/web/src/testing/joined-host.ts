import { IDENTITY, SCHEDULES } from "pi-roundtable";
import { describeDb } from "pi-roundtable/testing";
import { health } from "../space/example/health.ts";
import type { SpaceSource } from "../space/types.ts";
import { answerFor, builderHost } from "./builder-host.ts";
import { OTHER, OWNER, watch } from "./space-host.ts";

/**
 * A real host with a Builder, a watch that answers and one schedule of the owner's, for the test of
 * the page over all of it (`web/space/joined.test.tsx`), which loads this file by name only.
 */
export { describeDb };

export async function joinedHost() {
	const asked: { ownerId: string; to: string }[] = [];
	const source: SpaceSource = {
		...watch,
		async read({ ownerId, series, to }) {
			asked.push({ ownerId, to });
			return Object.fromEntries(
				series.map((id) => [id, [{ day: to, value: 400 + asked.length }]]),
			);
		},
	};
	const host = await builderHost({
		spaces: { sources: [source] },
		runTurn: async () => ({ ok: true, text: "Slept well." }),
	});
	const schedules = host.services.get(SCHEDULES);
	const { id } = await schedules.create({
		channel: "app:agent.health",
		target: "owner",
		title: "Morning look",
		prompt: "Look at the night.",
		createdById: OWNER,
		createdByName: "Owner",
		createdTier: "owner",
		nextRun: new Date(Date.now() + 86_400_000),
		recurrence: { kind: "weekly", weekdays: ["mon"], time: "07:00" },
	});
	const [page] = health.pages;
	if (!page) throw new Error("the example has no page");
	const def = {
		...health,
		pages: [
			{
				...page,
				els: {
					...page.els,
					recovery: { type: "Schedule", props: { schedule: `${id}` } } as const,
				},
			},
		],
	};
	return {
		owner: OWNER,
		/** Whose numbers the watch was asked for, each time. */
		asked,
		/** The knights that had a turn. */
		turns: () => host.turns.map(({ agent }) => agent?.name),
		paused: async () => (await schedules.get(id))?.paused === true,
		/** The owner says one sentence, sees the drawing and agrees; the id of the Space that is live then. */
		async made() {
			const { live } = await host.made("Watch my nights", answerFor(def));
			if (!live) throw new Error("nothing is live");
			return live.space;
		},
		/** Shares a Space with the other owner and with the member, who both have signed in once. */
		async share(space: string) {
			await host.config("member");
			const member = await host.services
				.get(IDENTITY)
				.principalOf("space:member");
			if (!member) throw new Error("nobody knows the member");
			for (const person of [OTHER, member])
				await host.sql`INSERT INTO web_space_shares (team_id, owner_id, space_id, person_id)
					VALUES (${host.team}, ${OWNER}, ${space}, ${person})`;
		},
		request: host.request,
		stop: () => host.stop(),
	};
}
