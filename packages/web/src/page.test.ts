import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { buildPage } from "../scripts/build-page.ts";
import { loadAssets } from "./assets.ts";
import { ZH_TW } from "./i18n/zh-tw.ts";

// The browser page is compiled here, so a broken front end fails the tests and not only the build.
test("the page builds with relative URLs only, and every file it names is in the bundle", async () => {
	const dir = mkdtempSync(join(tmpdir(), "web-console-build-"));
	await buildPage(dir);
	const assets = loadAssets(dir);
	const html = new TextDecoder().decode(assets.get("index.html")?.body);
	const referenced = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(
		(match) => match[1] ?? "",
	);
	expect(referenced.length).toBeGreaterThanOrEqual(2);
	for (const url of referenced) {
		expect(url.startsWith("./")).toBe(true);
		expect(assets.has(url.slice(2))).toBe(true);
	}
	expect(html).not.toContain("http://");
	expect(html).not.toContain("https://");
	const script = [...assets.entries()].find(([name]) => name.endsWith(".js"));
	expect(script?.[1].type).toContain("javascript");
});

/**
 * What the page loads before it draws, gzipped, at master b54b4ed before the characters: the entry
 * script (145,612 bytes) and the stylesheet (8,707 bytes). The 2,000 bytes added to it are the long
 * press and menu hook the entry script now carries (`useLongPress`, its menu state and the row
 * props); the menus' drawing and their builders are lazy chunks and are not counted here. The
 * 200 bytes after it are the minifier's renaming: 0.28's Connectors management, a lazy chunk, left
 * the entry script 16 bytes longer and 66 bytes larger gzipped, on 16 bytes of headroom. The 260
 * bytes after that are a start-over clearing the room on every page (251 bytes gzipped): the room
 * state drops what came before the line, and the line itself, its styles and the archived
 * conversation are lazy chunks. The 300 bytes after that are the waiting cards' button in the top
 * bar, the rail and a room's header, with its styles and the room's test for a waiting card; the
 * list of cards, the jump and the room's chip are lazy chunks. The 150 bytes after that are the
 * merge of 0.28's branches: the room store keeping live text through an intercom card, the shared
 * room chat view and the table's fold state together left the entry 110 bytes over; the cards, the
 * fold bar and the table's chat mode are lazy chunks. The 100 bytes after that are the knight
 * menu's Skills entry, which the long-press menu builder in the entry carries; the skills sheet and
 * the delete confirm are lazy. The 100 bytes after that are the message Markdown's Discord pass
 * (`-# ` subtext and kept line breaks), which every message row in the entry renders through, with
 * the optimistic read and the drawer's Home together 14 bytes over. The 50 bytes after that are
 * the left swipe's reveal taking the shared constructed-sheet helper (8 bytes over): the page's
 * policy refuses a style element, so the lazy reveal's style needs that helper's preload entry.
 * The 50 bytes after that are a room's system line wrapping inside the room (a long yolo approval
 * widened it) and the temp knight row's recruited-from line, together 30 bytes over. The 150 bytes
 * after that are the Edit knight sheet's tabs and the reworked skill picker, 95 bytes over: the
 * entry carries `openAgentSheet`'s tab and the remembered one, and the preload table names the new
 * shared chunks (the tab bar the notes page shares, the picker the preset editor shares); the
 * sheet, its tabs' and the picker's styles and the lift's wiggle are lazy. The 150 bytes after
 * that are the Presets pane, 107 bytes over: its name, label, icon and lazy route, and the preload
 * table naming the chunks the page shares with the knight's sheet (the preset rows, recruits and
 * transfer, and the search field); the page and those parts are lazy. The 600 bytes after that are
 * the display blocks (cards, tables, diagrams in a message): the message Markdown's test for a
 * block and its lazy import, the Markdown pass split out so the blocks chunk can reuse it (405
 * bytes gzipped), and the block slots' tokens in the stylesheet (166); pi-better-show's parser,
 * elements and React wrappers are the lazy blocks chunk, which the next test keeps out of the entry.
 * The 50 bytes after that are a webhook's post in a room (7 bytes over): the message row draws an
 * `integration` message's author with the shared Badge and a plain icon; the webhooks section
 * of the knight's sheet is lazy.
 * The 100 bytes after that are answering a display block (72 over): the message row hands the
 * block its answer and room, and the store takes the `block_refused` frame and a message's
 * `answers`; the block's answer controls, their step and wording are in the lazy blocks chunk.
 * The 50 bytes after that are refusing the edit of a queued answer (3 over): the queued menu's
 * items move into `queuedItems`, the shortcut skips an answer, and the toaster words the refusal.
 * The 100 bytes after that are the Webhooks pane (89 over): its name, label, icon and lazy route,
 * and the preload table naming the webhook parts the page shares with the knight's sheet; the
 * page and those parts are lazy.
 * The 3 bytes after that are the two branches compressing together.
 * The 150 bytes after that are splitting the files that passed the size limit (126 over): no
 * behavior moved, but the entry's code now crosses more module boundaries (the app shell hands its
 * state to the pane body as props, the rooms reducer is several modules).
 * The 800 bytes after that are the chat home (755 over): the shell's back bar and the pane body's
 * choice of home and column, the `hidden` list in the room state and the sections, the Hide item
 * and the bare figure; the home, its grid, its page for hidden rooms, the room's threads control
 * and all of their styles are lazy chunks.
 * The 20 bytes after that are the 0.45.0 branches (team reads through places, the chat home, the
 * other-comments note) compressing together (2 over).
 * The 94 bytes after that are a person's own knight, measured against master 086f62c (176,612 to
 * 176,706; 6 over on 88 of headroom): the room store keeps the knight `ready` carries and takes a
 * save, an own message row and the row of a message not taken yet reach the lazy picture, and an
 * own row is laid out from the right (5 bytes of the stylesheet). The picture, the fetch of another
 * person's knight, the profile's card and the creator are lazy chunks.
 * The 35 bytes after that are the composer's and the question cards' controls taking the shared
 * bare `<input>` and `<textarea>` (`components/bare-fields.tsx`), measured 176,763 to 176,798: every
 * control of the page is a shared component, with no exemption for the first chunk; the look
 * (`lib/field-look.ts` and its stylesheet) stays with the lazy fields.
 */
