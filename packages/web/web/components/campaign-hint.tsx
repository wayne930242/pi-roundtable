import type { CampaignRecord } from "../../src/api-types.ts";
import { translate as t } from "../lib/messages.ts";
import { fixedAssignee } from "../lib/task-board-model.ts";
import { useHandoff } from "../lib/work-handoff.ts";

export function CampaignHint({
	record,
	repeat,
}: {
	record: CampaignRecord;
	repeat: boolean;
}) {
	const book = useHandoff();
	return (
		<div className="campaign-hint">
			<div>
				{t(
					"Follow up in campaign {number} for existing evidence only. The work won’t run again.",
					{ number: record.number },
				)}
			</div>
			{book && fixedAssignee(book, record.agent) && (
				<div>{t("Assign another knight before starting a new campaign.")}</div>
			)}
			{repeat && (
				<div>
					{t(
						"A new run starts campaign {next} with current data. Campaign {number} and its closing stay on file.",
						{ next: record.total + 1, number: record.number },
					)}
				</div>
			)}
		</div>
	);
}
