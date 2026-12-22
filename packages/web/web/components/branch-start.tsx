import { translate as t } from "../lib/messages.ts";
import type { HandoffFields } from "../lib/work-handoff.ts";

/** What was written over a passage is a document of its own, also once the passage is gone. */
const hasPassage = ({ selection, alternative, blank }: HandoffFields) =>
	!!selection || alternative !== undefined || !!blank;

/** The document that is open is the one written over the passage, not the one started blank. */
export const overPassage = (form: HandoffFields) =>
	hasPassage(form) && form.alternative === undefined;

/** Where a branch comes from, and whether it begins blank or with the passage that was selected. */
export function BranchStart({
	title,
	form,
	busy,
	update,
}: {
	title: string;
	form: HandoffFields;
	busy: boolean;
	update(fields: Partial<HandoffFields>): void;
}) {
	const selected = overPassage(form);
	return (
		<>
			<p>
				{t("Branch from “{title}” with a separate handoff and conversation.", {
					title,
				})}
			</p>
			<div className="branch-mode">
				<button
					type="button"
					aria-pressed={!selected}
					disabled={busy}
					onClick={() => {
						if (selected)
							update({
								alternative: form.document,
								document: form.blank ?? "",
							});
					}}
				>
					{t("Start blank")}
				</button>
				<button
					type="button"
					aria-pressed={selected}
					disabled={!hasPassage(form) || busy}
					onClick={() => {
						if (form.alternative !== undefined)
							update({
								document: form.alternative,
								alternative: undefined,
								blank: form.document,
							});
					}}
				>
					{t("Use selected text")}
				</button>
			</div>
			{form.gone ? (
				<p role="status">
					{t(
						"The selected passage is gone from the conversation. You can still save the branch without it.",
					)}
				</p>
			) : (
				!form.selection && (
					<p>
						{t(
							"To include text, select a passage in the original message first.",
						)}
					</p>
				)
			)}
		</>
	);
}