const FIRST_LOAD_BASELINE =
	145_612 +
	8_707 +
	2_000 +
	200 +
	260 +
	300 +
	150 +
	100 +
	100 +
	50 +
	50 +
	150 +
	150 +
	600 +
	50 +
	100 +
	153 +
	150 +
	800 +
	20 +
	94 +
	35;
// 16 KB since the host's skin tones (`characters.skins`) reach the entry: about 0.2 KB gzipped, on 0.17 KB of headroom.
// 16.5 KB since every page figure wears its accent badge (its accent worked out per figure, the disc and
// ring in the stylesheet): about 0.19 KB gzipped, on 0.01 KB of headroom.
// 16.6 KB since the picture on the chat home is a menu button and a popover can carry a heading: about 0.08 KB gzipped,
// on 0.0 KB of headroom (the menu itself loads on demand).
const CHARACTER_BUDGET = 16.6 * 1024;

test("the characters add at most 16 KB gzipped to what the page loads first, and the kit stays out of it", async () => {
	const dir = mkdtempSync(join(tmpdir(), "web-console-budget-"));
	await buildPage(dir);
	const assets = loadAssets(dir);
	const html = new TextDecoder().decode(assets.get("index.html")?.body);
	const first = [
		...html.matchAll(/(?:src|href)="\.\/([^"]+\.(?:js|css))"/g),
	].map((match) => match[1] ?? "");
	expect(first.length).toBeGreaterThanOrEqual(2);
	const gzipped = (name: string) =>
		gzipSync(assets.get(name)?.body ?? new Uint8Array()).length;
	const total = first.reduce((sum, name) => sum + gzipped(name), 0);
	expect(total - FIRST_LOAD_BASELINE).toBeLessThanOrEqual(CHARACTER_BUDGET);
	// The state motion of the characters is in the stylesheet; the composer is a chunk of its own.
	const style = new TextDecoder().decode(
		assets.get(first.find((name) => name.endsWith(".css")) ?? "")?.body,
	);
	expect(style).toContain("av-breathe");
	const entry = new TextDecoder().decode(
		assets.get(first.find((name) => name.endsWith(".js")) ?? "")?.body,
	);
	expect(entry).not.toContain("data-part");
	const kitChunk = [...assets.entries()].find(
		([name, asset]) =>
			name.endsWith(".js") &&
			new TextDecoder().decode(asset.body).includes("data-part"),
	);
	expect(kitChunk).toBeDefined();
});

test("a directory with no page is refused with the fix", () => {
	expect(() => loadAssets(join(tmpdir(), "no-such-page-dir"))).toThrow(
		"bun run build",
	);
	const empty = mkdtempSync(join(tmpdir(), "web-console-empty-"));
	expect(() => loadAssets(empty)).toThrow("no index.html");
});

test("a served page links the manifest with credentials, a theme colour and the apple icon", async () => {
	const { presentPage } = await import("./page-presentation.ts");
	const html = String(
		presentPage(
			new TextEncoder().encode("<html><head></head></html>"),
			"/app",
			undefined,
		),
	);
	expect(html).toContain(
		'rel="manifest" href="./manifest.webmanifest" crossorigin="use-credentials"',
	);
	expect(html).toContain('name="theme-color"');
	expect(html).toContain('rel="apple-touch-icon"');
	const plain = String(
		presentPage(
			new TextEncoder().encode("<html><head></head></html>"),
			undefined,
			undefined,
		),
	);
	expect(plain).toContain('crossorigin="use-credentials"');
});

