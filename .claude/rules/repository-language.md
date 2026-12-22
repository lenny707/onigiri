# Language of the repository

All text in the repository is in English: documentation, rules, agent roles, interface, logs, error messages, tests and test data, script and hook output, session journals.

- `npm run lint` fails on Cyrillic letters in repository files (`scripts/lint-policy.mjs`). Translate the text rather than excluding the file.
- When a test needs non-ASCII input, use other characters: `CAFÉ`, or escapes such as `\u0442`.
- Talk to the user in the language they write in.
