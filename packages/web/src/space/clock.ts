/** Times and days of a Space in the host's zone. */

const formats = new Map<string, Intl.DateTimeFormat>();
function formatOf(zone: string): Intl.DateTimeFormat {
	const known = formats.get(zone);
	if (known) return known;
	const made = new Intl.DateTimeFormat("en-US", {
		timeZone: zone,
		year: "numeric",
		month: "numeric",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
	formats.set(zone, made);
	return made;
}

const partsAt = (at: Date, zone: string): Record<string, string> =>
	Object.fromEntries(
		formatOf(zone)
			.formatToParts(at)
			.map(({ type, value }) => [type, value]),
	);

/**
 * An ISO time as `1/31 07:20` on the clock of `zone`; a day alone, `2026-01-31`, as `1/31`. One of
 * another year than it is there now begins with its year: `2025/1/31`.
 */
export function whenOf(at: string, zone: string, now = new Date()): string {
	const { year: thisYear } = partsAt(now, zone);
	const told = (year: string | undefined, rest: string) =>
		year === thisYear ? rest : `${year}/${rest}`;
	if (at.length === 10)
		return told(
			at.slice(0, 4),
			`${Number(at.slice(5, 7))}/${Number(at.slice(8))}`,
		);
	const { year, month, day, hour, minute } = partsAt(new Date(at), zone);
	return told(year, `${month}/${day} ${hour}:${minute}`);
}

/** The day of an ISO time on the clock of `zone`, as `YYYY-MM-DD`; a day alone is itself. */
export function dayOf(at: string, zone: string): string {
	if (at.length === 10) return at;
	const { year, month = "", day = "" } = partsAt(new Date(at), zone);
	return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/** The day `days` days before a day, both `YYYY-MM-DD`. */
export function daysBefore(day: string, days: number): string {
	const at = new Date(`${day}T00:00:00Z`);
	at.setUTCDate(at.getUTCDate() - days);
	return at.toISOString().slice(0, 10);
}
