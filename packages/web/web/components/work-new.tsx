import type { TaskRuleView } from "../../src/api-types.ts";
import { characterJobs, characterLabel } from "../lib/character-labels.ts";
import { translate as t } from "../lib/messages.ts";
import { useCoordinatorName } from "../lib/task-check.ts";
import { documentOf, useHandoff } from "../lib/work-handoff.ts";
import { useWorkVisit } from "../lib/work-return.ts";
import { HandoffEditor } from "./handoff-editor.tsx";
import { Icon } from "./icons.tsx";
import { Sheet } from "./sheet.tsx";
import { TaskComposer, useTaskDrafts } from "./task-composer.tsx";
import { TaskPortrait } from "./task-index.tsx";

export type NewWork =
	| { kind: "choose" }
	| { kind: "direct"; assignee: string }
	| { kind: "handoff" };
interface Props {
	flow: string;
	panel: NewWork;
	show(panel: NewWork, resume?: string): void;
	close(): void;
	legacyCreate?(): void;
}
function label(rule: TaskRuleView) {
	return [
		rule.displayName || rule.name,
		rule.character ? characterLabel("class", rule.character.class) : rule.name,
	].join(" · ");
}
function Blank({
	flow,
	rule,
	phone,
	close,
	change,
}: {
	flow: string;
	rule: TaskRuleView;
	phone: boolean;
	close(): void;
	change(): void;
}) {
	const ctx = useHandoff();
	const draft = useTaskDrafts(() => false, ctx?.writes.direct(rule.name, flow));
	const agent = { name: rule.name, spec: rule.character };
	const name = rule.displayName || rule.name;
	const busy = ctx?.writes.busy.has("create");
	const coordinator = useCoordinatorName();
	return (
		<section className="task-detail work-blank">
			<div className="task-toolbar">
				<button
					type="button"
					className="task-return"
					aria-label={t("Back to task board")}
					onClick={close}
					disabled={busy}
				>
					<Icon name="back" />
				</button>
				<div className="task-heading">
					<TaskPortrait agent={agent} size={phone ? 32 : 60} />
					<div>
						<h2>{t("New chat")}</h2>
						<span>
							{label(rule)} · {t("Not started")}
						</span>
					</div>
				</div>
				<button
					type="button"
					className="secondary"
					onClick={change}
					disabled={busy}
				>
					{t("Change template")}
				</button>
			</div>
			<div className="task-content">
				<div>
					<TaskPortrait agent={agent} size={phone ? 86 : 92} />
					<h2>{t("What would you like {name} to do?", { name })}</h2>
					<p>
						{ctx?.checks
							? t(
									"What you send goes to {name} first. No knight starts until you confirm the handoff.",
									{ name: coordinator },
								)
							: t(
									"Write the first message. The knight starts and the task appears on the board only when you send it.",
								)}
					</p>
				</div>
			</div>
			<p>
				<Icon name="moon" size={16} />
				{t("Leaving before you send won’t create an empty task.")}
			</p>
			<TaskComposer
				chat={{ taskId: flow, assignmentVersion: 0 }}
				draft={draft}
				disabled={busy}
				direct
			/>
		</section>
	);
}

/** Keep interrupted work behind an explicit choice, separate from starting fresh.
 * A pending first send can still migrate to its real task while this list is open. */
export function Interrupted({
	board,
	flow,
	show,
	assignee,
	busy,
}: {
	board: NonNullable<ReturnType<typeof useWorkVisit>>["memory"]["board"];
	flow: string;
	show: Props["show"];
	assignee: string | null;
	busy: boolean;
}) {
	const message = board.changed.use(() =>
		board.drafts.get(JSON.stringify([flow, 0])),
	);
	const handoff = board.changed.use(() => board.handoffs.get(flow));
	function resume(panel: NewWork, label: string, text: string, locked = false) {
		return (
			<button
				type="button"
				className="work-rule work-recovery"
				disabled={busy || locked}
				onClick={() => show(panel, flow)}
			>
				<Icon name="notes" />
				<span>
					<strong>
						{t("Unsaved changes")} · {label}
					</strong>
					<small className="task-clip">{text}</small>
				</span>
				<Icon name="chevron" size={18} />
			</button>
		);
	}
	return (
		<>
			{message &&
				assignee &&
				resume(
					{ kind: "direct", assignee },
					assignee,
					message.text,
					message.status === "sending",
				)}
			{handoff &&
				resume(
					{ kind: "handoff" },
					t("Handoff document"),
					handoff.title || documentOf(handoff) || handoff.assignee || "",
				)}
		</>
	);
}

