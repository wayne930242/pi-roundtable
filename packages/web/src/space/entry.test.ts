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
	const inputs = await inputsOf(
		"types.ts",
		"limits.ts",
		"catalog.ts",
		"filter.ts",
	);
	expect(inputs.filter((file) => file.includes("node_modules"))).toEqual([]);
});

/** Loads the renderer's schemas in a process of its own and counts every `new Function`. */
const compiled = (page: boolean) => {
	const file = new URL("render-spec.ts", import.meta.url).href;
	const { stdout, stderr } = Bun.spawnSync([
		process.execPath,
		"-e",
		`let tried = 0;
		globalThis.Function = new Proxy(Function, {
			construct: (target, args) => (tried++, Reflect.construct(target, args)),
		});
		if (${page}) globalThis.document = {};
		await import(${JSON.stringify(file)});
		console.log(tried);`,
	]);
	return stdout.toString().trim() || stderr.toString();
};

test("on a page no schema tries to compile code, which its policy would report", () => {
	expect(compiled(true)).toBe("0");
	expect(compiled(false)).not.toBe("0");
});
