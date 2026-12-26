/** An error the API answered, with the field it names when the refusal is about one. */
export class ApiFailure extends Error {
	readonly field: string | undefined;
	/** The HTTP status the API answered. */
	readonly status: number | undefined;
	/** The error body, for a caller that reads more than the message (a conflict names the file as it is now). */
	readonly body: unknown;
	constructor(
		message: string,
		field?: string,
		status?: number,
		body?: unknown,
	) {
		super(message);
		this.name = "ApiFailure";
		this.field = field;
		this.status = status;
		this.body = body;
	}
}
