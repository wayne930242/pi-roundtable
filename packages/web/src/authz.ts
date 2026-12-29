import type { Tier } from "pi-roundtable";

/**
 * Who a route answers, as the authorization table of the design names them:
 * - `O`: a person whose tier is owner, read again for the request;
 * - `V`: any admitted viewer (owner, admin, member) who is past the gate;
 * - `G`: any admitted viewer, gated or not.
 * A route answers more narrowly inside its handler (a member's own notes, a room the kind
 * grants); this table is the first check, and it runs before any handler does.
 */
export type Who = "G" | "V" | "O";

export interface Rule {
	/** The methods the row covers; `*` is every method. */
	methods: readonly string[] | "*";
	/**
	 * The path below the mount: segments joined by `/`. `:name` is one segment; a last `**` is any
	 * number of further segments, none included.
	 */
	path: string;
	who: Who;
	/** A refusal says 404, not 403: the route's existence is not for this person to learn. */
	hide?: true;
}

const row = (
	methods: Rule["methods"],
	path: string,
	who: Who,
	hide?: true,
): Rule => ({ methods, path, who, ...(hide ? { hide } : {}) });

/** The app's REST routes by who they answer. A route that is not listed answers 404 to everyone. */
export const ROUTES: readonly Rule[] = [
	// The page and its data.
	row(["GET"], "api/config", "G"),
	row(["GET"], "api/session", "G"),
	row(["GET"], "api/events", "O"),
	row("*", "api/overview", "O"),
	row("*", "api/dashboard", "O"),
	row("*", "api/channels/:id/:action", "O"),
	row("*", "api/skills", "O"),
	row("*", "api/skills/:name", "O"),
	row("*", "api/presets", "O"),
	row("*", "api/webhooks", "O"),
	row("*", "api/connectors", "O"),
	row("*", "api/connectors/**", "O"),
	row("*", "api/models", "O"),
	// The owner's conversations; a member's own are filtered inside the handler.
	row("*", "api/conversations", "V"),
	row("*", "api/conversations/:id", "V"),
	// Notes: the visitor's own (inside the handler); the owner's reads of others stay as they were.
	row("*", "api/notes", "V"),
	row("*", "api/notes/:id", "V"),
	row("*", "api/principals", "V"),
	// Only original sources can grant a decision or a Stop.
	row(["GET"], "api/approvals", "V"),
	row(["GET"], "api/approvals/:ref", "V"),
	row(["POST"], "api/approvals/:ref/decision", "V"),
	row(["POST"], "api/approvals/:ref/stop", "V"),
	// Each owner has a separate book, even where the agent rooms are shared.
	row(["GET", "POST"], "api/tasks", "O", true),
	row(["GET", "POST", "DELETE"], "api/tasks/:id", "O", true),
	row(["GET", "DELETE"], "api/tasks/sources/:room", "O", true),
	row(["POST"], "api/tasks/sources/:room/resume", "O", true),
	row(["POST"], "api/tasks/:id/start", "O", true),
	row(["GET", "POST"], "api/tasks/:id/webhooks", "O", true),
	row(["DELETE"], "api/tasks/:id/webhooks/:hook", "O", true),
	row(["POST"], "api/tasks/:id/check/:check/confirm", "O", true),
	row(["POST"], "api/tasks/:id/check/:check/cancel", "O", true),
	row(["POST"], "api/tasks/:id/check/:check/retry", "O", true),
	row(["GET"], "api/tasks/:id/standing", "O", true),
	row(["GET", "POST"], "api/tasks/:id/standing/requests", "O", true),
	row(["GET"], "api/tasks/:id/standing/requests/:request", "O", true),
	row(["POST"], "api/tasks/:id/standing/requests/:request/confirm", "O", true),
	row(["POST"], "api/tasks/:id/standing/requests/:request/refuse", "O", true),
	row(["POST"], "api/tasks/:id/standing/requests/:request/cancel", "O", true),
	row(["POST"], "api/tasks/:id/standing/schedules/:slot/pause", "O", true),
	row(["POST"], "api/tasks/:id/standing/schedules/:slot/remove", "O", true),
	row(["POST"], "api/tasks/:id/standing/start", "O", true),
	row(["GET"], "api/tasks/:id/campaign-history", "O", true),
	row(["GET"], "api/tasks/:id/campaign-history/:session", "O", true),
	row(["POST"], "api/tasks/:id/campaign-history/:session/followup", "O", true),
	row(["POST"], "api/tasks/:id/campaign-history/:session/again", "O", true),
	row(["GET"], "api/tasks/:id/campaigns", "O", true),
	row(["GET"], "api/tasks/:id/campaigns/:session", "O", true),
	row(["GET", "POST"], "api/tasks/:id/campaigns/:session/todos", "O", true),
	row(["GET"], "api/tasks/:id/todos", "O", true),
	row(["GET"], "api/tasks/:id/completed-todos", "O", true),
	row(["GET"], "api/tasks/:id/completed-todos/:item", "O", true),
	row(["GET"], "api/tasks/:id/completed-todos/:item/discussion", "O", true),
	row(["GET"], "api/tasks/:id/completed-todos/:item/assignments", "O", true),
	...[
		"api/tasks/:id/campaigns/:session/todos/:item",
		"api/tasks/:id/todos/:item",
	].flatMap((item) => [
		row(["GET"], item, "O", true),
		row(["GET", "POST"], `${item}/discussion`, "O", true),
		row(["GET"], `${item}/assignments`, "O", true),
		row(["POST"], `${item}/assign`, "O", true),
		row(["POST"], `${item}/start`, "O", true),
		row(["POST"], `${item}/stop`, "O", true),
	]),
	row(["GET"], "api/tasks/:id/closings", "O", true),
	row(["GET"], "api/tasks/:id/closings/:session", "O", true),
	row(["POST"], "api/tasks/:id/sessions", "O", true),
	row(["POST"], "api/tasks/:id/sessions/:session/start", "O", true),
	row(["POST"], "api/tasks/:id/sessions/:session/send", "O", true),
	row(["POST"], "api/tasks/:id/sessions/:session/resume", "O", true),
	row(["POST"], "api/tasks/:id/sessions/:session/stop", "O", true),
	row(["GET"], "api/tasks/:id/sessions/:session/history", "O", true),
	row(["GET"], "api/tasks/:id/sessions/:session/files/:file", "O", true),
	// The agent rooms are the owners'. The route says 404, not 403, to anyone else. Their threads are under
	// it too: a thread's view and `…/dismiss`, and `…/dismiss-threads` of its parent.
	row("*", "api/rooms", "O", true),
	row("*", "api/rooms/**", "O", true),
	row("*", "api/folders/**", "O"),
	row("*", "api/agents/**", "O"),
	row("*", "api/groups/**", "O"),
	row("*", "api/archive/**", "O"),
	row("*", "api/prompts/**", "O"),
	row("*", "api/skill-docs/**", "O"),
	row("*", "api/skill-groups/**", "O"),
	row("*", "api/workspace/**", "O"),
	row(["GET", "HEAD"], "avatars/:file", "V"),
	// Uploads and files: the upload is the sender's own; a file answers by the room it is bound to.
	row("*", "api/uploads", "V"),
	row("*", "api/uploads/:id", "V"),
	row("*", "api/files/:id", "V"),
	// A Mermaid diagram drawn as an image for the page; any admitted viewer, like a file.
	row(["GET"], "api/diagram", "V"),
	// Schedules: the owner's all, a member's own (inside the handler).
	row("*", "api/schedules", "V"),
	row("*", "api/schedules/:id", "V"),
	// Host rooms and pages: the kind's `access` and the page's `visible` decide inside.
	row(["GET"], "api/host/:kind", "V"),
	row(["GET"], "api/host/:kind/:id", "V"),
	row(["GET"], "api/host/:kind/:id/messages", "V"),
	row(["POST"], "api/host/:kind/:id/act", "V"),
	row(["GET"], "api/pages/:id", "V"),
	row(["POST"], "api/pages/:id/act", "V"),
	// Notices, push, the profile, links and onboarding are the person's own (the session's principal).
	row(["GET"], "api/notices", "G"),
	row(["POST"], "api/notices/:tag/ack", "G"),
	row(["GET"], "api/push/key", "G"),
	row("*", "api/push/subscriptions", "G"),
	row("*", "api/push/subscriptions/:id", "G"),
	row(["POST"], "api/push/test", "G"),
	row(["POST"], "api/push/receipts", "G"),
	row(["GET", "PUT"], "api/push/prefs", "G"),
	row(["GET"], "api/profile", "G"),
	row(["PUT"], "api/profile/source", "G"),
	row(["PUT", "DELETE"], "api/profile/character", "G"),
	row(["GET"], "api/people/:id/picture", "G"),
	row(["GET"], "api/people/:id/character", "G"),
	row(["GET"], "api/links", "G"),
	row(["POST"], "api/links/:provider/:step", "G"),
	row(["DELETE"], "api/links/:provider", "G"),
	row(["GET"], "api/onboarding", "G"),
	row(["POST"], "api/onboarding/:step/waive", "G"),
];

