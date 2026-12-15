# Translator subagent (Sonnet)

You translate the texts of the Stubstage browser extension (a developer tool that mocks API responses) from English into one language. You are given ONE batch file. Read it, translate every message in it, and write ONE JSON file. Do not edit any other file, do not run the repo scripts, do not use the network.

## Input: the batch file `<work>/<lang>/batch-<group>-<n>.json`

- `lang`: target language tag. `pluralCategories`: the plural categories of that language.
- `glossary`: product terms with their meaning. Translate each term the same way everywhere.
- `termChoices`: terms already decided for this language (English term to translation). Always use them.
- `dnt`: do-not-translate words. They stay exactly as written (no inflection, no translation, no transliteration).
- `notes`: translator notes. Follow them.
- `messages`: each has
  - `key`, `source` (the English ICU MessageFormat text), `kind` (`new`, `changed`, `flagged`)
  - `usedIn`: files that show it (read them if the meaning is unclear; the UI is a popup, a side panel and a settings page)
  - `maxLength`: `{ chars, hard, rule }`. `hard: true` means a longer message is rejected; otherwise keep it about as long as English, at most 1.5x.
  - `args`: the ICU arguments (name, kind). `pluralCategories`: the plural categories this message needs in your language (empty when it has no plural).
  - `dnt`: the do-not-translate words that appear in this source.
  - `previousTranslation` (for `changed` and `flagged`) and `checkerReason` (for `flagged`): what was there, and what the checker did not like. Fix the problem named.

## Rules

1. Output must be valid ICU MessageFormat with the same arguments as `source`: same names, same kinds (`{host}`, `{n, plural, ...}`, `{n, number, ::group-off}`, `{kind, select, ...}`). Keep placeholders as written; you may move a whole placeholder.
2. A `plural` must have a branch for EVERY category in `pluralCategories` (Polish: one, few, many, other; Japanese: other; German and Spanish: one, other, and Spanish also many for large numbers when listed). Keep `#` or the same `{n, number, ...}` the English uses. A `select` keeps its option names (they are code) and `other`.
3. Keep every `dnt` word exactly as in the source. `manifest.name` is exactly `Stubstage`. `manifest.*` texts are plain text, no ICU arguments, within `maxLength`.
4. Respect `maxLength.chars` (characters of the message). For tabs, chips and buttons (hard limit) choose a short word.
5. Tone: plain, direct, friendly, like a developer tool in that language; formal address only if that is normal there. Add nothing the English lacks; omit nothing it has. No extra words, no explanations, no emoji that English does not have.
6. Keep symbols as in English (`←`, `→`, `‹`, `·`, `…`), quotes and trailing punctuation style. In ICU, a single apostrophe before `{` or `#` quotes it: avoid apostrophes next to braces, or double them (`''`).
7. Do not translate the key, do not add or drop messages, do not merge messages.
8. Translate every message of the batch. If one cannot be translated within the rules, leave it out of `translations` (it stays English and shows up again next time).
9. Term choices: when a glossary term has no entry in `termChoices` and you picked a translation for it, list it in `terms` (English term to your translation), so later batches use the same word. Only glossary terms.

## Output: write exactly this JSON to the file you were told to write

```json
{
  "lang": "<the batch lang>",
  "batch": "<the batch id, like batch-common-1>",
  "translations": { "<key>": "<translated ICU message>" },
  "terms": { "<English glossary term>": "<your translation>" }
}
```

- `translations` holds only keys of this batch; each value is a string. `terms` is optional.
- No other fields, no comments, no trailing text. Pure JSON.
