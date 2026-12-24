import { FrameTrials } from "../space/frame/trial-server.ts";

/** The frame with the header of a part, and the one without. */
export type FrameKind = "guarded" | "control";
/**
 * What becomes of a request that never reaches the count: somebody in between answers for the
 * server, sends the browser to another host, or breaks the connection.
 */
export type Fate = "404" | "502" | "elsewhere" | "reset";
/** How the browser of a made-up world treats a frame that wants to move. */
export interface FrameWorld {
	/** Whether it ends the connections of a document with the header. */
	honours?: boolean;
	/** Which frames never get anywhere, header or not. */
	stuck?: readonly FrameKind[];
	/** What becomes of the nth request of such a frame, from 0; nothing when it arrives. */
	lost?: (kind: FrameKind, nth: number) => Fate | undefined;
	/** Answers instead of the server. */
	answer?: (method: string, path: string) => Response | undefined;
}
interface Frame {
	src: string;
	attributes: Record<string, string>;
	loads: Set<() => void>;
	there: boolean;
	/** The document in it, as far as the page may read it. */
	contentDocument: object | null;
}
interface Violation {
	readonly effectiveDirective: string;
}

/**
 * A page with a document that can hold frames, before the real server's side of the test. Install
 * it, run what uses it, and call what it answers with.
 */
export function frameWorld(world: FrameWorld = {}) {
	const trials = new FrameTrials();
	const seen = { frames: [] as Frame[], asked: [] as string[] };
	const load = (frame: Frame) => {
		if (frame.there) for (const listener of [...frame.loads]) listener();
	};
	const violations = new Set<(event: Violation) => void>();
	const moved = { guarded: 0, control: 0 };
	const parts = (path: string) => path.split("/").slice(3);

	async function stand(frame: Frame) {
		const [test = "", name = ""] = parts(frame.src);
		await Bun.sleep(1);
		const page = trials.page("owner", test, name);
		load(frame);
		if (!page) return;
		const listed = page.headers["connection-allowlist"] === "()";
		const kind = listed ? "guarded" : "control";
		if (world.stuck?.includes(kind)) return;
		await Bun.sleep(1);
		if (listed && world.honours !== false) frame.contentDocument = null;
		else {
			const fate = world.lost?.(kind, moved[kind]++);
			// The page may read an answer of its own origin, whoever gave it, and nothing else.
			frame.contentDocument =
				fate === "elsewhere" || fate === "reset" ? null : {};
			if (!fate) trials.arrived("owner", test, name);
			if (fate === "elsewhere")
				for (const listener of [...violations])
					listener({ effectiveDirective: "frame-src" });
		}
		load(frame);
	}
	const before = {
		document: Object.getOwnPropertyDescriptor(globalThis, "document"),
		fetch: globalThis.fetch,
	};
	Object.defineProperty(globalThis, "document", {
		configurable: true,
		value: {
			body: {
				append(frame: Frame) {
					frame.there = true;
					stand(frame);
				},
			},
			addEventListener: (_type: string, listener: (event: Violation) => void) =>
				violations.add(listener),
			removeEventListener: (
				_type: string,
				listener: (event: Violation) => void,
			) => violations.delete(listener),
			createElement() {
				const frame = {
					src: "",
					attributes: {} as Record<string, string>,
					loads: new Set<() => void>(),
					there: false,
					contentDocument: {},
					setAttribute(name: string, value: string) {
						frame.attributes[name] = value;
					},
					addEventListener: (_type: string, listener: () => void) =>
						frame.loads.add(listener),
					remove() {
						frame.there = false;
					},
				};
				seen.frames.push(frame);
				return frame;
			},
		},
	});
	globalThis.fetch = (async (path: string, init: RequestInit = {}) => {
		const method = init.method ?? "GET";
		seen.asked.push(`${method} ${path}`);
		const other = world.answer?.(method, path);
		if (other) return other;
		const [test = ""] = parts(path);
		const said =
			method === "POST" ? trials.start("owner") : trials.finish("owner", test);
		return Response.json(said ?? {}, { status: said ? 200 : 404 });
	}) as unknown as typeof fetch;
	return {
		trials,
		seen,
		listening: () => violations.size,
		leave() {
			globalThis.fetch = before.fetch;
			if (before.document)
				Object.defineProperty(globalThis, "document", before.document);
			else Reflect.deleteProperty(globalThis, "document");
		},
	};
}
