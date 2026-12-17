---
type: Added
packages: [core, web]
---
`TaskLedgerView.listPage({ limit: 25 })` and `GET api/tasks?limit=25` return up to 25 tasks at a time, with or without a search query.
Choose a `limit` from 1 to 100 and send the workspace’s `x-task-principal` header on each web request.
When `more` is true, repeat the same filters with the returned `cursor` to read the next page.
`list()` and requests without `limit` or `cursor` still return the full list of matches.
