# AI Crypto Auditor GitHub Action 🛡️

[![CI](https://github.com/AKzar1el/ai-crypto-auditor/actions/workflows/test.yml/badge.svg)](https://github.com/AKzar1el/ai-crypto-auditor/actions/workflows/test.yml)
[![Marketplace](https://img.shields.io/badge/GitHub-Marketplace-blue?logo=github)](https://github.com/marketplace/actions/ai-crypto-auditor)
[![Release](https://img.shields.io/github/v/release/AKzar1el/ai-crypto-auditor)](https://github.com/AKzar1el/ai-crypto-auditor/releases)
[![License](https://img.shields.io/github/license/AKzar1el/ai-crypto-auditor)](https://github.com/AKzar1el/ai-crypto-auditor/blob/main/LICENSE)
[![Stars](https://img.shields.io/github/stars/AKzar1el/ai-crypto-auditor?style=social)](https://github.com/AKzar1el/ai-crypto-auditor/stargazers)

Automatically audits smart contracts (Solidity, Rust, Move, Go) and crypto trading scripts for security vulnerabilities, logic issues, and gas optimizations using your configured AI provider on every Pull Request.

## 📸 PR Audit Preview

The action asks every supported provider to return review-ready Markdown findings. Each finding should cite the original source, explain its impact and preconditions, propose a concrete fix and suggest a regression test. The requested format is guidance for the model, not an enforced response schema.

> ### 🛡️ AI Crypto Auditor Report for `contracts/Vault.sol`
> 
> #### HIGH - Potential reentrancy in `withdraw()`
> **Location and evidence:** In this illustrative example, `withdraw()` makes an external call before updating the recorded balance.
>
> **Impact and preconditions:** A recipient capable of reentering the function could withdraw against a stale balance if no other protection prevents it. Confirm the contract's modifiers and call paths.
>
> **Recommendation:** Update the balance before the external call and check the return value.
>
> **Verification:** Add a test with a reentering recipient and assert that it cannot withdraw more than its recorded balance.
>
> **Scope limits:** Only the supplied file was reviewed; deployment state and external contract behavior were not verified.

This is an illustrative finding, not the result of a live audit. The provider is instructed to distinguish evidence from hypotheses, avoid invented line numbers and explicitly report when it identifies no supported findings. The action adds a single-file scope disclaimer independently of the provider's text. Reviewers must validate the findings and run the recommended tests themselves; a report with no findings is not a security pass.

## How It Works
The bundled Action uses the Node.js 24 runtime. Use a compatible GitHub Actions runner. The offline evidence verifier remains dependency-free and supports Node 20 or later.

When a Pull Request is opened or updated, this Action scans the eligible changed files and requests a security audit from the configured AI provider. It then posts review findings directly as comments on the Pull Request.

If an audit fails for an individual file (including retrieval errors, provider errors, or empty AI responses), the action continues auditing the remaining eligible files and then fails the workflow step. A partial audit is not reported as a successful run.

Only `pull_request` and `pull_request_target` events trigger an audit. Other events (including pull request reviews and review comments) are skipped without reading credentials or contacting APIs, even if they contain a pull request payload. Supported events fail if their pull request payload is missing, or if the PR number or head/base commit SHAs are invalid, before credentials are read or API clients are initialized.

An empty GitHub token input fails before provider credentials are read or any API client is initialized.

Supported file extensions are matched case-insensitively; exclusion globs remain case-sensitive and use the original repository path. After verifying the final PR snapshot, the action logs the counts of successfully reported, failed, and skipped files alongside the total changed-file count. A successful run with zero reported files does not imply that any source was audited.

For workflows that require nonempty audit coverage, set `require-eligible-files: 'true'`. A verified PR with no eligible files then fails the step without retrieving source, calling the AI provider, or publishing comments. The `audit-coverage` output and job summary still show the verified zero coverage and skip reasons. This helps detect an overly restrictive `include-paths` or `exclude-paths` configuration. The default (`'false'`) preserves successful skips for documentation-only or otherwise ineligible PRs; enable the policy only where at least one supported, in-scope change is expected. The input accepts `true` or `false` (case-insensitive, with optional surrounding whitespace); an empty input uses the default and invalid values fail before API access. This policy does not certify vulnerability-free source.

Source files must be returned by GitHub as complete, base64-encoded UTF-8 content. The encoded length, excluding CR/LF line wrapping, is checked against the advertised byte size before normalizing the encoded string or allocating a decoded buffer. Unavailable, malformed, truncated, or non-UTF-8 content is treated as an audit failure rather than sent to the LLM.

Set the optional `max-source-bytes` input (for example, `'65536'`) to limit the UTF-8 source bytes sent per file. Files larger than the limit fail without contacting the LLM, and remaining eligible files are still audited. An empty input preserves the existing behavior; invalid limits fail before API access. This is a per-file source limit, not a token, total-request, or spending cap.

Set `max-audit-files` (for example, `'25'`) to limit the number of eligible files per pull request. Removed, unsupported, and excluded files do not count toward the limit. After verifying the complete changed-file list, the action fails an over-limit PR before retrieving any source, calling the LLM, or publishing comments; the coverage output remains unset. An empty input preserves the existing behavior, and invalid limits fail before API access. This limits the number of potential file audits, not tokens or monetary spend; combine it with `max-source-bytes` for an additional source-size bound.

Set `max-total-source-bytes` (for example, `'262144'`) to cap the cumulative verified UTF-8 source bytes submitted to the LLM in one action run. Every attempted provider request consumes its source bytes, even if the provider or comment publication fails. Files whose advertised size exceeds the remaining budget fail before base64 decoding or contacting the provider; later files that fit may still be audited after their decoded size and blob identity are verified. Excluded files and files rejected before a provider attempt consume no budget. An empty input preserves the existing behavior; invalid limits fail before API access. This bounds raw source bytes, not GitHub retrieval, JSON/request overhead, tokens, or monetary spend.

For all three limits, only an empty input disables the limit. Whitespace-only values are invalid; surrounding whitespace on an otherwise valid positive integer is accepted.

The action also verifies the Git blob SHA of the decoded bytes against the PR changed-file list. Missing or malformed blob SHAs fail the individual audit before source retrieval; mismatched content is rejected before contacting the LLM. Remaining eligible files are still audited.

Before auditing, the action checks the PR number and its head and base commits before and after listing changed files. Every subsequent snapshot check also requires the same PR number. Missing or mismatched PR numbers, stale revisions, mismatched file counts, malformed filenames or statuses, or duplicate entries fail the run before retrieving source files or sending source code to the provider when detected during listing. Rerun the audit for the current PR revision if the branch changed.

Changed filenames must be repository-relative Git paths with well-formed Unicode: absolute paths, empty path segments, `.` or `..` segments, NUL characters, and unpaired Unicode surrogates are rejected before any source retrieval. Valid paths are passed to GitHub unchanged.

GitHub's [pull request files endpoint](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests-files) returns at most 3,000 changed files. Pull requests exceeding that limit fail before pagination or source retrieval; split them into smaller pull requests for a complete audit. A PR with exactly 3,000 files is supported if the listing is complete.

The action rechecks the revision and changed-file count after retrieving each eligible source file, immediately before sending it to the LLM, before publishing each report, and again before completing the run. After a successful publication, it also rechecks before retrieving the next source file. Failed retrieval, provider, or publication attempts trigger a snapshot check before processing another file. Revision drift stops the audit. These checks reduce the risk of sending stale source, but cannot eliminate races between API requests. Every report identifies the exact audited head and base commits so that previously posted reports remain attributable even if the PR changes during publication. When a safe GitHub web origin is available, the report also links to the audited file at the exact head commit (not the moving branch), using the verified changed-file path. This link is omitted if it would expose a configured credential or exceed the comment limit; the report itself remains unchanged. Opening the link requires normal repository access, and an unavailable historical commit may no longer be browsable. No additional API calls or source disclosure are required.

Filenames containing control characters (including Unicode bidirectional controls), default-ignorable Unicode formatting characters, workflow-command delimiters, or Markdown code-span delimiters are escaped in logs, audit prompts, and report headings. Supplementary characters that require escaping are represented by both UTF-16 code units; file retrieval and exclusion matching still use the original repository path.

Audit instructions are sent separately from the JSON-encoded filename and source text using each provider's system-instruction mechanism. The model is instructed to treat file contents as untrusted data rather than commands. This is a prompt-injection mitigation, not a guarantee of model behavior; review AI-generated findings before relying on them.

Each LLM request has a 60-second timeout and rejects HTTP redirects. Only HTTP 200 responses are eligible for audit publication; other statuses, including HTTP 202 (Accepted) and 206 (Partial Content), fail the individual audit even when the response contains report text. Provider failure diagnostics include the provider and HTTP status when available, but omit raw response bodies and transport errors to avoid logging credentials or source code. Unexpected HTTP response bodies are cancelled without being read or delaying subsequent audits.

Successful provider response bodies are limited to 1 MiB of decoded HTTP bytes, including reasoning and metadata. Oversized responses are cancelled before JSON parsing. Malformed UTF-8 is rejected rather than silently replaced during decoding; an initial UTF-8 BOM is supported. Report text containing escaped unpaired Unicode surrogates, C0/C1 control characters (except tab, carriage return, and line feed), or Unicode bidirectional formatting controls is also rejected, even when the JSON body is valid UTF-8. Bidirectional controls can visually reorder or obscure findings; ordinary right-to-left text remains supported. Reports consisting only of whitespace and default-ignorable Unicode characters (such as zero-width joiners or variation selectors) are treated as empty; legitimate use within visible text is preserved. These failures count as individual audit failures, and no partial report is published. Remaining eligible files are still audited.

Gemini authentication uses the `x-goog-api-key` request header, not a URL query parameter. For Gemini, specify a bare model ID (for example, `gemini-2.5-flash`), not a full URL or a `models/` path. Invalid model IDs fail before any PR files are retrieved.

The deprecated `gemini-api-key` input is used for authentication only when `api-provider` is `gemini` and the current `api-key` input is empty. Other providers require their own key in `api-key`; a missing key fails before any API access instead of forwarding a Gemini credential to another service.

The effective provider key must differ from the GitHub token and, for non-Gemini providers, from any supplied legacy Gemini key. Accidental cross-service credential reuse fails before API access, without revealing the credential. Gemini may use identical modern and legacy Gemini keys.

The GitHub token and effective provider API key must each be a single printable ASCII token (no leading, trailing, or embedded whitespace, control characters, or non-ASCII characters). Active credentials are validated without trimming; whitespace-only inputs are invalid, not empty. Malformed active credentials fail before API access, without exposing their values. An unused legacy Gemini key is not subject to authentication-token validation but its trimmed value remains protected from disclosure and cross-service reuse.

For all providers, the effective model identifier (from `model`, legacy `gemini-model`, or the provider's built-in default) must not contain the exact configured API key, GitHub token, or any supplied legacy Gemini key, even when that key is not used for authentication. The action rejects such configuration before contacting GitHub or the provider, without exposing the credential in diagnostics.

A nonempty effective model identifier must also contain well-formed Unicode without leading, trailing, or embedded whitespace, control characters, or default-ignorable Unicode characters (including bidirectional formatting controls, zero-width spaces, and variation selectors). The effective model input is validated without trimming; whitespace-only or invisible-only inputs are invalid, not empty, and cannot silently select a legacy or default model. Invalid identifiers fail before API access. Provider-specific punctuation (such as the slash and colon in OpenRouter model IDs) remains supported; Gemini still requires a bare model ID.

GitHub API requests, including each page of the changed-file listing, have a fresh 60-second timeout covering the request and response body and reject HTTP redirects. This prevents a redirected request from replaying a report body to another destination; if a repository or API endpoint moves, rerun with the current repository and endpoint rather than following redirects. PR snapshot, changed-file page, and source retrieval responses must return HTTP 200, even if an incomplete or otherwise unexpected response contains plausible metadata or source. Pagination is bounded by the verified changed-file count (at most 30 pages), and each page must contain the expected number of entries. Malformed entries or duplicate filenames within or across pages stop pagination immediately; source retrieval still requires the complete verified listing. GitHub client initialization and API failure diagnostics identify the failed operation and HTTP status when available, without logging raw SDK errors, request details, or response bodies. Initialization, snapshot, or file-list failures stop the run; retrieval and report-publication failures are counted as individual audit failures.

Report publication is counted as successful only when GitHub returns HTTP 201 and a positive, safe integer comment ID that has not already confirmed another report in the same run. If the response includes an issue URL, it must identify the target pull request on the configured GitHub API endpoint, including any GitHub Enterprise API path prefix. If it includes a comment API URL, that URL must identify the target repository and the returned comment ID on the same endpoint. If the response includes a comment body, it must match the submitted report (CRLF and LF line endings are treated as equivalent); malformed or contradictory URLs and bodies are not accepted. Omitted URL and body fields remain compatible. An ambiguous creation response is counted as a file audit failure without automatically retrying, because the comment might already have been created. The remaining eligible files are still audited.

The assembled comment (including its heading and attribution) is limited to 65,536 UTF-16 code units as a conservative publication ceiling. Oversized reports fail the individual audit without contacting the comment creation endpoint or truncating findings; subsequent eligible files are still audited.

Each comment places its revision metadata, auditor project link, and advisory to review AI-generated findings before the model-generated Markdown, so malformed Markdown in a report cannot swallow those preceding fields. The report text itself is preserved.

An audit response must indicate successful completion. Truncated, filtered, or otherwise incomplete provider responses fail the individual audit without posting a misleading partial report. Gemini and OpenAI-compatible responses must contain exactly one candidate or choice in an array; ambiguous or malformed result collections are rejected. OpenAI-compatible responses indicating a refusal or tool request are also rejected, even when they contain report text and a successful stop reason. For Gemini and Anthropic, unexpected non-text or malformed output blocks (including tool requests) likewise fail the audit. Gemini reasoning flags must be booleans and thought signatures must be strings when present. Anthropic thinking and redacted-thinking payloads must be strings, as must any supplied thinking signature. Anthropic blocks must contain only fields belonging to their declared type; mixed tool, text, or reasoning payloads are rejected. Optional text citations and null error fields remain compatible. All final text blocks are included in the report; internal reasoning blocks are omitted.

Anthropic text citations may be omitted, null, or an array of citation objects. Malformed citation collections fail the individual audit; valid citation metadata is not published as report text.

Provider responses with a non-null top-level error, a non-null error on a Gemini candidate or its content object, an Anthropic content block (including reasoning blocks), or an OpenAI-compatible choice or message are rejected even if the HTTP status and finish reason indicate success. Missing or null error fields remain compatible on these objects. Raw provider error details are never included in the diagnostics.

When present, the Anthropic response `type` must be `message` and the OpenAI-compatible response `object` must be `chat.completion`. Error envelopes, streaming chunks, and malformed explicit discriminators are rejected even if they contain report text. Responses omitting these fields remain supported.

OpenAI-compatible responses containing a non-null streaming `delta` or message `audio` payload are rejected even if they also contain completed report text. Missing or null fields remain compatible with text-only responses.

OpenAI-compatible message annotations may be omitted, null, or an array of annotation objects. Malformed annotation collections fail the individual audit; valid annotations are not included in the published report.

Gemini and OpenAI-compatible responses may omit the result index for compatibility, but an explicitly supplied index must be the number `0`. A different or malformed index contradicts the single-result request and fails the individual audit.

Anthropic audits require an `end_turn` stop reason and no reported custom stop sequence. The action does not request custom stop sequences, so sequence-stopped or contradictory responses are rejected rather than published as complete audits.

Gemini responses are also rejected if prompt feedback includes a block reason or prompt/candidate safety ratings explicitly mark content as blocked, even when a candidate contains text and reports `STOP`. Malformed prompt feedback or safety-rating collections and non-boolean `blocked` flags also fail the audit. Missing safety metadata, empty rating arrays, and unblocked ratings remain supported.

If a provider includes a response author role, it must be `model` for Gemini or `assistant` for Anthropic and OpenAI-compatible providers. Explicit contradictory or malformed roles fail the individual audit; responses omitting the role remain supported for compatibility.

Before sending source to the LLM, the action rejects eligible files whose filename or decoded source contains the exact configured LLM API key, GitHub token, or any supplied legacy Gemini key. Credential-bearing filenames are omitted from diagnostics, including when a file is excluded. Before publishing a report, the action also rejects provider responses containing any of these credentials. A rejected audit counts as a file failure, and the remaining eligible files are still audited. These checks are defense in depth, not general secret scanning or detection of encoded credentials.

The `api-provider` input accepts `gemini` (default), `openai`, `anthropic`, `deepseek`, `groq`, and `openrouter`. Provider names are case-insensitive and surrounding whitespace is ignored. Only an empty input selects the default; a whitespace-only input or unsupported provider fails before any API access. The action never falls back to another provider on a typo.

The optional `exclude-paths` input accepts comma-separated, case-sensitive glob patterns. An empty input disables exclusions. A nonempty list containing only whitespace and/or commas fails before API access rather than silently auditing every eligible file; blank entries alongside valid patterns remain allowed. Patterns containing `/` match the entire repository-relative path; other patterns match the entire filename at any depth. Patterns must be well-formed Unicode without NUL characters or empty, `.` or `..` path segments; invalid patterns fail before API access, even alongside valid patterns. Use `private/*`, not `./private/*`, `/private/*`, or `private/`. `*` matches zero or more characters (including `/` in path patterns), and `?` matches exactly one character. Other characters, including brackets and parentheses, are literal. For example, `vendor/*,Generated.sol` excludes everything under `vendor/` and files named `Generated.sol`, but not `NotGenerated.sol` or `Generated.sol.backup.sol`.

The optional `include-paths` input uses the same case-sensitive glob syntax to restrict the audit to matching supported, non-removed files. Leave it empty to retain the default scope. For example, `include-paths: 'contracts/approved/*,scripts/trading/*'` limits the audit to those directories (including nested files); `exclude-paths: 'Generated.sol'` still excludes generated contracts inside them. Exclusions always take precedence over inclusions. Invalid nonempty inclusion lists fail before API access, and files outside the inclusion scope are skipped before source retrieval or provider requests. Only matching, non-excluded eligible files count toward `max-audit-files`. A filter matching no eligible files produces verified zero coverage, not a successful security audit.

## Machine-readable audit coverage

The `audit-coverage` action output is a JSON object with `headSha`, `baseSha`, `changedFiles`, `reportedFiles`, `failedFiles`, `skippedFiles`, `eligibleFiles`, and `skippedByReason`. Counts are nonnegative integers: reported + failed equals eligible, and eligible + skipped equals changed. The `skippedByReason` object contains three mutually exclusive counts (`removed`, `unsupported`, `excluded`) that sum to `skippedFiles`. Removed files take precedence over unsupported extensions. For supported, non-removed files, the existing excluded count includes both explicit exclusion matches and files outside the optional inclusion scope (counted once). No filenames or source content are included in these counts. Reported means a report was successfully posted, not that the source is vulnerability-free. The output is emitted after the final snapshot check, including for partial or wholly failed file audits; the action still fails when any file audit fails. Non-PR events and fatal errors before final verification (including revision drift) leave the output unset, even if some comments were already posted.

Give the audit step an `id: audit` to consume the result in later steps. For example, a downstream step can use `if: always() && steps.audit.outputs.audit-coverage != ''` and read the counts with `fromJSON(steps.audit.outputs.audit-coverage).reportedFiles`. Check the output is present before parsing it, and treat missing coverage separately from verified zero coverage. Use `fromJSON(steps.audit.outputs.audit-coverage).skippedByReason.excluded` to distinguish path-filter exclusions (including files outside the inclusion scope) from unsupported extensions or removed files. `eligibleFiles` includes failed audits as well as successfully reported ones; it is not a count of successful reports.

The same output includes `failedByStage`, with three mutually exclusive counts that sum to `failedFiles`: `preProvider` (source retrieval, validation, credential or budget rejection before an attempted provider request), `provider` (request failure, rejected provider response or credential-bearing report), and `publication` (report size rejection or unsuccessful/unconfirmed GitHub comment publication). The counts identify the stage to investigate, not the underlying cause; see the job errors for details. For example, `fromJSON(steps.audit.outputs.audit-coverage).failedByStage.preProvider` counts eligible files that failed before a provider attempt. No filenames, source text or report content are included in these counts.

The `byExtension` object breaks verified eligible, reported and failed file counts down by supported, lowercase extension. For example, `fromJSON(steps.audit.outputs.audit-coverage).byExtension['.sol'].reportedFiles` gives the number of confirmed Solidity reports when that extension is present. Only extensions with eligible files appear; an empty scope has `{}`. The per-extension totals reconcile with the overall counts. Removed, unsupported and excluded files are not included. No filenames or source content are added, and no extra API requests are made. A reported file is not proof that its source is secure.

### Read coverage in the Actions job summary

The verified `audit-coverage` JSON also includes `providerUsage`: `requestsAttempted` counts provider audit attempts, `sourceBytesAttempted` counts the verified raw UTF-8 bytes charged to those attempts, and `sourceByteLimit` and `remainingSourceBytes` show the configured cumulative budget and its remainder (both `null` when no `max-total-source-bytes` limit is configured). Failed provider attempts and failed comment publications still consume their attempted source bytes; skipped files and files rejected before a provider attempt do not. These aggregate counts are not proof that the provider received the data, a token count, or a spending estimate. They contain no filenames or source content.

Open the workflow run's Summary page to see the verified head and base revisions, publication and failure counts, failure stages, skip reasons, and attempted provider usage and source-byte budget. No additional workflow step, provider request, or source disclosure is required. The summary distinguishes incomplete audits and runs with no eligible files from runs in which every eligible file received a report. It is not a security pass or a substitute for reviewing the findings in the pull request.

The summary is written only after the same final snapshot verification as the JSON output. If job summaries are unavailable, the JSON output and job logs remain authoritative; a summary write failure produces a warning without changing the audit's success or failure status.

When reports were successfully published, the summary also links to the pull request discussion and up to the first 50 confirmed report comments for this run. These links use the configured GitHub web origin (including HTTPS GitHub Enterprise hosts), not URLs from provider responses. They do not include filenames, source text or report content. If a link cannot be constructed safely, the coverage summary remains available without report navigation. Open the PR discussion to review additional reports.

For downstream review or audit-record workflows, the same revision-verified `audit-coverage` output includes `reportCommentIds`: an array of unique, positive GitHub issue-comment IDs in confirmed publication order. It includes all confirmed reports (not just the first 50 in the job summary), and its length equals `reportedFiles`. A partial audit lists only its confirmed publications; a verified audit with no published reports returns `[]`. A missing coverage output (for example after revision drift) or an older action revision without this field is not an empty verified index. Read the IDs using `fromJSON(steps.audit.outputs.audit-coverage).reportCommentIds` after checking the output exists, and use the trusted workflow repository and PR context to navigate to `#issuecomment-<id>` on the PR discussion. No filenames, source text, report bodies, provider URLs, or extra API requests are included in this index. The IDs are references to reports, not a security verdict.

## Niche Opportunities
* **Smart Contract Security**: Scans Solidity (`.sol`), Rust/Anchor (`.rs`), and Move (`.move`) for reentrancy, access control flaws, and math bugs.
* **Trading Scripts Audit**: Evaluates trading bots (`.py`, `.js`, `.ts`) for risk management bugs, calculation errors, or API misuse.
* **Gas & Performance Optimization**: Recommends structural changes to optimize gas consumption on-chain.

## Setup Instructions

### 1. Configure the provider
Add your Gemini API key as an Actions repository secret named `GEMINI_API_KEY`. Create an Actions repository variable named `GEMINI_MODEL` containing a bare model ID available to your Gemini account. The example uses these values through the current `api-key` and `model` inputs.

Gemini is the default in the examples, but the action also supports the providers below. In the copy-ready guarded workflow, change only `AUDIT_PROVIDER` in the **Select matching provider settings** step to the desired lowercase provider. That step selects the matching secret and model variable by name; it never falls back to another provider. Create only the corresponding secret and model variable. In the basic workflow, explicitly replace all three provider settings in the audit step instead. These names are repository settings, not action defaults.

| `api-provider` | `api-key` repository secret | `model` repository variable |
| --- | --- | --- |
| `gemini` | `GEMINI_API_KEY` | `GEMINI_MODEL` |
| `openai` | `OPENAI_API_KEY` | `OPENAI_MODEL` |
| `anthropic` | `ANTHROPIC_API_KEY` | `ANTHROPIC_MODEL` |
| `deepseek` | `DEEPSEEK_API_KEY` | `DEEPSEEK_MODEL` |
| `groq` | `GROQ_API_KEY` | `GROQ_MODEL` |
| `openrouter` | `OPENROUTER_API_KEY` | `OPENROUTER_MODEL` |

For example, in the basic workflow, replace the Gemini provider settings in the audit step's existing `with:` block with:

```yaml
api-provider: openai
api-key: ${{ secrets.OPENAI_API_KEY }}
model: ${{ vars.OPENAI_MODEL }}
```

Keep the existing scope filters, limits, workflow conditions and immutable action pin unchanged. Use a model ID available to your chosen account; model availability, billing and provider data handling are not verified by the action. Do not reuse a Gemini key for a different provider or pass a provider key to the scope-preview job. The deprecated `gemini-api-key` is only a Gemini fallback. Preview requires no provider configuration.

The action sends eligible changed source files to the configured external AI provider. Only enable it for repositories where that disclosure is authorized, and review the provider's data handling policies before sending confidential code.

### 2. Configure Workflow
For new installations, start with the provider-free preview below and review the scope before enabling an external provider. If you only need a single audit job, create `.github/workflows/crypto-audit.yml` using this bounded example. Replace the example include/exclude patterns with your authorized source paths and review the limits before enabling the workflow:

```yaml
name: AI Crypto Audit
on:
  pull_request:
    types: [opened, synchronize, reopened]

concurrency:
  group: ai-crypto-audit-${{ github.workflow }}-pr-${{ github.event.pull_request.number }}
  cancel-in-progress: true

permissions: {}

jobs:
  audit:
    if: github.event.pull_request.head.repo.full_name == github.repository && github.actor != 'dependabot[bot]'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - name: Run AI Audit
        id: audit
        uses: AKzar1el/ai-crypto-auditor@3ae169b861aadeda2ab2b7d2d1db77770fe7e1e9
        with:
          api-provider: gemini
          api-key: ${{ secrets.GEMINI_API_KEY }}
          model: ${{ vars.GEMINI_MODEL }}
          include-paths: 'contracts/approved/*,scripts/trading/*'
          exclude-paths: 'Generated.sol'
          max-audit-files: '25'
          max-source-bytes: '65536'
          max-total-source-bytes: '262144'
          require-eligible-files: 'false'
```

The action retrieves revision-pinned source through the GitHub API, so no checkout step is needed. The example skips fork and Dependabot pull requests because their default token and secret access are restricted. A skipped job is not an audit. Do not switch to `pull_request_target` merely to make secrets available; review [GitHub's security guidance](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target) first.

The example uses the same immutable action revision and illustrative scope limits as the guarded workflow below. Review future action revisions before changing the full commit SHA; keep disclosure restricted to approved paths and bounded by explicit file and byte limits. This basic workflow does not independently verify coverage or enforce an explicitly configured model: use the guarded three-job example for required audit coverage and model configuration checks. Zero eligible files can succeed without an audit; do not treat a successful single-job run as a security verdict.

### Preview your audit scope without an LLM key

To start with a complete provider-free workflow, copy [`examples/crypto-audit-preview-only.yml`](examples/crypto-audit-preview-only.yml) to `.github/workflows/crypto-audit.yml`. Set its shared path filters and limits to your intended audit policy, then open or update a pull request and inspect the scope job summary. It uses the same immutable action pin and scope settings as the three-job example below, with only read permissions and no provider secret, checkout, full-source retrieval or report publication. A successful preview verifies the changed-file scope, not the actual audit coverage or source-byte sizes. The scope job independently checks the plan against the event's head/base revisions, configured numeric limits, required-eligibility policy, and reconciled skip and extension counts. A rejected, missing or inconsistent plan fails the job and leaves its verified plan output unset. When ready to authorize external source disclosure, replace this workflow with the full example and carry over your reviewed policy values; do not enable both copies unnecessarily. Do not select the preview-only job as a required *audit coverage* check.

Before enabling an audit, run this step on a pull request with `contents: read` and `pull-requests: read` permissions. No provider credentials or write permissions are needed:

```yaml
- name: Preview audit scope
  id: scope
  uses: AKzar1el/ai-crypto-auditor@3ae169b861aadeda2ab2b7d2d1db77770fe7e1e9
  with:
    scope-preview: 'true'
    include-paths: 'contracts/approved/*,scripts/trading/*'
    exclude-paths: 'Generated.sol'
    max-audit-files: '25'
    max-source-bytes: '65536'
    max-total-source-bytes: '262144'
    require-eligible-files: 'false'
```

The preview validates the current PR head/base and complete changed-file listing, applies the same path filters and eligibility/file-count policies as a real audit, and displays the aggregate results in the job summary. It uses GitHub's changed-file listing (which can include diff metadata), but never retrieves full source blobs, reads provider inputs, contacts an AI provider, or posts PR comments. The summary and JSON contain no filenames or source content.

The `audit-plan` JSON output contains `headSha`, `baseSha`, `changedFiles`, `eligibleFiles`, `skippedFiles`, `skippedByReason`, `maxAuditFiles`, `maxSourceBytes`, `maxTotalSourceBytes`, `requireEligibleFiles`, and `scopeAccepted`. The step fails when the configured file-count limit is exceeded or the required-eligibility policy rejects an empty scope, while still emitting the verified plan. Invalid configuration, incomplete listings, or revision drift leave the output unset. Configured byte limits are displayed but not evaluated because no full source blobs are retrieved. The preview does not validate provider configuration or file blob identity and does not produce `audit-coverage` or certify that any file has been audited. Disable `scope-preview` (the default) and configure your provider to run the actual audit. Keep preview-only steps separate from required audit coverage checks.

The preview's `byExtension` object and job summary show eligible counts by extension (for example, `{".sol":{"eligibleFiles":2}}`) without reporting audit outcomes. Compare the preview with the final coverage to identify which supported file types were actually reported.

Both copy-ready workflows also show a **Verified scope: planned disclosure ceiling** section after the independent scope check. For one audit of that exact plan, the maximum number of provider audit attempts is the eligible file count. The raw source-byte ceiling is the smaller of the configured total budget and the per-file limit multiplied by the eligible file count, using whichever limit is set. Zero eligible files have a zero ceiling; with eligible files and neither byte limit set, there is no configured byte ceiling. Review these bounds before allowing provider access. They are not actual source sizes, network payload sizes, token counts, costs, or proof of coverage, and reruns may incur additional usage.

For a successful scope verification, expand **Copy verified scope plan JSON** in the same summary to copy the exact sanitized `scope.outputs.plan` object, including both revisions, counts by reason and extension, and the recorded numeric limits and required-eligibility policy. This also works for an accepted zero-eligible scope. Keep the originating workflow run and PR identity separately when retaining the record. It contains no filenames, source, provider settings, or credentials and does not establish approval to disclose source, actual source sizes, audit coverage, or the complete path-filter policy.

To review a saved plan independently before enabling a provider, use Node 20 or later and the offline verifier in scope mode. This synthetic example uses a separate trusted policy file and requires no credentials or network access:

```sh
node examples/verify-coverage-record.mjs https://github.example.invalid/example/contracts/pull/42 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb --evidence-file examples/offline-review-demo/scope-plan.json --expected-limits-file examples/offline-review-demo/trusted-policy.json --scope-plan
```

For a real review, save the copied plan as UTF-8 JSON, independently obtain the expected head and base SHAs and PR URL from the trusted workflow context, and supply a separate policy file with the approved three numeric limits (positive integers or null) and boolean `requireEligibleFiles`. A successful result contains reconciled aggregate counts, `maxProviderAttempts`, and `maxRawSourceBytes` (an exact decimal string, or null for an unbounded configured byte ceiling). An accepted empty scope returns `no_eligible_files` and zero attempts/bytes. A stale, inconsistent, policy-rejected or mismatched plan exits nonzero without a review record. The supplied PR URL is context only: the plan does not bind it or authenticate the originating run. Neither path filters, actual source sizes, audit coverage, model behavior nor provider access authorization are verified. These bounds are not usage or cost estimates. Keep the trusted workflow run and approved path filters separately; this offline review never substitutes for the live scope gate.

If a preview fails because the eligible-file cap was exceeded or required eligible files were not found, both copy-ready workflows independently reconcile the rejected plan against the expected revisions, configured limits, skip counts and extension counts. The **Reconciled rejected scope** summary suggests splitting an oversized PR or reviewing the approved filters and supported extensions for an unexpectedly empty scope. It contains aggregate counts only, and the verifier still fails without publishing an accepted plan or audit coverage. Missing, stale, contradictory or otherwise inconsistent plans fail without this diagnostic summary; cancelled previews do not proceed to verification. Do not loosen an approved disclosure policy merely to make the check pass.

### Copy-ready preview and audit workflow

For a complete three-job setup, copy [`examples/crypto-audit-with-preview.yml`](examples/crypto-audit-with-preview.yml) to `.github/workflows/crypto-audit.yml` in your repository. Review the approved path filters and source limits in its shared `env` section, then select an authorized provider in `AUDIT_PROVIDER` and configure its matching secret and model variable from the table above. Existing Gemini settings work unchanged. The selection is a reviewed workflow setting, not a value derived from PR content. Unsupported or empty selections fail before the action runs; missing provider credentials are rejected by the action rather than falling back to another secret. Only the selected key is passed to the action, not the selection step or the preview job. The preview and audit jobs use the same reviewed action commit and scope configuration; update both pinned references together when upgrading. The pinned revision includes review-ready finding guidance, links from each report to its audited source revision, per-extension coverage counts, and confirmed report comment IDs.

The provider-backed job can start only after the scope job succeeds and forwards a verified nonempty plan. If the preview contradicts the event or configured policy, inspect the scope verification step's error before retrying; do not bypass the check. The audit action still verifies the actual source and current PR snapshot and enforces source-byte limits during the audit. The independent post-audit coverage gate remains required to reconcile the resulting coverage. No extra API request or provider credential is needed for the pre-audit verification.

The guarded example requires a nonempty repository model variable for the selected provider. If that variable is missing or empty, it fails before starting the audit action instead of silently using the action's default model. Other providers' settings do not satisfy this check. Configure the corresponding variable from the table above and rerun the workflow; the action still validates the model identifier itself. Direct action users retain the existing default-model behavior.

Both workflow examples group runs by workflow and pull request number and cancel superseded runs when another run enters that group. This reduces redundant work on rapidly updated PRs without cancelling unrelated PRs in the same workflow. Cancellation cannot undo an already submitted provider request or published comment, and a cancelled run is not verified coverage. Review the latest run for the current PR revision.

The read-only `scope` job runs first, including on fork PRs when allowed by repository workflow policy. It needs no provider credential and performs no full-source retrieval or comment publication. A rejected or missing plan prevents the dependent audit job from running. The `audit` job only runs for same-repository, non-Dependabot PRs with a successful preview and at least one eligible file. Only that job receives the provider credential and write permission for PR comments. None of the jobs checks out or executes PR code.

The final `Verify audit coverage` job runs even if the scope or audit job fails or is skipped. It requires a successful, accepted plan for the event's exact head and base commits. For eligible source, it also requires a successful audit with matching revision, changed/eligible/skipped counts and skip reasons, and a confirmed report for every eligible file. The gate also verifies that the eligible counts sum correctly by supported extension, that the preview and audit cover the same extensions and counts, and that every extension has complete reported coverage with no failures. Missing, inconsistent or partial coverage fails the check; it never reads source, calls the provider, or needs credentials.

The example's default permits documentation-only PRs: a verified zero-eligible plan and intentionally skipped audit pass the coverage check, without claiming that an audit occurred. Set `AUDIT_REQUIRE_ELIGIBLE_FILES` to `'true'` if every PR in this workflow is expected to contain eligible source. Eligible fork or Dependabot PRs fail the strict coverage check because provider access is deliberately withheld; review them through a separately authorized trusted workflow rather than exposing secrets to untrusted PRs. The final gate independently checks the same event-based access policy as the audit job. It distinguishes an intentional policy skip from an execution failure and rejects contradictory audit results without issuing verified evidence, even if the audit job reports success. If your repository requires this coverage policy, select **Verify audit coverage** (not the potentially skipped audit job or the preview alone) as a required status check in your branch protection or ruleset after the workflow has run. Repositories that intentionally accept unaudited eligible PRs should use a different policy and must not present a skipped audit as verified coverage.

For a successful nonempty audit, the coverage gate also checks that the provider request count equals the number of confirmed reports, that attempted source bytes and the remaining cumulative budget reconcile with the configured limit, and that the preview used the same limit. An explicitly unlimited budget requires null limit and remainder values. These checks validate accounting evidence, not provider receipt, tokens or monetary spend. A successful coverage check only confirms that the intended reports were published (or that there was no eligible source) and the associated evidence is consistent. It is not a vulnerability assessment or a security pass. Consult the audit job's verified coverage and report comments, and review the actual findings.

After a successful nonempty coverage check, the `coverage` job exposes `review_index` as JSON with `headSha`, `baseSha`, and `reportCommentIds` in publication order. The gate checks that every ID is a unique positive safe integer and that the number of IDs matches the confirmed reports. A downstream job can use `needs: coverage` and `if: needs.coverage.outputs.review_index != ''` to consume the index for a review queue or audit handoff. It contains only revision identifiers and comment IDs, not source or findings. The output is absent for an empty scope or a failed coverage check. Use the trusted repository and PR context to navigate to the comments; the index is not evidence that the findings were reviewed or that the PR is safe.

For downstream audit records, the same example exposes `coverage_evidence` after either successful gate outcome. The versioned JSON (`schemaVersion: 1`) contains `outcome` (`reports_confirmed` or `no_eligible_files`), the exact `headSha` and `baseSha`, changed/eligible/skipped/reported counts, `skippedByReason`, per-extension eligible and reported counts in `byExtension`, the configured numeric limits and required-eligibility policy in `limits`, verified `providerUsage`, and `reportCommentIds`. The additive `pullRequestUrl` field identifies the PR using the same validated HTTPS runner context as the review summary (including GitHub Enterprise); it is `null` if that context is missing or unsafe. For an accepted zero-eligible scope, `providerUsage` is `null`, `byExtension` is empty, and `reportCommentIds` is `[]`: no audit was performed. A failed gate does not issue verified evidence. The existing `review_index` remains unchanged.

Consume evidence in a job with `needs: coverage` and `if: needs.coverage.result == 'success' && needs.coverage.outputs.coverage_evidence != ''`. Pass the output through an environment variable rather than interpolating it into executable shell code; parse JSON, check `schemaVersion` and `outcome`, and correlate records using `pullRequestUrl`, `headSha` and `baseSha`. If the URL is null or absent in an older workflow, retain separately verified repository/PR context before indexing the record; never guess it from the report IDs. The record contains only validated aggregate fields, PR/revision identifiers and comment IDs, not source, file paths, findings or provider secrets. It is not a security verdict, proof of provider receipt, or evidence that a human reviewed the findings.

To validate a stored record before adding it to a downstream review queue, use the dependency-free [`examples/verify-coverage-record.mjs`](examples/verify-coverage-record.mjs) with Node 20 or later. Run a trusted copy of the script (never a copy checked out from the PR under review). Supply the PR URL and exact head/base SHAs from independently trusted context, not from the record being checked:

```bash
node verify-coverage-record.mjs "$EXPECTED_PR_URL" "$EXPECTED_HEAD" "$EXPECTED_BASE" < evidence.json
```

The verifier exits nonzero for missing or inconsistent evidence, unknown schema versions, mismatched revisions or PR identity (including a null URL), incomplete report IDs, or contradictory scope and budget counts. Both confirmed-report and zero-eligible records are accepted when consistent; the latter explicitly means no audit was performed. It makes no API requests, writes no files and does not print record contents.

For a review queue that also requires the recorded limits to match an independently approved policy, pass `--expected-limits` with all four fields as JSON (use `null` for an explicitly unlimited numeric limit):

```bash
node verify-coverage-record.mjs "$EXPECTED_PR_URL" "$EXPECTED_HEAD" "$EXPECTED_BASE" \
  --expected-limits '{"maxAuditFiles":25,"maxSourceBytes":65536,"maxTotalSourceBytes":262144,"requireEligibleFiles":false}' < evidence.json
```

Set these example values from trusted workflow configuration, not from the record. A missing, invalid or mismatched field in the supplied policy fails verification, including a different required-eligibility setting or an unexpected unlimited budget. Without this option, the verifier explicitly reports that the limits were not compared with trusted input. The comparison covers only the four recorded fields, not include/exclude patterns or the complete workflow policy. Neither mode establishes record authenticity, actual comment existence, or vulnerability status. Keep the successful originating workflow run and trusted policy as separate evidence.

For automated review queues, add `--review-queue-json` alongside the trusted limits input. On success, stdout contains one JSON object with `schemaVersion: 1`, the verified PR URL and head/base SHAs, `outcome`, `reportedFiles`, and `reports` (ordered `commentId` and direct comment `url` pairs). A zero-eligible outcome emits an empty reports array, not an audit result. The mode requires trusted limits, marks `trustedLimitsMatched: true`, `authenticityVerified: false`, and `vulnerabilityStatus: "not_assessed"`, and emits no JSON on rejection (nonzero exit). It does not retrieve comments, forward arbitrary record fields, or prove that a report exists or was reviewed. Keep the trusted originating run as separate evidence and use the explicit outcome to route review work; do not treat successful validation as permission to approve a PR.

For PowerShell or other shells where input redirection or inline JSON quoting is inconvenient, save the evidence and independently approved four-field policy as UTF-8 JSON files. Use `--evidence-file` instead of stdin and `--expected-limits-file` instead of inline `--expected-limits`. For example, in PowerShell:

```powershell
node verify-coverage-record.mjs $env:EXPECTED_PR_URL $env:EXPECTED_HEAD $env:EXPECTED_BASE --evidence-file 'audit evidence.json' --expected-limits-file 'trusted policy.json' --review-queue-json
```

The file options can also be used independently and work with paths containing spaces. The policy file must come from trusted configuration, not the evidence being verified; the two policy options cannot be combined. Evidence files are limited to 256 KiB and policy files to 4 KiB, must be readable regular files, and must contain valid UTF-8 JSON. Without `--evidence-file`, the verifier still reads stdin. No data leaves the machine.

For human review, replace `--review-queue-json` in the same command with `--review-queue-markdown`. On success, stdout contains a copy-ready Markdown checklist identifying the independently matched PR and revisions, reconciled coverage counts, and one unchecked item per confirmed report in publication order. Review each report's evidence, impact, fix and regression test before checking it off. A zero-eligible record explicitly says no audit was performed and has no report checklist items. The two queue modes are mutually exclusive, both require independently trusted limits, and neither emits a queue on rejection. The checklist contains no source, provider text or arbitrary evidence fields; it does not verify comment existence, record authenticity, human review or vulnerability status. Keep the originating workflow run separately.

#### Try the offline review queue before enabling a provider

From the repository root, with Node 20 or later, try the verifier against the [synthetic confirmed-report record](examples/offline-review-demo/confirmed-reports.json) and [separate example policy](examples/offline-review-demo/trusted-policy.json). This command works in PowerShell and POSIX shells without JSON quoting or redirection:

```sh
node examples/verify-coverage-record.mjs https://github.example.invalid/example/contracts/pull/42 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb --evidence-file examples/offline-review-demo/confirmed-reports.json --expected-limits-file examples/offline-review-demo/trusted-policy.json --review-queue-json
```

The command exits successfully with `outcome: "reports_confirmed"`, one report link ending in `#issuecomment-123`, `trustedLimitsMatched: true`, `authenticityVerified: false`, and `vulnerabilityStatus: "not_assessed"`. Change only the evidence file to `examples/offline-review-demo/no-eligible-files.json` to see `outcome: "no_eligible_files"` with an empty report queue. To exercise rejection, replace the expected head SHA argument with `cccccccccccccccccccccccccccccccccccccccc`: the verifier exits nonzero and emits no queue JSON.

If you also saved the scope job's verified plan, add `--compare-scope-file` to the coverage verification command before routing reports for review. Try the matching synthetic pair:

```sh
node examples/verify-coverage-record.mjs https://github.example.invalid/example/contracts/pull/42 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb --evidence-file examples/offline-review-demo/confirmed-reports.json --expected-limits-file examples/offline-review-demo/trusted-policy.json --compare-scope-file examples/offline-review-demo/coverage-scope-plan.json --review-queue-json
```

Both records must match the independently supplied revisions and limits, each must pass its own checks, and their changed/eligible/skipped counts, skip reasons and eligible counts by extension must agree. On success the optional queue fields are `scopePlanMatched: true` and `scopeProvenanceVerified: false`. Plain text and Markdown checklist modes also describe the comparison. Replace the compare file with `examples/offline-review-demo/scope-plan.json` to exercise a consistent but different scope: no queue is emitted and the command exits nonzero. The comparison does not authenticate either record, bind the scope plan to a PR URL, verify path filters, or establish that a provider was authorized or that findings are correct. Use a scope plan and coverage record from the same trusted workflow run; the comparison is offline and cannot independently establish that provenance. The compare option requires trusted limits and cannot be combined with standalone `--scope-plan` mode.

All example files and the PR identity above are fictional fixtures, not a real audit or trusted production policy. The reserved `.invalid` hostname deliberately cannot identify a live PR. No credentials, source files, provider calls, GitHub requests or comment writes are needed. For a real audit, replace the PR identity, evidence and policy with independently obtained values as described above; do not copy the synthetic values into your workflow.

For human review, open the **Verify audit coverage** job summary after a successful coverage check. Its verified review handoff identifies the audited head and base, links directly to the confirmed report comments in publication order, and reminds reviewers to validate findings and fixes before approval. The summary shows at most 200 report links; the complete machine-readable review index still contains every confirmed ID. Links use the runner's trusted GitHub repository and PR context, including supported HTTPS GitHub Enterprise origins. An empty eligible scope is explicitly marked as no audit performed. Failed coverage does not publish a verified handoff. Instead, the job summary displays a gate-owned failure reason and suggests which job or evidence to inspect; it does not include raw action outputs or provider content. Some reports may already have been published, but the failed gate cannot certify their completeness. If the summary is unavailable, the gate still fails and its logs remain available. Missing summary or link context does not invalidate a successful verified output. No extra job, permissions, source disclosure, or provider request is needed.

The verified handoff also renders the reconciled coverage record directly in the final gate summary: changed, eligible, skipped and confirmed-report counts, skip reasons, supported-extension coverage, configured limits and recorded provider usage. Reviewers can assess the intended scope and budget alongside the report links without switching jobs or parsing JSON. Empty scopes explicitly show no provider usage; an unlimited budget is shown as not configured. Aggregate byte accounting does not establish individual file sizes, provider receipt, token usage, cost, or vulnerability status. The summary uses only fields already validated and published by the coverage gate.

For successful coverage checks with a verified PR URL and at most 200 confirmed reports (including an accepted empty scope), expand **Copy verified coverage JSON for offline review** in the same summary. Save the JSON code block as a UTF-8 evidence file and use the offline verifier above with independently trusted PR revisions and limits. It is the same sanitized record as `coverage_evidence`, not a signature or evidence of human review. For larger records or missing PR link context, consume the complete job output instead; the summary never provides a truncated record as if it were complete. Failed gates do not show copyable evidence. No additional job, artifact upload, permission or provider request is needed.

If the audit job fails but emits a consistent partial result for the expected PR revisions, the failed coverage gate also shows reconciled diagnostic counts, eligible/confirmed/failed counts by supported extension, the configured cumulative byte limit and recorded remaining budget, and stage-specific recovery guidance. Use the extension breakdown to prioritize the affected languages and the remaining budget to diagnose the failed run, not as permission or a budget allowance for another run. This helps distinguish source retrieval or budget failures from provider response and comment publication failures. Review existing comments before retrying an ambiguous publication, and inspect the audit job's errors before spending more provider requests. Missing, stale, inconsistent, cancelled or skipped results receive only the ordinary failure guidance. Partial diagnostics never publish a verified coverage record, review index, or report links, and the gate still fails.

## Contributing

Pull requests are welcome! Let's make Web3 safer, one commit at a time.

Use Node.js 24 and run `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm run build`, and `pnpm test` before submitting changes. Develop against the committed lockfile; only the Action bundle and its license notices belong in `dist/`. The executable-bundle smoke tests also run the checked-in `dist/index.js` with real Actions SDK event, output and summary files, a loopback-only fake GitHub API, and synthetic provider responses. They verify accepted and rejected scope previews, provider-specific routing, authentication and request/response shapes for all six supported providers, and confirmed audit coverage without real credentials, source disclosure or paid API calls. They do not establish live provider availability or model compatibility. Run just these scenarios with `node --test tests/bundled-action.test.mjs`.

The same smoke suite exercises the guarded example's actual scope and coverage verification scripts around the bundled action, using the example's shared scope settings. It checks confirmed report evidence, intentionally skipped empty scopes, rejected required scopes, and incomplete coverage caused by a per-file byte limit. These are local workflow-contract tests with synthetic GitHub and provider fixtures, not a live GitHub Actions run.

---

*If you find this project helpful, please consider leaving a ⭐ to support open-source Web3 security!*
