---
type: Added
packages: [core, web]
---
Standing tasks can now run on the last occurrence of a weekday each month, such as the last Friday at 16:00. The Web API accepts `{ "kind": "monthly-last-weekday", "weekday": "fri", "time": "16:00" }` and keeps the time zone in effect at confirmation.