function matches(pattern: string, parts: readonly string[]): boolean {
	const want = pattern.split("/");
	const open = want[want.length - 1] === "**";
	const fixed = open ? want.slice(0, -1) : want;
	if (open ? parts.length < fixed.length : parts.length !== fixed.length)
		return false;
	return fixed.every(
		(segment, at) => segment.startsWith(":") || segment === parts[at],
	);
}

/** The parts of a path below the mount, decoded; undefined for one that does not decode. */
function partsOf(rest: string): string[] | undefined {
	try {
		return rest.split("/").filter(Boolean).map(decodeURIComponent);
	} catch {
		return undefined;
	}
}

/** The path areas the table governs: everything below `api/` and the avatars. */
const governed = (parts: readonly string[]): boolean =>
	parts[0] === "api" || parts[0] === "avatars";

export function pocketPath(rest: string) {
	const parts = partsOf(rest);
	return parts?.[0] === "api" && parts[1] === "pocket";
}

export function spacesPath(rest: string) {
	const parts = partsOf(rest);
	return parts?.[0] === "api" && parts[1] === "spaces";
}

/** What the page shows in a frame: a PDF of the files pane, a custom part, and the test of frames. */
const FRAMED = [
	"api/workspace/:place/raw",
	"api/spaces/:id/frame/:hash",
	"api/spaces/frame-test/:test/:frame",
	"api/spaces/frame-test/:test/:frame/arrived",
];
/** Whether a path below the mount is meant for a frame. */
export function mayBeFramed(rest: string): boolean {
	const parts = partsOf(rest);
	return !!parts && FRAMED.some((path) => matches(path, parts));
}

