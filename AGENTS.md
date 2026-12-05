# Agent Guide

This file tells agents how to work in this repository. Read the code
invariants before you change code. Read the commit rules before you run
`git commit`.

## Code invariants

These rules come from the original project specification. The code
enforces them, and new code must keep them. Do not weaken a rule without
a matching change to the tests.

1. Org files are the only data store. Do not add a database or a parallel
   persistence model.
2. The Org writer makes the smallest possible text change. It replaces,
   deletes, inserts, or moves one exact `CLOCK:` line. It never reformats
   or reserializes unrelated Org content. It never uses a full-document
   Org serializer.
3. A mutation compares the expected file revision with the file on disk
   and rejects the write on a mismatch. Never silently overwrite a
   revision conflict.
4. The API never accepts arbitrary file paths from the browser. Org files
   are configured on the server and exposed to the browser as opaque file
   IDs.
5. A visible heading title is not a stable identifier. Store and send the
   opaque heading ID.
6. A rename and a reassignment are different operations. A rename changes
   only the title text of one heading line. A reassignment moves the clock
   line to another heading.
7. Keep the Org writer independent of the web layer. Test it without the
   API.

## Writer test rules

Every test for the Org writer asserts four things:

1. The requested change happened.
2. Reparsing the output gives the expected clock data.
3. Unrelated parts of the file are byte-for-byte unchanged.
4. A stale or ambiguous locator produces no write.

## One change per commit

1. Group changes by feature. One commit carries one feature or one fix.
2. Never mix unrelated changes in one commit. Create one commit per feature.
3. Stage only the files that belong to the change. Leave unrelated files
   unstaged.
4. Never commit generated files, editor state, or local configuration. Check
   `.gitignore` first. If a local artifact is not ignored, ask before you add
   a new ignore pattern.

## Commit message

1. Write the subject line in the imperative mood. Say what the commit does:
   "Add a debug panel", not "Added" or "Adds".
2. Keep the subject line under 60 characters. Do not end it with a period.
3. Add exactly one paragraph of description below the subject. Keep it short.
   Three sentences are enough for most changes. Separate the paragraph from
   the subject with one blank line.
4. Write the message in simple English. Use short sentences, active voice,
   and simple tenses. Name the actor. Do not use contractions.
5. Say why the change is needed, then what it does. Do not list every file.
   Do not describe the code line by line.
6. Do not add AI credits, tool names, or "Generated with" footers.

## Message patterns

Use these patterns as a starting point. Change the words, keep the shape.

For a new feature:

```text
Add <feature>

<User needs this because ...>. Add <what you built>. <One sentence about
how it behaves or how it is enabled.>
```

For a bug fix:

```text
Fix <what was broken>

<What happened before, in one sentence.>. <What the cause was.>. <What the
code does now.>.
```

For a dependency or tooling change:

```text
<Update/Replace/Bump> <thing>

<What failed or was outdated.>. <What you changed.>. <One sentence that
says the checks still pass.>
```

## Before you commit

1. Run the checks. The pre-commit hooks run them again, but catch failures
   early:

   ```bash
   uv run pytest
   uv run ruff check .
   uv run ruff format --check
   npm --prefix frontend run build
   ```

2. If a hook fails, fix the problem and commit again. Do not use
   `--no-verify` unless the user asks for it.
3. Do not sign commits. The user signs them later. Run `git commit` with
   `--no-gpg-sign`, and do not use `-S`.
4. Show the user the commit hash and subject after a successful commit.
