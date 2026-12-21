import type { SQL } from "bun";
import type { AgentDirectory, Logger, TaskLedger } from "pi-roundtable";
import type { AppSurface } from "../app/surface.ts";
import type { Authenticated } from "../auth/authenticator.ts";
import type { ConsolePresentation } from "../features.ts";
import { type EntryAccess, entrySetting } from "./entry-setting.ts";
import { webhookRoute } from "./owner-routes.ts";
import { WebhookStore } from "./store.ts";
import type { WebhooksSlot } from "./tools.ts";
import { Webhooks } from "./webhooks.ts";

/** What the console server asks of the webhooks: the open post path, and the owner's routes. */
export interface WebhookRoutes {
	/** Answers `hooks/…` below the mount, before any session is asked for. */
	post(request: Request, rest: string): Promise<Response>;
	/** Answers the owner's `api/agents/:name/webhooks…` routes; undefined for any other path. */
	route(
		request: Request,
		rest: string,
		admission: Authenticated,
	): Promise<Response | undefined>;
}

/** Makes the webhooks of the app's agent rooms, and hands them to the agents' tools through `slot`. */
export function mountWebhooks(parts: {
	database: SQL;
	taskLedger?: Pick<TaskLedger, "incoming" | "entryHooks">;
	access: EntryAccess;
	directory: Pick<AgentDirectory, "agent" | "isFixedEntry">;
	surface: AppSurface;
	/** The public origin a webhook's URL starts with, and the console's mount. */
	origin: string;
	mount: string;
	presentation?: ConsolePresentation;
	slot: WebhooksSlot;
	logger: Logger;
}): WebhookRoutes {
	const { entryHooks, incoming } = parts.taskLedger ?? {};
	const webhooks = new Webhooks({
		store: new WebhookStore(parts.database),
		incoming,
		entryHooks,
		directory: parts.directory,
		surface: parts.surface,
		surfaceName: parts.surface.surface,
		base: `${parts.origin}${parts.mount}`,
		logger: parts.logger,
	});
	parts.slot.current = webhooks;
	return {
		post: (request, rest) => webhooks.post(request, rest),
		route: (request, rest, admission) =>
			webhookRoute(
				webhooks,
				request,
				rest,
				parts.presentation,
				entrySetting(parts.access, entryHooks, request, admission),
			),
	};
}