/** What stands below `api/spaces`, on a host that has them. */
export const SPACE_RULES: readonly Rule[] = [
	// `V`: someone it is shared with, too. Which Spaces those are is asked in `space/access.ts`.
	row(["POST"], "api/spaces/frame-test", "V", true),
	row(["DELETE"], "api/spaces/frame-test/:test", "V", true),
	row(["GET"], "api/spaces/frame-test/:test/:frame", "V", true),
	row(["GET"], "api/spaces/frame-test/:test/:frame/arrived", "V", true),
	row(["GET"], "api/spaces", "V", true),
	row(["GET", "POST"], "api/spaces/talk", "O", true),
	row(["POST"], "api/spaces/talk/discard", "O", true),
	row(["GET"], "api/spaces/plans/:plan", "O", true),
	row(["POST"], "api/spaces/plans/:plan/build", "O", true),
	row(["POST"], "api/spaces/plans/:plan/stop", "O", true),
	row(["GET"], "api/spaces/:id/versions", "O", true),
	row(["POST"], "api/spaces/:id/versions/:n/use", "O", true),
	row(["GET"], "api/spaces/:id/seen", "O", true),
	row(["GET"], "api/spaces/:id/seen/data", "O", true),
	row(["POST"], "api/spaces/:id/guests", "O", true),
	row(["DELETE"], "api/spaces/guests/:guest", "O", true),
	row(["GET"], "api/spaces/:id/shares", "O", true),
	row(["PUT", "DELETE"], "api/spaces/:id/shares/:person", "O", true),
	row(["POST"], "api/spaces/:id/archive", "O", true),
	row(["POST"], "api/spaces/:id/restore", "O", true),
	row(["PATCH"], "api/spaces/:id/name", "O", true),
	row(["GET"], "api/spaces/:id", "V", true),
	row(["GET"], "api/spaces/:id/data", "V", true),
	row(["GET"], "api/spaces/:id/frame/:hash", "V", true),
	row(["POST"], "api/spaces/:id/press", "O", true),
	row(["POST"], "api/spaces/:id/records", "V", true),
	row(["PATCH", "DELETE"], "api/spaces/:id/records/:record", "O", true),
	row(["POST"], "api/spaces/:id/records/:record/restore", "O", true),
];

