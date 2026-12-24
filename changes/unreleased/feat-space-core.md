---
type: Added
packages: [core]
---
For plugins: `COMPLETIONS.complete` takes `images`, up to two PNG or JPEG pictures of together at most 2 MiB, each a `CompletionImage`. The answer is then a `CompletionWithImages`, whose `sawImages` says whether the model that answered was given the pictures; a model that takes none answers from the text alone. A request without pictures works as before, and its type is `CompletionRequest`. If you replace `COMPLETIONS` and your `complete` has a parameter without a type, write `request: CompletionRequest`, because TypeScript can no longer infer it.

For plugins: `SCHEDULE_RUNS`, a `ScheduleRuns`, runs a recurring schedule once, now, and leaves its next run as it is. The scheduler starts it at its next check, as the schedule's creator and after its precheck. `request` answers with a `ScheduleRunAnswer`, whose `ScheduleRunRefusal` is a code such as `paused` or `running`; the same request id always gets the same answer and never a second run. `find` gives the `ScheduleRunRequest` and what became of it. The service does not check who asks: call it only for a person who may change the schedule.
