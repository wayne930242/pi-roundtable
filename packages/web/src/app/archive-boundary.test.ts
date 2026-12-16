import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("the room app reads agent and identity data through core, not its tables", () => {
	const tables =
		/\b(?:from|join|into|update|truncate)\s+(?:\w+\.)?"?(principals|principal_roles|principal_identities|agents)\b/gi;
	const direct: string[] = [];
	for (const file of new Bun.Glob("**/*.ts").scanSync(import.meta.dir)) {
		if (file.endsWith(".test.ts")) continue;
		const text = readFileSync(join(import.meta.dir, file), "utf8");
		for (const match of text.matchAll(tables))
			direct.push(`${file}: ${match[0]}`);
	}
	expect(direct).toEqual([]);
});
