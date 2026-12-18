---
type: Fixed
packages: [core, web]
---
The Pi `task_search` tool returns up to 10 tasks at a time (`limit` 1–100) with `more` and a `cursor`; repeat the same `query` and `status` with the cursor to read the next page. A coordinator checking a standing request for duplicate work now reads every page, so a completed match after the first page is no longer missed, and a search whose reader was lost or switched is refused.

Later pages of a task search (`TaskLedgerView.listPage`, `GET api/tasks`, `task_search`) keep the message and file-name matches of the first page and each session's preview, message count and file name. Messages and files saved after the first page, or still being saved when it was read, appear when you search again without the cursor.
