import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builderHost } from "../../testing/builder-host.ts";
import { FakeChecker } from "../../testing/fake-checker.ts";
import { BUILDER } from "./limits.ts";

test("host start and the next sweep remove only stale private check folders", async () => {
	const root = mkdtempSync(join(tmpdir(), "sweep-test-"));
	const real = { ...BUILDER };
	const folder = (name: string, stale = true) => {
		const dir = join(root, name);
		mkdirSync(dir);
		if (stale) utimesSync(dir, 1, 1);
		return dir;
	};
	const old = folder("space-check-abc123");
	const fresh = folder("space-check-def456", false);
	const other = folder("space-check-built-abc123");
	const link = join(root, "space-check-xyz123");
	symlinkSync(other, link);
	Object.assign(BUILDER, { checkRoot: () => root, cleanMs: 250 });
	const host = await builderHost({ spaces: { checker: new FakeChecker() } });
	try {
		await Bun.sleep(80);
		expect(existsSync(old)).toBe(false);
		const later = folder("space-check-uvw789");
		await Bun.sleep(400);
		expect(existsSync(later)).toBe(false);
		for (const path of [link, other, fresh])
			expect(existsSync(path)).toBe(true);
	} finally {
		await host.stop();
		Object.assign(BUILDER, real);
		rmSync(root, { force: true, recursive: true });
	}
}, 15000);
