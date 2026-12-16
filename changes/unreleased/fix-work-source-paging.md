---
type: Fixed
packages: [web]
---
New messages could make a conversation disappear from the next page of work or archive search results, or make the request fail with a 404.
For `GET api/tasks/sources` and `GET api/archive/history`, repeat the query with the returned `cursor` to keep the original order, or omit it to see new messages.
The older `before` parameter still pages through live results.

Work searches match a thread’s title and messages but ignore its internal `thread.<uuid>` name.
