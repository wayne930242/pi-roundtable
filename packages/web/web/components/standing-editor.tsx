import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
	StandingConfirmInput,
	StandingRequestView,
	TaskTodosView,
} from "../../src/api-types.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import { unfinished } from "../lib/standing-pages.ts";
import type { StandingContext } from "../lib/standing-proposal.ts";
import { installStandingStyle } from "../lib/standing-style.ts";
import { same, sameRequest, todoPath } from "../lib/standing-transport.ts";
import { useRead } from "../lib/task-board-reads.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { useKnight } from "./campaign-history.tsx";
import { Suggestion } from "./check-suggestion.tsx";
import { Radio, Select, TextArea } from "./fields.tsx";
import { Icon } from "./icons.tsx";
import {
	OriginalInstructions,
	RetainedLists,
	useProposalCampaigns,
} from "./standing-campaigns.tsx";
import { StandingPreview, useUnfinished } from "./standing-preview.tsx";
import {
	blankTiming,
	draftTiming,
	StandingTimings,
	type Timing,
	timings,
} from "./standing-timings.tsx";
import { TaskPortrait } from "./task-index.tsx";

export interface StandingDraft {
	request: StandingRequestView;
	assignment: number;
	taskVersion: number;
	document: string;
	assignee: string;
	fields: Timing[];
}
interface Props {
	state: StandingContext;
	request: StandingRequestView;
	close(): void;
	check?: () => void;
}
function Count({
	state: {
		grant,
		cause,
		task: { id },
	},
	cid,
	prior,
}: {
	state: StandingContext;
	cid: string;
	prior: boolean;
}) {
	const [count, set] = useState<number>();
	const load = useMemo(
		() => async (signal: AbortSignal) =>
			prior
				? (await unfinished(grant, todoPath(id, cid), signal, prior)).length
				: (
						await grant.access<TaskTodosView>(
							`${todoPath(id, cid)}?limit=1`,
							signal,
						)
					).total,
		[id, cid, grant, prior],
	);
	const failed = useRead(grant, cause, load, set);
	return !failed && count !== undefined
		? ` · ${t("{count} unfinished", { count })}`
		: null;
}
export function StandingEditor({ state, request, close, check }: Props) {
	installStandingStyle();
	const { task, busy, notice, refresh, submit } = state;
	const { timeZone } = useConfig();
	const board = useWorkVisit()?.memory.board;
	const { rules = [], phone } = useHandoff() ?? {};
	const coordinator = useKnight(request.review?.agent ?? null);
	const currentKnight = useKnight(task.assignee);
	const look = task.check?.request === request.id ? task.check : undefined;
	/** The task was made to be standing, so the owner has chosen its times, and perhaps its knight. */
	const asked = look?.fresh ? look : undefined;
	const [draft, set] = useState<StandingDraft>(() => {
		const saved = board?.standingDrafts.get(request.id);
		if (
			saved &&
			saved.assignment === task.assignmentVersion &&
			sameRequest(saved.request, request)
		)
			return saved;
		return {
			request,
			assignment: task.assignmentVersion,
			taskVersion: request.review?.taskVersion ?? task.version,
			document: request.review?.document ?? "",
			assignee:
				(asked && task.assignee) ||
				(request.review?.assignee ?? task.assignee ?? ""),
			fields: (asked?.schedules ?? request.review?.schedules)?.map(
				draftTiming,
			) ?? [blankTiming()],
		};
	});
	const knight = useKnight(draft.assignee || null);
	const [source, choose] = useState<string>();
	const [windowSize, extend] = useState(12);
	function edit(values: Partial<StandingDraft>) {
		if (busy) return;
		const next = { ...draft, ...values };
		set(next);
		board?.standingDrafts.set(request.id, next);
	}
	const { all, open, failed } = useProposalCampaigns(state);
	const selected = open?.find((row) => row.conversationId === source);
	const { items, failed: previewFailed } = useUnfinished(state, selected);
	const stale = draft.taskVersion !== task.version;
	const missing =
		!!draft.assignee && !rules.some((rule) => rule.name === draft.assignee);
	const schedules = timings(draft.fields);
	const { assignee: advised, schedules: better } = request.review ?? {};
	const suggested = {
		knight: advised !== draft.assignee ? advised : undefined,
		schedules: better && !same(better, schedules) ? better : undefined,
	};
	const input: StandingConfirmInput | undefined =
		!busy &&
		!stale &&
		!failed &&
		!previewFailed &&
		draft.document.trim() &&
		draft.assignee &&
		!missing &&
		schedules &&
		open &&
		((!open.length && !source) || (selected && items))
			? {
					version: request.version,
					taskVersion: draft.taskVersion,
					source: selected?.conversationId ?? null,
					document: draft.document,
					assignee: draft.assignee,
					schedules,
				}
			: undefined;
	const heading = asked
		? t("New standing task")
		: t("Make this a standing task");
	const title = useRef<HTMLHeadingElement>(null);
	useLayoutEffect(() => {
		title.current?.focus();
	}, []);
	const cancel = (
		<button
			type="button"
			className={phone ? "link-button" : "secondary"}
			disabled={busy}
			onClick={() => submit({ action: "cancel", request })}
		>
			{asked ? t("Cancel this task") : t("Cancel")}
		</button>
	);
	return (
		<section className="task-detail standing-editor">
			<div className="standing-top">
				{phone ? (
					cancel
				) : (
					<button
						type="button"
						className="task-return"
						disabled={busy}
						onClick={close}
					>
						<Icon name="back" />
						{t("Standing request")}
					</button>
				)}
				{phone && (
					<h2 ref={title} tabIndex={-1}>
						{heading}
					</h2>
				)}
			</div>
			<div className="task-content">
				<div className="task-heading">
					{!phone && <TaskPortrait agent={knight} size={60} />}
					<div>
						{!phone && (
							<h2 ref={title} tabIndex={-1}>
								{heading}
							</h2>
						)}
						<span>
							{phone && (
								<button
									type="button"
									className="link-button"
									disabled={busy}
									onClick={close}
								>
									{t("Back to request")}
								</button>
							)}
							{task.title || t("Untitled task")} ·{" "}
							{t("Draft by {name} · Edit before confirming", {
								name: coordinator.name,
							})}
						</span>
					</div>
				</div>
				{stale && (
					<div role="alert">
						{t(
							"The task changed after this draft. Check the current handoff before using it.",
						)}
						<p className="work-text">{task.description}</p>
						<p>{currentKnight.name}</p>
						<button
							className="secondary"
							type="button"
							key={task.version}
							disabled={busy}
							onClick={() => {
								choose(undefined);
								edit({ taskVersion: task.version });
							}}
						>
							{t("Use current version")}
						</button>
					</div>
				)}
				{request.review && (
					<section>
						<strong>
							{t("Duplicate check by {name}", { name: coordinator.name })}
						</strong>
						<p className="work-text">{request.review.duplicateCheck}</p>
					</section>
				)}
				{asked && (
					<Suggestion
						{...suggested}
						reason={asked.reason}
						use={() =>
							edit({
								...(advised && { assignee: advised }),
								...(better && { fields: better.map(draftTiming) }),
							})
						}
					/>
				)}
				<fieldset className="standing-form" disabled={busy || stale}>
					<label>
						{t("Ongoing responsibilities")}
						{!!all?.length && <OriginalInstructions all={all} />}
						<TextArea
							name="standing-document"
							rows={asked ? 8 : phone ? 4 : 2}
							value={draft.document}
							onChange={(e) => edit({ document: e.currentTarget.value })}
						/>
					</label>
					{request.suggestedSchedule && (
						<small>
							{t("Suggested schedule")} · {request.suggestedSchedule}
						</small>
					)}
					<div className="standing-settings">
						<StandingTimings
							fields={draft.fields}
							change={(fields) => edit({ fields })}
						/>
						<label>
							{t("Assign to")}
							<span className="standing-assignee">
								<TaskPortrait agent={knight} size={26} />
								<Select
									name="standing-assignee"
									value={missing ? "" : draft.assignee}
									onChange={(e) => edit({ assignee: e.currentTarget.value })}
								>
									<option value="">{t("Choose a knight.")}</option>
									{rules.map((rule) => (
										<option key={rule.name} value={rule.name}>
											{rule.displayName || rule.name}
										</option>
									))}
								</Select>
							</span>
							{missing && (
								<span role="alert">
									{t("That rule is no longer available. Choose another.")}
								</span>
							)}
						</label>
					</div>
					{failed || previewFailed ? (
						<p role="alert">
							{t("Campaigns unavailable. Refresh to try again.")}{" "}
							<button type="button" className="secondary" onClick={refresh}>
								{t("Try again")}
							</button>
						</p>
					) : !open ? (
						<p role="status">{t("Loading…")}</p>
					) : (
						<>
							{open.length ? (
								<fieldset className="standing-choices">
									<legend>
										{t("Choose one campaign to carry over unfinished items")}{" "}
										<small>
											{t(
												"No campaign is selected automatically based on recent messages.",
											)}
										</small>
									</legend>
									<div>
										{open.slice(0, windowSize).map((row) => (
											<label
												key={row.conversationId}
												data-selected={
													source === row.conversationId || undefined
												}
											>
												<Radio
													name="standing-source"
													value={row.conversationId}
													checked={source === row.conversationId}
													onChange={() => choose(row.conversationId)}
												/>
												<span>
													<strong>
														{t("Campaign {number}", { number: row.number })}
													</strong>
													<small>
														{when(row.startedAt, timeZone)}
														<Count
															state={state}
															cid={row.conversationId}
															prior={
																row.assignmentVersion !== task.assignmentVersion
															}
														/>
														{request.conversationId === row.conversationId &&
															` · ${t("Request origin")}`}
													</small>
												</span>
											</label>
										))}
									</div>
									{open.length > windowSize && (
										<button
											type="button"
											className="secondary"
											onClick={() => extend((n) => n + 12)}
										>
											{t("Load more campaigns")}
										</button>
									)}
								</fieldset>
							) : (
								!asked && <p>{t("No open campaign. No items will move.")}</p>
							)}
							{source && !selected && (
								<p role="alert">
									{t("That campaign closed. Review the request again.")}{" "}
									<button type="button" className="link-button" onClick={close}>
										{t("Back")}
									</button>
								</p>
							)}
							{selected &&
								(items ? (
									<div>
										<strong>
											{t("Campaign {number} · All unfinished items ({count})", {
												number: selected.number,
												count: items.length,
											})}
										</strong>
										<StandingPreview items={items} />
										<RetainedLists open={open} selected={selected} />
									</div>
								) : (
									<p role="status">{t("Loading…")}</p>
								))}
						</>
					)}
				</fieldset>
				{/* What a task has done so far; one that was just made has done nothing. */}
				{!asked && (
					<>
						<p>
							{t(
								"All items still unfinished when you confirm keep their assignments, progress and dependencies. Completed results stay put.",
							)}
						</p>
						<p>
							{t(
								"The new handoff starts next campaign. This won’t interrupt or repeat any work.",
							)}
						</p>
					</>
				)}
			</div>
			<footer className="task-footer">
				{notice && <p role="alert">{notice}</p>}
				{check ? (
					<button type="button" onClick={check}>
						{t("Check decision")}
					</button>
				) : (
					<div className="standing-actions">
						<small>
							{asked
								? t(
										"Confirm once to apply these changes. Cancelling archives the task.",
									)
								: t(
										"Confirm once to apply these changes. Cancelling ends this request only.",
									)}
						</small>
						{!phone && cancel}
						<button
							type="button"
							key={JSON.stringify([
								input,
								selected?.number,
								items?.map((item) => [item.id, item.version]),
							])}
							disabled={!input}
							onClick={() => {
								if (!input) return;
								// The ledger assigns before editing the document. Pin that
								// revision for a lost reply, not the assignment at recheck.
								submit({
									action: "confirm",
									request,
									body: input,
									assignmentVersion:
										input.assignee === task.assignee
											? task.assignmentVersion
											: input.taskVersion + 1,
								});
							}}
						>
							{asked
								? t("Confirm as a standing task")
								: t("Confirm standing task")}
						</button>
					</div>
				)}
			</footer>
		</section>
	);
}
