import type { RefObject } from "react";
import type { useBoard } from "../lib/board-state.ts";
import { useCampaignStart } from "../lib/campaign-start.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import type { PageState } from "../lib/page-state.ts";
import { hrefFor } from "../lib/router.ts";
import type { SchedulesEntry } from "./entry-schedules.tsx";
import { MenuGroup, MenuLink, MenuRow, PageMenu } from "./page-menu.tsx";
import { NoteFromTask } from "./task-notes.tsx";
import { useWebhooksOffered, WebhookCount } from "./webhook-button.tsx";

/** Everything a task can do beside the one step of its head, in groups. */
export function TaskMenu({
	board,
	state,
	raw,
	branch,
	handoff,
	webhooks,
	schedules,
	close,
}: {
	board: ReturnType<typeof useBoard>;
	state: PageState;
	/** The messages as they were written, where some were read. */
	raw: { on: boolean; toggle(): void } | undefined;
	branch: (() => void) | undefined;
	/** Opens the handoff that was never sent, on the overview. */
	handoff(): void;
	webhooks: RefObject<(() => void) | null>;
	/** The task's schedules, where the head has no room for them; undefined when it has none. */
	schedules: SchedulesEntry | undefined;
	close(): void;
}) {
	const { panes } = useConfig();
	const hooks = useWebhooksOffered();
	const { data, writes, standing, setSheet, action } = board;
	const { summary, view, act, canOpen } = state;
	const { task } = data;
	const campaign = useCampaignStart(board, state, handoff);
	const files = panes.includes("workspace");
	const run = (then: () => void) => () => {
		close();
		then();
	};
	const form = (mode: "edit" | "progress" | "assign") =>
		run(() => {
			if (task) setSheet({ mode, original: task, routeKey: board.address });
		});
	const change = (kind: "complete" | "archive") =>
		run(() => {
			if (task) void writes.change({ version: task.version, change: { kind } });
		});
	const open = !!task && summary.status === "open";
	const busy = writes.busy.has(`task:${summary.id}`);
	const { origin } = standing ?? {};
	const request =
		open &&
		!state.checked &&
		standing?.rows?.length === 0 &&
		origin !== undefined &&
		run(() =>
			standing.state.submit({
				action: "request",
				body: {
					requestId: standing.retryId ?? crypto.randomUUID(),
					...(origin && { conversationId: origin }),
				},
			}),
		);
	return (
		<PageMenu close={close}>
			{(canOpen || branch || raw) && (
				<MenuGroup name={t("Conversation")}>
					{canOpen && (
						<MenuRow
							icon="plus"
							disabled={writes.busy.has(`prepare:${summary.id}`)}
							run={run(() =>
								action({
									kind: "new",
									taskId: summary.id,
									assignmentVersion: summary.assignmentVersion,
								}),
							)}
						>
							{t("New conversation")}
						</MenuRow>
					)}
					{branch && (
						<MenuRow icon="branch" run={run(branch)}>
							{t("Create branch task")}
						</MenuRow>
					)}
					{raw && (
						<MenuRow icon="notes" pressed={raw.on} run={run(raw.toggle)}>
							{t("Select original text")}
						</MenuRow>
					)}
				</MenuGroup>
			)}
			{task && (
				<MenuGroup name={t("Task")}>
					{open && (
						<>
							{state.campaign && act !== "campaign" && act !== "start" && (
								<MenuRow
									icon="schedules"
									disabled={!campaign.ready || busy}
									run={run(campaign.run)}
								>
									{summary.standing ? t("Start a campaign") : t("Start")}
								</MenuRow>
							)}
							<MenuRow icon="list" run={form("edit")}>
								{t("Edit task")}
							</MenuRow>
							<MenuRow icon="notes" run={form("progress")}>
								{t("Update progress")}
							</MenuRow>
							{act !== "assign" && (!task.work || task.work.initial) && (
								<MenuRow icon="refresh" run={form("assign")}>
									{t("Assign knight")}
								</MenuRow>
							)}
							{request && (
								<MenuRow
									icon="schedules"
									disabled={standing?.state.busy === true}
									run={request}
								>
									{standing?.retryId
										? t("Retry request")
										: t("Request standing task")}
								</MenuRow>
							)}
							{act !== "complete" && (
								<MenuRow icon="check" disabled={busy} run={change("complete")}>
									{t("Complete")}
								</MenuRow>
							)}
						</>
					)}
					{schedules && (
						<MenuRow icon="schedules" run={run(schedules.open)}>
							{schedules.summary}
						</MenuRow>
					)}
					<NoteFromTask task={summary.id} done={close} icon />
				</MenuGroup>
			)}
			{(hooks || files) && (
				<MenuGroup name={t("Files and links")}>
					{hooks && (
						<MenuRow icon="bolt" run={run(() => webhooks.current?.())}>
							{t("Webhook")}
							<WebhookCount view={{ task: view.task, title: view.title }} />
						</MenuRow>
					)}
					{files && (
						<MenuLink icon="file" href={hrefFor("workspace")}>
							{t("Files")}
						</MenuLink>
					)}
				</MenuGroup>
			)}
			{task && view.task.status !== "archived" && (
				<MenuGroup name={t("Put away")}>
					<MenuRow icon="archive" disabled={busy} run={change("archive")}>
						{t("Archive")}
					</MenuRow>
				</MenuGroup>
			)}
		</PageMenu>
	);
}
