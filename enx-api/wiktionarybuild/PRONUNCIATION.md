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
