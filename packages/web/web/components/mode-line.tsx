import { useState } from "react";
import type { RoomMode } from "../../src/api-types.ts";
import { useConfig } from "../lib/config.ts";
import { translate as t } from "../lib/messages.ts";
import { changeMode } from "../lib/modes.ts";
import { askRoomConfirm } from "../lib/room-confirm.ts";
import { Sheet } from "./sheet.tsx";

type Which = "yolo" | "longRunning";

/** The one line under a conversation's header that says which modes are on; it opens the sheet that turns each off. */
export function ModeLine(props: {
	room: string;
	name: string;
	mode: RoomMode | undefined;
	/** How many held actions yolo approved here. */
	approved: number;
}) {
	const { room, name, mode } = props;
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState<Which>();
	const switches = useConfig().app?.modes !== false;
	const on = !!mode && (mode.yolo || mode.longRunning);
	if (!on && !open) return null;
	const inherited = mode?.inheritedFrom;
	const rows: { which: Which; label: string; about: string }[] = [
		{
			which: "yolo",
			label: t("Yolo"),
			about: t("Held actions are approved without asking."),
		},
		{
			which: "longRunning",
			label: t("Long-running"),
			about: t("Turns go on past their time limit."),
		},
	];
	const press = async (which: Which) => {
		if (which === "yolo" && !mode?.yolo) {
			setOpen(false);
			askRoomConfirm({ kind: "yolo", room, name, restoreFocus: () => null });
			return;
		}
		setBusy(which);
		await changeMode(room, { [which]: !mode?.[which] });
		setBusy(undefined);
	};
	return (
		<>
			{on ? (
				<button
					type="button"
					className="steady-mode"
					aria-haspopup="dialog"
					onClick={() => setOpen(true)}
				>
					{rows
						.filter((row) => mode[row.which])
						.map((row) => (
							<span key={row.which} data-mode={row.which}>
								{row.label}
							</span>
						))}
					<small>{t("On")}</small>
				</button>
			) : null}
			<Sheet
				open={open}
				title={t("Modes of this conversation")}
				onClose={() => setOpen(false)}
			>
				{inherited !== undefined ? (
					<p className="meta">
						{t("Inherited from {name}", { name: inherited })}
					</p>
				) : null}
				<ul className="steady-modes">
					{rows
						.filter((row) => switches || mode?.[row.which])
						.map((row) => {
							const active = mode?.[row.which] === true;
							return (
								<li key={row.which}>
									<button
										type="button"
										aria-pressed={active}
										disabled={inherited !== undefined || busy === row.which}
										onClick={() => press(row.which)}
									>
										<span>
											<strong>{row.label}</strong>
											<small>
												{row.about}
												{row.which === "yolo" && active && props.approved > 0
													? ` · ${t("{count} approved", { count: props.approved })}`
													: ""}
											</small>
										</span>
										<span className="steady-switch">
											{active ? t("Turn off") : t("Turn on")}
										</span>
									</button>
								</li>
							);
						})}
				</ul>
			</Sheet>
		</>
	);
}
