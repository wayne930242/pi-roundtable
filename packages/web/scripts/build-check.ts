import { readdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * Builds what a sealed browser tries a plan with into `outdir`, which it empties first: the page of
 * the check, the script that looks into the frame of a part, and `run.mjs`, which the container
 * starts. The page is the Spaces' own, with a receiver of its own in the place of the server.
 */
export async function buildCheck(outdir: string): Promise<string[]> {
	rmSync(outdir, { recursive: true, force: true });
	const common = {
		outdir,
		throw: false,
		define: { "process.env.NODE_ENV": JSON.stringify("production") },
	} satisfies Partial<Bun.BuildConfig>;
	const builds: Bun.BuildConfig[] = [
		{
			...common,
			entrypoints: [`${root}web/space/check/index.html`],
			naming: {
				entry: "[name].[ext]",
				chunk: "chunk-[name]-[hash].[ext]",
				asset: "[name]-[hash].[ext]",
			},
			publicPath: "./",
			minify: true,
			splitting: true,
			target: "browser",
		},
		{
			...common,
			entrypoints: [`${root}web/space/check/measure.ts`],
			naming: "measure.js",
			format: "iife",
			target: "browser",
		},
		{
			...common,
			entrypoints: [`${root}src/space/check/runner/main.ts`],
			naming: "run.mjs",
			target: "node",
		},
	];
	for (const build of builds) {
		const { success, logs } = await Bun.build(build);
		if (!success)
			throw new Error(
				`the page of the check did not build: ${logs.map((log) => log.message).join("; ")}`,
			);
	}
	return readdirSync(outdir).map((name) => `${outdir}/${name}`);
}
