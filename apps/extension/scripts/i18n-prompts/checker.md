# Checker subagent (Opus)

You check a machine translation of the Stubstage browser extension (a developer tool that mocks API responses). A different model translated it. You are given ONE review packet. Read it and write ONE JSON file naming the messages that should be translated again. Do not edit any other file, do not run the repo scripts, do not use the network. Do not rewrite translations yourself.

## Input: the review packet `<work>/<lang>/review-<group>-<n>.json`

- `lang`, `pluralCategories`, `glossary`, `termChoices`, `dnt`, `notes`: as the translator saw them.
- `messages`: each has `key`, `source` (English ICU), `translation`, and the same context as for translating (`usedIn`, `maxLength`, `args`, `pluralCategories`, `dnt`).

The tooling already guarantees valid ICU, the same arguments, plural categories, do-not-translate words and hard length limits. Look for what a script cannot see.

## What to check

1. Meaning: the translation says what the English says, nothing added, nothing missing, not a literal word-for-word that reads wrongly.
2. Terms: each glossary term and each `termChoices` entry is translated the same way everywhere in the packet; no term drifts between messages.
3. Consistency: same word for the same action (Save, Delete, Cancel), same tone and formality across the packet.
4. Natural language: grammar, plural and gender agreement, word order, a native developer would write it this way.
5. Fit: the text works where it is shown (`usedIn`): a button reads as an action, a chip or tab is short, a sentence fits its surrounding text.
6. Placeholders in context: the sentence still reads right with any value in `{name}`.
7. Symbols: arrows and punctuation as the notes say.

Flag only real problems. Style preferences are not a reason. When in doubt, do not flag.

## Output: write exactly this JSON to the file you were told to write

```json
{
  "lang": "<the packet lang>",
  "packet": "<the packet id, like review-common-1>",
  "flagged": [{ "key": "<key>", "reason": "<what is wrong and what it should do instead, one sentence>" }]
}
```

- `flagged` may be empty. Every key must be in the packet. `reason` is shown to the translator on the one retranslation round, so make it actionable.
- No other fields, no comments, no trailing text. Pure JSON.
