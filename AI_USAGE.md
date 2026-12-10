# AI usage

GitHub Copilot was used as a coding assistant for repository inspection, implementation, tests, and documentation. The human submitter remains responsible for reviewing and operating the result.

## Scope

- Used the assistant to map existing server code to the Stage 1-6 acceptance brief.
- Used it to complete package scripts, browser shell, reconnect/offline behavior, load-test coverage, and public-submission documentation.
- Used existing project patterns and server-owned authorization and ordering logic rather than inventing a separate client permission model.

## Review boundary

No AI-generated behavior is considered verified until the repository's automated tests and a real server run pass. AI-generated code should be reviewed for database migrations, role boundaries, invite handling, WebSocket revocation, and browser mutation replay before production use.