test("the round table ships as two lazy chunks: the WebGL scene stays small enough, and nothing else carries three", async () => {
	const dir = mkdtempSync(join(tmpdir(), "web-console-table-"));
	await buildPage(dir);
	const scripts = readdirSync(dir).filter((name) => name.endsWith(".js"));
	const only = (pattern: RegExp) => {
		const found = scripts.filter((name) => pattern.test(name));
		expect(found).toHaveLength(1);
		return found[0] ?? "";
	};
	const gzipped = (name: string) =>
		gzipSync(readFileSync(join(dir, name)), { level: 9 }).length;
	expect(gzipped(only(/^chunk-table3d-/))).toBeLessThanOrEqual(160 * 1024);
	expect(gzipped(only(/^chunk-table2d-/))).toBeLessThanOrEqual(5 * 1024);
	for (const name of scripts) {
		const carries = readFileSync(join(dir, name), "utf8").includes(
			"WebGLRenderer",
		);
		expect(carries).toBe(name.startsWith("chunk-table3d-"));
	}
	// The round table's own code is reached through the page's lazy imports only: its entry module is
	// a chunk, and no other file carries the wrapper it builds.
	// Match the hash immediately after `entry` so `entry-schedules` cannot count as the table.
	const entry = only(/^chunk-entry-[a-z0-9]{6,}\.js$/);
	expect(readFileSync(join(dir, "index.html"), "utf8")).not.toContain(entry);
	for (const name of scripts)
		expect(
			readFileSync(join(dir, name), "utf8").includes("rt-table-stage"),
		).toBe(name === entry);
});

test("the Spaces are a lazy chunk with json-render in it, which a host without them never fetches", async () => {
	const dir = mkdtempSync(join(tmpdir(), "web-console-space-"));
	await buildPage(dir);
	const scripts = readdirSync(dir).filter((name) => name.endsWith(".js"));
	const text = (name: string) => readFileSync(join(dir, name), "utf8");
	const page = scripts.filter((name) => name.startsWith("chunk-space-"));
	expect(page).toHaveLength(1);
	const carriers = scripts.filter((name) =>
		text(name).includes("must be used within a VisibilityProvider"),
	);
	expect(carriers).toEqual(page);
	const [space = ""] = page;
	const precached = /\["index\.html"[^\]]*\]/.exec(text("sw.js"))?.[0] ?? "";
	expect(precached).toContain("chunk-workspace-");
	expect(precached).not.toContain(space);
	expect(readFileSync(join(dir, "index.html"), "utf8")).not.toContain(space);
	// It was 77.3 KB with every part and its filters, json-render and zod being most of it. The Helper
	// (its panel, drawing, steps, words and versions) made that 88.5 KB, and what the presses say in
	// their parts, with how old the numbers of a source are, 91.7 KB. That no typed word is lost
	// between two pages, that a press carries what he saw, and that he knows how much is told made it
	// 93.7 KB. Sharing, archiving, the name and the view of whom it is shared with, and what a look at
	// all of it in a browser mended, make it 99.2 KB. With the way to a custom part joined to all this it
	// is 100.3 KB; what stands around such a part is in the chunk below. All of it is code, wording and style of the
	// Spaces: no library came in with it, and what draws a person's picture stays in its own chunk.
	const bytes = gzipSync(readFileSync(join(dir, space)), { level: 9 }).length;
	console.info("Spaces chunk, gzip bytes:", bytes);
	// Sharing, presses that carry what the owner was told and the Builder now share this chunk.
	expect(bytes).toBeLessThanOrEqual(104 * 1024);
	// What stands around a custom part is a chunk of its own, for the Spaces that hold one: neither the
	// Spaces nor the first page carry the page's side of a frame.
	const parts = scripts.filter((name) => name.startsWith("chunk-custompart-"));
	expect(parts).toHaveLength(1);
	const framed = scripts.filter((name) =>
		text(name).includes("no frame was shown to hold in this browser"),
	);
	expect(framed).toEqual(parts);
	const [part = ""] = parts;
	expect(text(space)).toContain(part);
	expect(precached).not.toContain(part);
	expect(readFileSync(join(dir, "index.html"), "utf8")).not.toContain(part);
	expect(
		gzipSync(readFileSync(join(dir, part)), { level: 9 }).length,
	).toBeLessThanOrEqual(20 * 1024);
});

