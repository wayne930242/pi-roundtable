// The knights' incoming webhooks, as a knight's sheet's More tab and the Webhooks page manage them.

import type {
	CreatedWebhookView,
	WebhookOverviewView,
	WebhookView,
} from "../../src/webhooks/types.ts";
import { request, taskRequest } from "./api.ts";
import { translate as t } from "./messages.ts";
import { currentScope, type HookScope } from "./webhook-owner.ts";

export const roomHookPath = (agent: string) =>
	`agents/${encodeURIComponent(agent)}/webhooks`;

function roomApi(scope?: HookScope) {
	function send<T>(path: string, init?: Omit<RequestInit, "headers">) {
		if (!scope) return request<T>(path, init);
		if (!currentScope(scope))
			return Promise.reject(new Error(t("Task unavailable.")));
		return taskRequest<T>(scope.owner, path, init);
	}
	return {
		list: (agent: string) =>
			send<{ webhooks: WebhookView[] }>(roomHookPath(agent)).then(
				(r) => r.webhooks,
			),
		create: (
			agent: string,
			made: { name: string; expiresInMinutes?: number; once?: boolean },
		) =>
			send<CreatedWebhookView>(roomHookPath(agent), {
				method: "POST",
				body: JSON.stringify(made),
			}),
		revoke: (agent: string, id: string) =>
			send<unknown>(`${roomHookPath(agent)}/${encodeURIComponent(id)}`, {
				method: "DELETE",
			}),
	};
}

export const webhooksApi = {
	...roomApi(),
	/** Every knight's live webhooks, by knight. */
	all: () =>
		request<{ webhooks: WebhookOverviewView[] }>("webhooks").then(
			(r) => r.webhooks,
		),
};
export const roomWebhooks = (scope?: HookScope) =>
	scope ? roomApi(scope) : webhooksApi;
