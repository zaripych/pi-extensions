# pi-review

Pi extension that provides a `/review` command for background code review. Each reviewer gets a fresh context window, read-only tools, a structured review rubric, and an isolated snapshot in a reusable Git worktree. Completed reviews appear after foreground work settles.

Run `/review-cancel` to select and cancel an active review.

Use `/skill:review-author` to create repository-specific `*.review.md` instructions from supplied review rules and anti-pattern documentation.
