# Pronunciation candidate extraction (ADR-166)

From `enx-api/`, run:

```sh
go run ./cmd/wiktionary-build -pronunciation-only \
  -input=/path/raw-wiktextract-data.jsonl.gz -source-date=YYYY-MM-DD \
  -out=/path/pronunciation-candidates.jsonl
```

Use the original compressed Wiktextract export. This invocation needs no ECDICT,
network access or audio files. The dictionary invocation and SQLite format are
independent of this mode.

## JSONL version 1

Each candidate line contains:

- `key`: exact spoken-form key, using `wordform.PronunciationKey` (lowercase,
  straight apostrophes, spelling otherwise preserved). Missing means uncertain
  form eligibility. It must never be treated as the enclosing word's key.
- `file`: the source `audio` filename identifying the Commons recording. Commons
  resolution and licence verification happen downstream (#2327).
- `entry`: enclosing word, POS, etymology number and available sense glosses,
  tags, IDs and form/alternative-of relations. These are context, including for other-form recordings.
- `recording`: the original sound object, including any recording-local IPA,
  tags, accent, POS, sense, form and other evidence. Adjacent sounds and entry
  senses supply no recording-local evidence.

Without a `form` member, the enclosing word supplies the key. A literal form
restriction supplies only its own key, even if different from the enclosing word.
Empty, null or annotated restrictions (punctuation beyond apostrophes and
hyphens), and possible lists of forms (including those joined by `or` or `and`)
remain uncertain. The source
restriction remains in `recording` for later assessment. Candidate eligibility
here describes form only. Reliable pronunciation matching is downstream work.

Only English entries are processed, including entries without definitions.
Missing, null, blank or path-like audio identifiers are skipped. Invalid JSON,
missing English word or language code, invalid required field types and malformed
sound containers abort the extraction. Optional recording evidence is retained
as supplied, including unknown fields, for later validation.

Candidates appear in input entry/sound order, with the first occurrence of each
identical serialized candidate retained globally. JSON object keys in recording
evidence are sorted by the encoder. Array order, raw evidence values and entry
context participate in equivalence. Conflicting candidates sharing a key and
file remain distinct. The extractor streams input and retains a set of emitted
candidate identities for deduplication.

The final line is a provenance record with `format_version: 1`, `source_date`
(the supplied date), and `input_sha256` (hex SHA-256 of the original compressed
bytes). Consumers must require this record and the supported version. There is
no clock-derived field. Identical input and options produce identical bytes.
A matching SHA256SUMS entry beside the input must be valid and match the hash.
Corrupt or truncated gzip, cancellation, checksum mismatch and extraction errors
leave no output or temporary file. Publication uses a temporary file in the
output directory and an atomic, non-replacing link to the requested path.

## Commons metadata acquisition

The downstream snapshot builder can inject a `CommonsSource` and call
`Resolve(ctx, files)` with original candidate `file` keys. Success returns
one result per distinct original key, including aliases. A resolved result
contains the canonical Commons title and numeric page ID. An explicit missing
page has `UnavailableReason: "missing"`. Every other failure aborts the call.

`Original` holds the combined current Imageinfo and Videoinfo properties,
including raw extmetadata objects, description and media URLs, MIME and
metadata. Object membership distinguishes absent fields from explicit null,
empty strings and other values; numbers retain their JSON representation.
`Derivatives` contains the API's derivative objects for that same page ID,
including their own source URLs and supplied type/format evidence.
`DerivativesPresent` distinguishes absent evidence from explicit null;
an empty non-nil slice represents an empty array. The adapter does not
evaluate eligibility or licence obligations.

Requests use the Commons Action API with ten distinct titles per serial
batch, redirects enabled, maxlag 5, and a project/contact User-Agent.
Imageinfo and Videoinfo request original metadata and API-listed derivatives.
Continuation tokens are followed until exhausted; conflicting evidence,
repeated tokens and unexplained omissions fail the acquisition.
Each request has a 20-second timeout and at most three attempts. Network
errors, HTTP 429/5xx, maxlag and ratelimited responses use exponential
backoff (one and two seconds), extended by Retry-After when supplied.
A wait exceeding two minutes aborts the acquisition. HTTP transport and
context-aware waiting are injectable. No media files are fetched.

## Preparing a replayable snapshot

Run the snapshot command from `enx-api/`.

```sh
go run ./cmd/wiktionary-build -pronunciation-snapshot \
  -input=/path/pronunciation-candidates.jsonl \
  -out=/path/pronunciation-snapshot.jsonl
sha256sum /path/pronunciation-snapshot.jsonl
```

This mode takes the source date from the candidate footer and checks a matching
candidate entry in `SHA256SUMS` when present. It queries Commons metadata and
writes the snapshot atomically to a new path. It downloads no audio.

Snapshot version 1 contains one outcome per original candidate `file` in
ascending byte order, including files from keyless candidates. Every outcome contains
`file`, `title` and `status`. Resolved Commons files also carry `page_id`.
`missing` is explicit source absence. `unsupported` is a resolved file with
ineligible evidence. Both have a `reason`. `available` carries the original
`url`, `format` (`mp3`, `wav` or `ogg`), `description_url`, `license`,
`license_url` and `credit`. Credit contains `display`, `creator`, `source`
and optional `notices` keyed by their Commons metadata field names. Each
credit value has plain `text` and optional HTTP(S) `links`. Custom attribution
supplies `display` when present.

Keep the candidate JSONL, snapshot JSONL and published whole-file digest
together. The final snapshot record carries `format_version: 1`, the
`candidate_provenance` from the input, `candidate_sha256` over the exact
candidate JSONL bytes and `outcomes_sha256` over the snapshot bytes preceding
that footer, including every outcome newline. The whole-file digest from
`sha256sum` includes the footer and its newline. When replaying offline
(#2328), verify both footer digests before joining by original `file`, with
canonical Commons identity retained separately so aliases still join.

## Building, checking and staging the SQLite index

From `enx-api/`, use the pinned export and its checksum from the ADR-131
workflow. Extract candidates and prepare the Commons snapshot as above, then
replay those files offline with no ECDICT or Commons access.

```sh
task pronunciation:build CANDIDATES=/path/pronunciation-candidates.jsonl SNAPSHOT=/path/pronunciation-snapshot.jsonl OUT=/path/pronunciation-2026-10-30.db
task pronunciation:check FILE=/path/pronunciation-2026-10-30.db
go run ./cmd/pronunciation-check -file=/path/pronunciation-2026-10-30.db -show-evidence
sha256sum /path/pronunciation-2026-10-30.db
mkdir -p ~/.local/share/enx/pronunciation
cp -n /path/pronunciation-2026-10-30.db ~/.local/share/enx/pronunciation/
```

Stage the verified file and its checksum separately from the English definitions
configured by `WIKTIONARY_DB_PATH`. Keep the inputs and checker report alongside
the build records so the source can be replayed and the counts compared.

### Artifact version 1

`meta(key, value)` records `schema_version` and `builder_version` (both `1`),
`source_date`, and the SHA-256 of the raw compressed export (`input_sha256`),
whole candidate JSONL (`candidate_sha256`), whole snapshot JSONL
(`snapshot_sha256`) and snapshot outcome bytes (`outcomes_sha256`). The builder
checks both JSONL footers, their matching candidate provenance and exact-byte
digests, and requires one outcome for every original file, including keyless
files. The checker opens the artifact read-only and verifies the supported
metadata, table definitions, and unique lookup index on `(key, page_id, candidate)`.
Builds publish to a new path atomically.

`recordings(page_id, commons)` stores canonical Commons identity and eligible
media and credit fields as snapshot JSON without the original `file`. Use the
stored display credit, license and description page together. Credit text is
plain text and CC0 may have empty display credit. `evidence(key, page_id, candidate)`
stores distinct original-file evidence with recording-local fields and enclosing
entry context in separate JSON members. Aliases share a page ID. Disagreement
between nonempty recording-local IPA, accent, POS, sense or tag claims removes the group for
that form and page ID. Entry context supplies no sense match. Other pages for the
form remain eligible.

Bind `wordform.PronunciationKey(form)` to the indexed exact-form query:

```sql
SELECT e.page_id, r.commons, e.candidate
FROM evidence e INDEXED BY pronunciation_lookup LEFT JOIN recordings r USING (page_id)
WHERE e.key = ? ORDER BY e.page_id, e.candidate;
```

Group the returned evidence by page ID. Before reporting coverage, the checker
validates stored evidence across the artifact, including normalized keys,
page references in both directions, original-file identity, and recording conflicts.
It then runs the query for the fixed
sample `lead, read, went, go, dog’s, dog, running, runs, colour, color`, covering
heteronyms, inflections, possessives, US/UK spelling and expected fixture misses.
Coverage is forms with an eligible recording divided by ten, with zero-hit forms
printed as unavailable. Sample recordings count distinct form/page pairs. The
artifact-wide count is distinct pages, and size is reported in bytes. Offline CI
fixtures assert 3/10, four sample recordings and four eligible pages.

## Serving recordings

`POST /api/pronunciation/recording` uses the session and per-user request limit.
`POST /api/anonymous/pronunciation/recording` uses the anonymous lookup switch
and trusted client IP setting, with separate speaker request buckets. Both take
`Content-Type: application/json` and a body such as `{"word":"went"}`. Only
`word` selects a recording. It must be one form of up to 64 characters in a
body of at most 4 KiB. The routes can return 400, 413, 415, 401 (signed-in auth),
403 (anonymous access disabled), or 429 with `Retry-After`.

A 200 response is `{"status":"available","recording":{…}}`,
`{"status":"missing"}` for no exact-form hits, or `{"status":"unavailable"}`
for an unusable index or hits with no eligible recording. A recording has numeric
Commons page `id`, HTTPS media `url`, `source` (`wikimedia-commons`), Commons
file page `sourceUrl`, creator text `author`, `license`, `licenseUrl` and
`credit`. Credit contains `display`, `creator`, `source`, and optional
`notices`, each credit part carrying plain `text` and optional `links`.
CC0 display credit may be empty. Clients fall back to browser speech on
`missing`, `unavailable`, or 404/405 from an older server.

In HomeLab, mount the verified artifact from a data volume or PVC. In
production, stage it on the host and bind-mount it into the API container.
Use a read-only mount and set `PRONUNCIATION_DB_PATH` to the absolute path
inside the container. Deploy a new versioned file and update the path on
restart. The setting defaults to unset. Dictionary service remains available
if the pronunciation artifact is absent, incompatible or cannot be read.
