---
type: Added
packages: [core, web]
---
Standing tasks can now run on the last occurrence of a weekday each month, such as the last Friday at 16:00. The new `StandingRecurrence` type and the Web API accept `{ "kind": "monthly-last-weekday", "weekday": "fri", "time": "16:00" }` as a schedule. The task keeps the time zone in effect at confirmation.
