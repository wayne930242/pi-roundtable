import { expect, test } from "bun:test";
import { recordingLogger } from "../testing/recording-logger.ts";
import { soleOwner } from "./sole-owner.ts";

const owner = (id: string, disabled = false) => ({
	id,
	displayName: id,
	disabled,
});

test("a host's one owner is the only one who may act as one", async () => {
	const { logger, lines } = recordingLogger();
	const of = (...owners: ReturnType<typeof owner>[]) =>
		soleOwner({ owners: async () => owners }, logger);
	expect(await of(owner("ann"))).toBe("ann");
	expect(await of(owner("gone", true), owner("ann"))).toBe("ann");
	expect(await of(owner("ann"), owner("bo"))).toBeUndefined();
	expect(await of()).toBeUndefined();
	expect(await soleOwner(undefined, logger)).toBeUndefined();
	expect(lines).toEqual([]);
});

test("owners that cannot be read are no one owner, and are warned of", async () => {
	const { logger, lines } = recordingLogger();
	const down = { owners: () => Promise.reject(new Error("down")) };
	expect(await soleOwner(down, logger)).toBeUndefined();
	expect(lines.map(({ level }) => level)).toEqual(["warn"]);
});
