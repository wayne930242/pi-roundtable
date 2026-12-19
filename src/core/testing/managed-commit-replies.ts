import type { SQL, TransactionSQL } from "bun";

type Replies = WeakMap<TransactionSQL, () => Promise<void>>;
const active = new WeakMap<SQL, Replies>();

// A native stage can already have pinned the backend by the time the test
// selects a publication. Intercept that backend at checkout, not at commit.
export function observeCommitReplies(sql: SQL) {
	const reserve = sql.reserve;
	function intercept(client: SQL) {
		client.begin = new Proxy(client.begin, {
			async apply(start, context, [work]) {
				let reply: (() => Promise<void>) | undefined;
				const result = await Reflect.apply(start, context, [
					async (tx: TransactionSQL) => {
						const value = await work(tx);
						reply = active.get(sql)?.get(tx);
						return value;
					},
				]);
				await reply?.();
				return result;
			},
		});
	}
	intercept(sql);
	sql.reserve = async (...args) => {
		const client = await reserve.call(sql, ...args);
		intercept(client);
		return client;
	};
}

// Hold or lose only the response of a real, successful COMMIT. Select the
// transaction from the source callback, not by counting unrelated commits.
export function commitReplies(sql: SQL) {
	const replies: Replies = new WeakMap();
	active.set(sql, replies);
	return {
		replies,
		[Symbol.dispose]() {
			active.delete(sql);
		},
	};
}