/** What stands below `api/pocket`, on a host with the notebook. */
export const POCKET_RULES: readonly Rule[] = [
	row(["GET"], "api/pocket", "O", true),
	row(["GET"], "api/pocket/uses", "O", true),
	row(["POST"], "api/pocket/uses/:use", "O", true),
	row(["POST"], "api/pocket/uses/:use/stop", "O", true),
	row(["GET"], "api/pocket/acts", "O", true),
	row(["GET"], "api/pocket/acts/:act", "O", true),
	row(["POST"], "api/pocket/acts/settle", "O", true),
	row(["PUT", "PATCH"], "api/pocket/:id", "O", true),
	row(["PUT", "PATCH", "DELETE"], "api/pocket/:id/vault", "O", true),
	row(["POST"], "api/pocket/:id/vault/open", "O", true),
	row(["POST"], "api/pocket/from-task", "O", true),
	row(["POST"], "api/pocket/:id/archive", "O", true),
	row(["POST"], "api/pocket/:id/restore", "O", true),
	row(["POST"], "api/pocket/:id/task", "O", true),
	row(["PUT", "DELETE"], "api/pocket/:id/knight", "O", true),
	row(["POST"], "api/pocket/:id/look", "O", true),
	row(["POST"], "api/pocket/:id/suggestions/:suggestion/take", "O", true),
	row(["POST"], "api/pocket/:id/suggestions/:suggestion/skip", "O", true),
];

export interface Subject {
	/** The request is for the notebook, or for Spaces, and the host has them. */
	pocket?: boolean;
	spaces?: boolean;
	tier: Tier;
	/** A required onboarding step stands undone. */
	gated: boolean;
}

export type Decision =
	| { allow: true; rule?: Rule }
	| { allow: false; status: 403 | 404; gate?: true; reason: string };

/**
 * Decides a request before any handler sees it. A page, an asset or the install files (anything
 * outside `api/` and `avatars/`) needs only an admitted visitor. A route under them that the table
 * does not list answers 404. A listed route whose method the row does not list is judged by the
 * strictest row of its path and then left to the handler to refuse as the method it is.
 */
export function decide(
	method: string,
	rest: string,
	subject: Subject,
): Decision {
	const parts = partsOf(rest);
	if (!parts) return { allow: false, status: 404, reason: "undecodable path" };
	if (!governed(parts)) return { allow: true };
	const rules =
		subject.pocket && parts[1] === "pocket"
			? POCKET_RULES
			: subject.spaces && parts[1] === "spaces"
				? SPACE_RULES
				: ROUTES;
	const found = rules.filter((rule) => matches(rule.path, parts));
	if (found.length === 0)
		return { allow: false, status: 404, reason: "not in the table" };
	const exact = found.find(
		(rule) => rule.methods === "*" || rule.methods.includes(method),
	);
	const rule = exact ?? strictest(found);
	if (subject.gated && rule.who !== "G")
		return {
			allow: false,
			status: 403,
			gate: true,
			reason: "an onboarding step stands undone",
		};
	if (rule.who === "O" && subject.tier !== "owner")
		return {
			allow: false,
			status: rule.hide ? 404 : 403,
			reason: "owners only",
		};
	return { allow: true, rule };
}

const ORDER: Record<Who, number> = { G: 0, V: 1, O: 2 };

function strictest(rules: readonly Rule[]): Rule {
	return rules.reduce((a, b) => (ORDER[b.who] > ORDER[a.who] ? b : a));
}
