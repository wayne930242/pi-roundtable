import type { Tone } from "../../../../src/space/types.ts";
import { Icon, type IconName } from "../../../components/icons.tsx";
import { translate as t } from "../../../lib/messages.ts";
import type { PartView } from "../registry.tsx";

/** Small parts that mark something: a line, how far something is, a word that stands out, a remark. */

export const DividerPart = () => <hr className="space-line" />;

/** How much of the most this is; none while either is not known. */
function shareOf(value: unknown, most: unknown): number | undefined {
	if (typeof value !== "number" || typeof most !== "number" || most <= 0)
		return undefined;
	const share = (value / most) * 100;
	// What is not done yet is not told as done.
	return share < 100 ? Math.floor(share + 1e-9) : Math.round(share);
}

export function ProgressPart(props: PartView<"Progress">) {
	const { label, value } = props;
	// A most that is read from the page and is not there is no most of 100.
	const share = shareOf(value, "max" in props ? props.max : 100);
	const drawn = Math.min(100, Math.max(0, share ?? 0));
	const told = share === undefined ? "—" : `${share}%`;
	return (
		<>
			<p className="space-share">
				{label ? <span>{label}</span> : null}
				<b>{told}</b>
			</p>
			<div
				className="space-meter"
				role="progressbar"
				aria-label={label ?? t("Progress")}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={share === undefined ? undefined : drawn}
				aria-valuetext={share === undefined ? undefined : told}
			>
				<i style={{ width: `${drawn}%` }} />
			</div>
		</>
	);
}

export const BadgePart = ({ text, tone = "plain" }: PartView<"Badge">) =>
	text ? (
		<span className="space-badge" data-tone={tone}>
			{text}
		</span>
	) : null;

const ICONS: Record<Tone, IconName> = {
	plain: "bell",
	good: "check",
	warn: "schedules",
	bad: "warning",
};
export const NoticePart = ({
	title,
	text,
	tone = "plain",
}: PartView<"Notice">) =>
	title || text ? (
		<div className="space-notice" role="note" data-tone={tone}>
			<Icon name={ICONS[tone]} />
			<p>
				{title ? <b>{title}</b> : null}
				{text}
			</p>
		</div>
	) : null;