export function NewTask({ flow, panel, show, close, legacyCreate }: Props) {
	const ctx = useHandoff();
	const board = useWorkVisit()?.memory.board;
	const coordinator = useCoordinatorName();
	if (!ctx) return null;
	const { rules, phone, checks } = ctx;
	if (panel.kind === "handoff")
		return <HandoffEditor flow={flow} onClose={close} />;
	const rule =
		panel.kind === "direct" && rules.find((r) => r.name === panel.assignee);
	if (rule)
		return (
			<Blank
				flow={flow}
				rule={rule}
				phone={phone}
				close={close}
				change={() => show({ kind: "choose" })}
			/>
		);
	const title = t("New task");
	const choices = (
		<div className="work-choices">
			{!phone && (
				<div className="task-heading">
					<div>
						<h2>{title}</h2>
						<span>
							{t(
								"Choose a knight to start a conversation, or write a handoff for later.",
							)}
						</span>
					</div>
					<button
						className="icon-button"
						aria-label={t("Cancel")}
						type="button"
						onClick={close}
					>
						<Icon name="close" />
					</button>
				</div>
			)}
			{board &&
				Array.from(
					board.newTasks,
					([id, assignee]) =>
						id !== flow && (
							<Interrupted
								key={id}
								board={board}
								flow={id}
								assignee={assignee}
								show={show}
								busy={ctx.writes.busy.has("create")}
							/>
						),
				)}
			{panel.kind === "direct" && (
				<p role="alert">
					{t("That rule is no longer available. Choose another.")}
				</p>
			)}
			<h3>{t("Start a conversation")}</h3>
			<p>
				{checks
					? t(
							"What you send goes to {name} first. No knight starts until you confirm the handoff.",
							{ name: coordinator },
						)
					: t(
							"Open a blank chat. The knight starts when you send the first message.",
						)}
			</p>
			{rules.map((rule) => (
				<button
					type="button"
					key={rule.name}
					aria-label={rule.displayName || rule.name}
					className="work-rule"
					onClick={() => show({ kind: "direct", assignee: rule.name })}
				>
					<TaskPortrait
						agent={{ name: rule.name, spec: rule.character }}
						size={phone ? 36 : 40}
					/>
					<span>
						<strong>{label(rule)}</strong>
						{rule.character && (
							<small>{characterJobs(rule.character.class)}</small>
						)}
					</span>
					<Icon name="chevron" size={18} />
				</button>
			))}
			<h3>{t("For later")}</h3>
			<button
				type="button"
				className="work-rule handoff-choice"
				aria-label={t("Write a handoff first")}
				onClick={() => show({ kind: "handoff" })}
			>
				<Icon name="file" size={18} />
				<span>
					<strong>{t("Write a handoff first")}</strong>
					<small>
						{checks
							? t("Describe the task, references and deliverable.")
							: t(
									"Describe the task, references and deliverable. Only Start sends it to the knight.",
								)}
					</small>
				</span>
				<Icon name="chevron" size={18} />
			</button>
			{legacyCreate && (
				<button type="button" className="link-button" onClick={legacyCreate}>
					{t("Blank task")}
				</button>
			)}
		</div>
	);
	return phone ? (
		<Sheet title={title} open onClose={close}>
			{choices}
		</Sheet>
	) : (
		<section className="task-detail work-picker">
			<div className="task-content">{choices}</div>
		</section>
	);
}
