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

/** An ISO time as `1/31 07:20` on the clock of `zone`; a day alone, `2026-01-31`, as `1/31`. */
export function whenOf(at: string, zone: string): string {
	if (at.length === 10)
		return `${Number(at.slice(5, 7))}/${Number(at.slice(8))}`;
	const parts = Object.fromEntries(
		formatOf(zone)
			.formatToParts(new Date(at))
			.map(({ type, value }) => [type, value]),
	);
	return `${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`;
}

/** The day `days` days before a day, both `YYYY-MM-DD`. */
export function daysBefore(day: string, days: number): string {
	const at = new Date(`${day}T00:00:00Z`);
	at.setUTCDate(at.getUTCDate() - days);
	return at.toISOString().slice(0, 10);
}
