import type { CampaignRecord } from "../../src/api-types.ts";
import { translate as t } from "../lib/messages.ts";

export function CampaignHint({
	record,
	repeat,
}: {
	record: CampaignRecord;
	repeat: boolean;
}) {
	return (
		<div className="campaign-hint">
			<div>
				{t(
					"Follow up in campaign {number} for existing evidence only. The work won’t run again.",
					{ number: record.number },
				)}
			</div>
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
