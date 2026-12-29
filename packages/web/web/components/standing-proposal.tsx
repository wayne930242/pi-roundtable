import type { CampaignRow, StandingRequestView } from "../../src/api-types.ts";
import { useCampaignRecord } from "../lib/campaign-history.ts";
import { useConfig } from "../lib/config.ts";
import { when } from "../lib/format.ts";
import { translate as t } from "../lib/messages.ts";
import type { useStandingProposal } from "../lib/standing-proposal.ts";
import { installStandingStyle } from "../lib/standing-style.ts";
import { currentAssignment } from "../lib/task-board-model.ts";
import { failureOf, useCoordinatorName } from "../lib/task-check.ts";
import { useHandoff } from "../lib/work-handoff.ts";
import { useKnight } from "./campaign-history.tsx";
import { Icon } from "./icons.tsx";
import {
	OtherOpenCampaigns,
	useProposalCampaigns,
} from "./standing-campaigns.tsx";
import { StandingEditor } from "./standing-editor.tsx";
import { StandingPreview, useUnfinished } from "./standing-preview.tsx";

type Model = NonNullable<ReturnType<typeof useStandingProposal>>;

export function standingReview(model?: Model) {
	return (
		model?.editing && (
			<StandingEditor
				key={model.editing.id}
				state={model.state}
				request={model.editing}
				close={model.close}
				check={model.check}
			/>
		)
	);
}
function Proposal({
	model,
	row,
	campaigns,
}: {
	model: Model;
	row: StandingRequestView;
	campaigns?: CampaignRow[];
}) {
	const { state, open, canPreview } = model;
	const { timeZone } = useConfig();
	const phone = useHandoff()?.phone;
	const agent = useKnight(row.agent);
	const coordinator = useKnight(row.review?.agent ?? null);
	const { record: origin } = useCampaignRecord(
		state.grant,
		state.cause,
		state.task,
		canPreview && row.conversationId ? row.conversationId : undefined,
	);
	const { items } = useUnfinished(
		state,
		origin && !origin.closed ? origin : undefined,
	);
	const reviewed = row.review;
	const { check } = state.task;
	const looked = check?.request === row.id ? check : undefined;
	const failed = looked?.state === "failed" && looked;
	const writes = useHandoff()?.writes;
	const name = useCoordinatorName();
	return (
		<>
			<article className="standing-request">
				<header>
					<Icon name="refresh" size={18} />
					<strong>{t("Standing request")}</strong>
					<span>
						{reviewed
							? t("Your decision")
							: failed
								? t("The check did not finish")
								: t("Awaiting review")}
					</span>
					<small>
						{origin &&
							`${t("Campaign {number}", { number: origin.number })} · `}
						{row.agent === null
							? t("Requested by you")
							: t("Proposed by {name} via rt", { name: agent.name })}{" "}
						·{" "}
						<time dateTime={row.createdAt}>
							{when(row.createdAt, timeZone)}
						</time>
					</small>
				</header>
				<dl>
					{row.agent !== null && (
						<>
							<dt>{t("Reason")}</dt>
							<dd>{row.reason}</dd>
							<dt>{t("Suggested schedule")}</dt>
							<dd>{row.suggestedSchedule}</dd>
							<dt>{t("Future work")}</dt>
							<dd>{row.futureWork}</dd>
						</>
					)}
					{reviewed ? (
						<>
							<dt>
								{t("Duplicate check by {name}", { name: coordinator.name })}
							</dt>
							<dd>{reviewed.duplicateCheck}</dd>
						</>
					) : (
						<>
							<dt>{t("Duplicate check")}</dt>
							<dd>
								{failed
									? failureOf(failed, name)
									: t("Waiting for the coordinator’s check and draft.")}
							</dd>
						</>
					)}
				</dl>
				<div className="standing-actions">
					{failed && writes && (
						<button
							type="button"
							disabled={writes.busy.has(`task:${state.task.id}`)}
							onClick={() => void writes.check.retry()}
						>
							{t("Try again")}
						</button>
					)}
					{reviewed && canPreview && (
						<button
							type="button"
							disabled={state.busy}
							onClick={() => open(row)}
						>
							{t("Review and confirm")}
						</button>
					)}
					{row.agent !== null && (
						<button
							type="button"
							className="secondary"
							disabled={state.busy}
							onClick={() => state.submit({ action: "refuse", request: row })}
						>
							{t("Keep as a regular task")}
						</button>
					)}
					{row.agent === null && (
						<button
							type="button"
							className="secondary"
							disabled={state.busy}
							onClick={() => state.submit({ action: "cancel", request: row })}
						>
							{looked?.fresh ? t("Cancel this task") : t("Cancel request")}
						</button>
					)}
					<small>
						{t(
							"A request does not activate schedules, reassign work or merge tasks.",
						)}
					</small>
				</div>
			</article>
			{!!items?.length && (
				<>
					{origin && currentAssignment(state.task, origin) && (
						<p className="standing-note">
							<Icon name="moon" size={16} />
							{t(
								"The requesting campaign can continue work but cannot close while items remain unfinished and the decision is pending.",
							)}
						</p>
					)}
					<details className="standing-origin" open={!phone}>
						<summary>
							{t("Unfinished in the requesting campaign ({count})", {
								count: items.length,
							})}
						</summary>
						<StandingPreview items={items} />
					</details>
				</>
			)}
			<OtherOpenCampaigns open={campaigns} origin={row.conversationId} />
		</>
	);
}
export function visibleRequests(
	rows: StandingRequestView[] | undefined,
	cid?: string,
) {
	return cid
		? rows?.filter(
				(row) => row.conversationId === cid || row.conversationId === null,
			)
		: rows;
}
export function StandingProposal({
	model,
	cid,
	closed,
}: {
	model: Model;
	cid?: string;
	closed?: boolean;
}) {
	installStandingStyle();
	const { state, failed, rows, check, origin, retryId } = model;
	const current = visibleRequests(rows, cid);
	const { open } = useProposalCampaigns(
		state,
		model.canPreview &&
			state.task.sessions.length > 1 &&
			!!current?.some((row) => row.conversationId !== null),
	);
	return (
		<div className="standing-proposals">
			{state.notice && <p role="status">{state.notice}</p>}
			{failed ? (
				<p role="alert">{t("Standing requests unavailable.")}</p>
			) : !current ? (
				<p role="status">{t("Loading…")}</p>
			) : current.length ? (
				current.map((row) => (
					<Proposal
						key={`${row.id}:${row.version}`}
						model={model}
						row={row}
						campaigns={open}
					/>
				))
			) : (
				!closed &&
				origin !== undefined && (
					<button
						className="secondary"
						type="button"
						key={retryId ?? origin ?? "new"}
						disabled={state.busy}
						onClick={() =>
							state.submit({
								action: "request",
								body: {
									requestId: retryId ?? crypto.randomUUID(),
									...(origin && { conversationId: origin }),
								},
							})
						}
					>
						<Icon name="refresh" size={16} />
						{retryId ? t("Retry request") : t("Request standing task")}
					</button>
				)
			)}
			{check && (
				<button type="button" className="secondary" onClick={check}>
					{t("Check decision")}
				</button>
			)}
			{(failed || !!current?.length) && (
				<button type="button" className="link-button" onClick={state.refresh}>
					{t("Refresh requests")}
				</button>
			)}
		</div>
	);
}
