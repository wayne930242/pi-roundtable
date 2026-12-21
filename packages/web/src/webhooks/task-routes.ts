import type { TaskLedger } from "pi-roundtable";
import { bodyOf } from "../app/api-http.ts";
import type { OwnerAppOptions } from "../app/app-options.ts";
import { ownerTask } from "../app/owner-task.ts";
import { invalid, missing, only, taskUuid } from "../app/task-http.ts";
import type { PageAccess } from "../app/task-pages.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import { json } from "../http.ts";
import type { CreatedWebhookView, TaskWebhooksView } from "./types.ts";

/** Use the same owner, source witness, session lock and origin as the task
 * board. The path never supplies a principal, agent or conversation. */
export async function taskWebhooks(
	request: Request,
	admission: Authenticated,
	access: PageAccess & {
		book: ReturnType<TaskLedger["forOwner"]>;
		host?: OwnerAppOptions;
	},
	parts: readonly string[],
) {
	const { host } = access;
	if (!host || parts.length > 5 || new URL(request.url).search) throw missing();
	const { guard, deliver } = ownerTask(
		request,
		admission,
		access,
		host.origin,
		taskUuid(parts[2]),
	);
	const hooks = access.book.webhooks?.(guard);
	if (!hooks) throw missing();
	const id = parts[4];
	if (id !== undefined) {
		if (request.method !== "DELETE" || !/^[\w-]{12}$/.test(id)) throw missing();
		await deliver(async () => {
			if (!(await hooks.revoke(id))) throw missing();
			return {};
		});
		return new Response(null, { status: 204 });
	}
	if (request.method === "GET")
		return deliver<TaskWebhooksView>(() => hooks.list());
	if (request.method !== "POST") throw missing();
	const body = await bodyOf(request, 4096);
	only(body, "name", "once", "expiresInMinutes");
	const { name, once, expiresInMinutes } = body;
	if (
		typeof name !== "string" ||
		(once !== undefined && typeof once !== "boolean") ||
		(expiresInMinutes != null && typeof expiresInMinutes !== "number")
	)
		throw invalid();
	await guard.recheck();
	const { webhook, token } = await hooks.create({
		name,
		once,
		expiresInMinutes,
	});
	await guard.recheck();
	return json(
		{
			webhook,
			url: `${host.webhookOrigin ?? host.origin}${host.mount}/hooks/tasks/${webhook.id}/${token}`,
		} satisfies CreatedWebhookView,
		201,
	);
}
