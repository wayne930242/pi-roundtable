/** What a log line may say of an error: its name and, from the database, the SQL code. Never its text, which may quote a note. */
export function errorKind(error: unknown): { error: string; code?: string } {
	if (!(error instanceof Error)) return { error: "unknown" };
	const { name, errno } = error as Error & { errno?: unknown };
	return {
		error: name,
		...(typeof errno === "string" &&
			/^[0-9A-Z]{5}$/.test(errno) && { code: errno }),
	};
}