test("the files pane's editor is a lazy chunk of its own, each language another, and no file the page loads first carries CodeMirror", async () => {
	const dir = mkdtempSync(join(tmpdir(), "web-console-editor-"));
	await buildPage(dir);
	const assets = loadAssets(dir);
	const html = new TextDecoder().decode(assets.get("index.html")?.body);
	const first = [...html.matchAll(/(?:src|href)="\.\/([^"]+\.js)"/g)].map(
		(match) => match[1] ?? "",
	);
	const scripts = readdirSync(dir).filter((name) => name.endsWith(".js"));
	const carries = (name: string) =>
		readFileSync(join(dir, name), "utf8").includes("cm-scroller");
	for (const name of first) expect(carries(name)).toBe(false);
	const gzipped = (name: string) =>
		gzipSync(readFileSync(join(dir, name)), { level: 9 }).length;
	const editor = scripts.filter((name) => name.startsWith("chunk-codeeditor-"));
	expect(editor).toHaveLength(1);
	// What carries CodeMirror is the editor, a language, or the code they share, which the bundler may
	// name `index`; none of it is in what the worker precaches.
	const carriers = scripts.filter(carries);
	expect(carriers.length).toBeGreaterThanOrEqual(1);
	expect(carriers.some((name) => name.startsWith("chunk-codeeditor-"))).toBe(
		true,
	);
	const worker = readFileSync(join(dir, "sw.js"), "utf8");
	const precached = /\["index\.html"[^\]]*\]/.exec(worker)?.[0] ?? "";
	expect(precached).toContain("chunk-workspace-");
	for (const name of carriers) expect(precached).not.toContain(name);
	const page = scripts.filter((name) => name.startsWith("chunk-workspace-"));
	expect(page).toHaveLength(1);
	expect(carries(page[0] ?? "")).toBe(false);
	for (const language of [
		"typescript",
		"javascript",
		"json",
		"markdown",
		"css",
		"html",
		"python",
		"yaml",
		"go",
		"rust",
		"sql",
		"xml",
		"shell",
		"toml",
		"dockerfile",
	])
		expect(
			scripts.filter((name) => name.startsWith(`chunk-lang-${language}-`)),
		).toHaveLength(1);
	// The editor with the shared parts stays within what the spec measured: about 101 KB gzipped.
	const total = carriers.reduce((sum, name) => sum + gzipped(name), 0);
	expect(total).toBeLessThanOrEqual(380 * 1024);
});

test("the zh-TW catalog is a chunk of its own, which the page loads only for that locale and the worker still caches", async () => {
	const dir = mkdtempSync(join(tmpdir(), "web-console-catalog-"));
	await buildPage(dir);
	const assets = loadAssets(dir);
	const text = (name: string) =>
		new TextDecoder().decode(assets.get(name)?.body);
	const html = text("index.html");
	const first = [...html.matchAll(/(?:src|href)="\.\/([^"]+\.js)"/g)].map(
		(match) => match[1] ?? "",
	);
	const sample = ZH_TW["character.jobs.archivist"] as string;
	for (const name of first) expect(text(name)).not.toContain(sample);
	const holders = [...assets.keys()].filter(
		(name) => name.endsWith(".js") && text(name).includes(sample),
	);
	expect(holders).toHaveLength(1);
	expect(holders[0]).toMatch(/^chunk-zh-tw-/);
	expect(text("sw.js")).toContain(holders[0] as string);
});

test("the display blocks ship as a lazy chunk the worker precaches, and the entry holds no element code", async () => {
	const dir = mkdtempSync(join(tmpdir(), "web-console-blocks-"));
	await buildPage(dir);
	const assets = loadAssets(dir);
	const html = new TextDecoder().decode(assets.get("index.html")?.body);
	const first = [...html.matchAll(/(?:src|href)="\.\/([^"]+\.js)"/g)].map(
		(match) => match[1] ?? "",
	);
	expect(first.length).toBeGreaterThanOrEqual(1);
	const text = (name: string) =>
		new TextDecoder().decode(assets.get(name)?.body);
	for (const name of first) {
		expect(text(name)).not.toContain("pbs-");
		expect(text(name)).not.toContain("pbs-answer");
	}
	const blocks = readdirSync(dir).filter((name) =>
		/^chunk-blocks-[a-z0-9]+\.js$/.test(name),
	);
	expect(blocks).toHaveLength(1);
	const chunk = text(blocks[0] ?? "");
	for (const tag of ["pbs-cards", "pbs-table", "pbs-diagram", "pbs-callout"])
		expect(chunk).toContain(tag);
	// The entry names the chunk only as a lazy import; the worker's precache list holds it.
	const worker = readFileSync(join(dir, "sw.js"), "utf8");
	expect(worker).toContain(blocks[0] ?? "");
	// Diagrams load as images from the app's own origin, which the page's policy already allows.
	expect(chunk).toContain("api/diagram?scheme=");
});
