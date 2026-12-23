import { expect, test } from "bun:test";
import { keepWithdrawal, watchWithdrawal, withdrawn } from "./withdrawal.ts";

test("a second copy of the package asks the checks this one keeps, and the other way round", async () => {
	const path = `${import.meta.dir}/withdrawal.ts?copy=host`;
	const copy = (await import(path)) as typeof import("./withdrawal.ts");
	expect(copy.withdrawn).not.toBe(withdrawn);

	const schedule = {};
	watchWithdrawal(schedule, async () => "it was paused");
	expect(await copy.withdrawn(schedule)).toBe("it was paused");
	expect(await withdrawn(copy.keepWithdrawal(schedule, {}))).toBe(
		"it was paused",
	);

	const other = {};
	copy.watchWithdrawal(other, async () => "it was changed");
	expect(await withdrawn(keepWithdrawal(other, {}))).toBe("it was changed");
	expect(await withdrawn({ ...other })).toBeUndefined();
});
