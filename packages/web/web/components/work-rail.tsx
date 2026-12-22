import type { ReactNode } from "react";
import { translate as t } from "../lib/messages.ts";
import { Sheet } from "./sheet.tsx";
import { Loading } from "./states.tsx";
import { WaitingButton } from "./waiting-button.tsx";
import { type LeaveIndex, WorkFooter } from "./work-menu.tsx";
import { useWorkSheet } from "./work-sheet.tsx";

/** Forward can reach the entry menu before the index carrying its rows is ready. */
function PendingEntries({ error }: { error?: string }) {
	const sheet = useWorkSheet("entries");
	if (!sheet.open) return null;
	return (
		<Sheet open immediate title={t("More entries")} onClose={sheet.dismiss}>
			{error ? <p role="alert">{error}</p> : <Loading />}
		</Sheet>
	);
}

/** A failed task read must not take away unrelated global navigation. */
export function WorkRail({
	phone,
	error,
	refresh,
	children,
	leave,
	steady,
}: {
	phone: boolean;
	error?: string;
	refresh(): void;
	children: ReactNode;
	leave: LeaveIndex;
	/** The shell has its own way to everything else. */
	steady?: boolean;
}) {
	return (
		<div className="task-workspace work-rail" data-phone={phone || undefined}>
			{children || (
				<div className="task-index work-index" data-quick>
					<div className="work-scroll">
						<WaitingButton work="index" />
						{error ? (
							<p role="alert">
								{error}{" "}
								<button type="button" onClick={refresh}>
									{t("Refresh tasks")}
								</button>
							</p>
						) : (
							<Loading />
						)}
					</div>
					{!steady && (
						<>
							<PendingEntries error={error} />
							<WorkFooter leave={leave} />
						</>
					)}
				</div>
			)}
		</div>
	);
}
