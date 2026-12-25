// What a page is told of a Space, by the right its person has at that very moment.
import { expect, test } from "bun:test";
import { missing } from "../app/task-http.ts";
import { until } from "../testing/app-fixture.ts";
import { SpaceSync } from "./sync.ts";

const [HIS, NOT_HIS] = [
	"00000000-0000-4000-8000-000000000001",
	"00000000-0000-4000-8000-000000000002",
];

test("the id of a Space goes to nobody who does not see it any more, whoever was looked up for it", async () => {
	const told: string[][] = [];
	const asked: string[] = [];
	const access = {
		speaker: "one",
		me: "someone",
		veto: () => false,
		close: () => undefined,
		recheck: async (read: () => Promise<unknown>) => read(),
		see: async (_: unknown, id: string) => {
			asked.push(id);
			if (id !== HIS) throw missing();
		},
	};
	const page = {
		started: true,
		principal: { id: "someone" },
		speakerId: "one",
		spaceAccess: () => access,
	};
	const sync = new SpaceSync(
		{
			database: async () => [],
			agents: { team: { teamId: "team" } },
			logger: { warn: () => undefined },
		} as unknown as ConstructorParameters<typeof SpaceSync>[0],
		{
			each: (match: (c: unknown) => boolean, run: (c: unknown) => void) =>
				[page].filter(match).forEach(run),
			deliver: ({ ids }: { ids: string[] }) => told.push(ids),
		} as unknown as ConstructorParameters<typeof SpaceSync>[1],
	);
	sync.changed(["someone"], NOT_HIS ?? "");
	sync.changed(["someone"], HIS ?? "");
	await until(async () => asked.length === 2 || undefined);
	await Bun.sleep(10);
	expect(told).toEqual([[HIS ?? ""]]);
	// Who was stopped just now hears of it once more, though he sees it no longer.
	sync.stopped(["someone"], NOT_HIS ?? "");
	await until(async () => told.length === 2 || undefined);
	expect(told.at(-1)).toEqual([NOT_HIS ?? ""]);
});
