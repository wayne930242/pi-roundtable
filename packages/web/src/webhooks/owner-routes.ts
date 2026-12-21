import { TaskLedgerError } from "pi-roundtable";
import { type ConsolePresentation, message } from "../features.ts";
import { json } from "../http.ts";
import { readLimited } from "../request-body.ts";
import type { entrySetting } from "./entry-setting.ts";
import {
	type EntrySetting,
	WebhookGone,
	WebhookSettingsChanged,
} from "./store.ts";
import { WebhookError, type Webhooks } from "./webhooks.ts";

const PATH = /^api\/agents\/([^/]+)\/webhooks(?:\/([^/]+))?$/;
/** A webhook's settings are a few fields. */
const MAX_BODY_BYTES = 4096;

/**
 * The owner's webhook routes, below the mount: `GET api/agents/:name/webhooks` lists a knight's
 * webhooks, `POST` there makes one and answers its URL this once, `PATCH` sets intake, and `DELETE
 * api/agents/:name/webhooks/:id` revokes one. The authorization table lets only owners reach
 * them, and `GET api/webhooks`, every knight's, for the Webhooks page. Undefined for any other path.
 */
export async function webhookRoute(
	webhooks: Webhooks,
	request: Request,
	rest: string,
	presentation: ConsolePresentation | undefined,
	owner?: ReturnType<typeof entrySetting>,
): Promise<Response | undefined> {
	const bad = (source: string, status: number) =>
		json({ error: message(presentation, source) }, status);
	// A newer login can replace a tab's cookie while its old socket is open.
	// Honor the same optional precondition even for a plain POST or DELETE.
	const matched = PATH.exec(rest);
	if (rest !== "api/webhooks" && !matched) return undefined;
	const pin = request.headers.get("x-task-principal");
	if (pin !== null && (!owner || pin !== encodeURIComponent(owner.viewer.id)))
		return bad("There is no such webhook.", 404);
	const list = async (agent?: string) => {
		try {
			return json({
				webhooks:
					agent === undefined
						? await webhooks.listAll(owner?.viewer)
						: await webhooks.list(agent, owner?.viewer),
			});
		} catch (error) {
			if (error instanceof WebhookSettingsChanged)
				return bad("Webhook settings changed. Refresh and try again.", 503);
			if (error instanceof TaskLedgerError && error.code === "denied")
				return bad("There is no such webhook.", 404);
			throw error;
		}
	};
	if (rest === "api/webhooks")
		return request.method === "GET" ? list() : bad("Method not allowed.", 405);
	if (!matched) return undefined;
	let agent: string;
	let id: string | undefined;
	try {
		agent = decodeURIComponent(matched[1] as string);
		id = matched[2] === undefined ? undefined : decodeURIComponent(matched[2]);
	} catch {
		return bad("There is no such knight.", 404);
	}
	if (!webhooks.permanent(agent))
		return bad("Only an active permanent knight has webhooks.", 404);
	if (id !== undefined && request.method === "PATCH" && !/^[\w-]{12}$/.test(id))
		return bad("There is no such webhook.", 404);
	if (id !== undefined && request.method !== "PATCH") {
		if (request.method !== "DELETE") return bad("Method not allowed.", 405);
		return (await webhooks.revoke(agent, id))
			? new Response(null, { status: 204 })
			: bad("There is no such webhook.", 404);
	}
	if (request.method === "GET") return list(agent);
	if (id === undefined && request.method !== "POST")
		return bad("Method not allowed.", 405);
	const raw = await readLimited(request, MAX_BODY_BYTES);
	let body: Record<string, unknown> | undefined;
	try {
		const parsed: unknown = raw
			? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw))
			: undefined;
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
			body = parsed as Record<string, unknown>;
	} catch {
		// Refused below, as any body that is not an object.
	}
	if (!body) return bad("The request body is not valid.", 400);
	const { name, expiresInMinutes, once, createTask, takeOver } = body;
	const create = async (setting?: EntrySetting) =>
		json(
			await webhooks.create(
				agent,
				{ name, expiresInMinutes, once },
				"owner",
				setting,
			),
			201,
		);
	try {
		if (
			takeOver !== undefined &&
			(id === undefined || createTask !== true || takeOver !== true)
		)
			return bad("Invalid webhook setting.", 400);
		if (id === undefined && (createTask === undefined || createTask === false))
			return await create();
		const fields =
			id === undefined
				? ["name", "expiresInMinutes", "once", "createTask"]
				: ["createTask", "takeOver"];
		if (
			typeof createTask !== "boolean" ||
			!owner ||
			(createTask && !webhooks.configurable(agent)) ||
			Object.keys(body).some((key) => !fields.includes(key))
		)
			return bad("Invalid webhook setting.", 400);
		const mode = takeOver ? "takeOver" : createTask ? "enable" : "disable";
		return await owner.configure(agent, mode, async (setting) => {
			if (id === undefined) return create(setting);
			await webhooks.configure(agent, id, setting);
			return new Response(null, { status: 204 });
		});
	} catch (error) {
		if (error instanceof TaskLedgerError && error.code === "conflict")
			return bad(
				"Another owner receives these tasks. Choose to receive them yourself to change this.",
				409,
			);
		if (error instanceof WebhookGone || error instanceof TaskLedgerError)
			return bad("There is no such webhook.", 404);
		if (error instanceof WebhookError)
			return json(
				{ error: message(presentation, error.message) },
				error.status,
			);
		throw error;
	}
}
