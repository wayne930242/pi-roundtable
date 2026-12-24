import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const inputsOf = async (...files: string[]) => {
	const built = await Bun.build({
		entrypoints: files.map((file) =>
			fileURLToPath(new URL(file, import.meta.url)),
		),
		target: "browser",
		metafile: true,
	});
	return Object.keys(built.metafile?.inputs ?? {});
};

test("the server's check loads json-render and no React", async () => {
	const inputs = await inputsOf("definition.ts");
	expect(inputs.some((file) => file.includes("@json-render/core/"))).toBe(true);
	expect(
		inputs.filter((file) => /node_modules\/react(-dom)?\//.test(file)),
	).toEqual([]);
});

test("what the first load may name brings no library along", async () => {
	const inputs = await inputsOf("types.ts", "limits.ts", "catalog.ts");
	expect(inputs.filter((file) => file.includes("node_modules"))).toEqual([]);
});
