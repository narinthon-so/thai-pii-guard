# Architecture & Engineering Decisions (`thai-pii-guard`)

One-page design record covering threat model, detection policy, framework choice, fallback behavior, and zero-PII logging.

## 1. Threat Model & Explicit Blind Spots

**In scope:** Prevent accidental leakage of structured Thai/English customer identifiers (`THAI_ID`, `THAI_LASER_CODE`, `PHONE`, `BANK_ACCT`, `EMAIL`) in `messages[*].content`, `messages[*].name`, and top-level `user` fields when internal apps call third-party OpenAI-compatible LLM APIs, and prevent raw PII from leaking into application logs or error traces.

**Explicitly out of scope (known blind spots):**
- **Unstructured PII (Thai person names, home addresses, medical notes):** Requires a Thai NER model (e.g. WangchanBERTa / spaCy) with ~50–300 ms latency, heavier deployment footprint, and higher false positives on product/brand names.
- **Adversarial obfuscation:** Base64-encoded PII, Thai word-spelled digits (`หนึ่ง-หนึ่ง-ศูนย์`), or split tokens across turns.
- **Prompt injection / jailbreak filtering:** Intentionally omitted. Static regex blocklists create false security; real prompt-injection defense belongs in a dedicated model/policy layer or tool-permission boundary.
- **SSE Streaming (`stream: true`):** Rejected with HTTP `400`. Safely validating and restoring multi-character placeholders across arbitrary SSE token chunks adds state-machine buffering complexity that should only be introduced when streaming UX is actually required.

## 2. Deterministic Regex + Checksum vs. NER / LLM Redaction

We chose deterministic TypeScript detectors over an LLM redactor or ML NER service:
- **Sub-millisecond overhead:** `0.006 ms` p50 / `0.015 ms` p95 across 85 cases — invisible next to 500–2000 ms upstream LLM latency.
- **Zero model drift & zero upstream dependency:** Redaction never fails due to a secondary LLM outage and never hallucinates edits to non-PII text.
- **Reproducible CI gate:** Every case in `eval/cases.json` produces deterministic TP/FP/FN counts without needing an LLM-as-judge.

## 3. False-Positive Policy (Thai-Specific Ambiguities)

A redactor that masks order numbers, dates, and invoice IDs breaks downstream LLM reasoning. Each detector trades recall vs. precision deliberately:

| Entity | Rule | Tradeoff / Rationale |
| --- | --- | --- |
| `THAI_ID` | 13 digits, leading digit `1`–`8`, Mod-11 checksum | Rejects random 13-digit order/EAN barcodes (`9999999999999`, `8850123456789`). Accepts that a synthetic/corrupted ID with a bad check digit is not masked. |
| `THAI_LASER_CODE` | Hyphenated `AA0-0000000-00` matches directly; bare 12-char requires Thai/EN laser keyword within 40 chars | Prevents SKU/part numbers (`AB1234567890`) from being misclassified as laser codes. |
| `BANK_ACCT` | 10–12 digits **only** with Thai/EN bank/account keyword within line-bounded window (`60` chars before / `25` chars after) | Bare 10-digit numbers are ambiguous (order IDs, timestamps, phones). Stopping lookahead at `\n` prevents next-line labels (`โทร: 086...\nบัญชี: ...`) from stealing phone numbers on the line above. |
| `PHONE` | Valid Thai mobile (`06`/`08`/`09`), landline (`02`–`07`), or `+66`; phone keywords (`โทร`, `เบอร์`, `ติดต่อ`, `phone`) beat bank keywords when closer | Handles Thai PromptPay ambiguity where a phone number and bank account appear in the same ticket. |

Overlap resolution is deterministic: `EMAIL` > `THAI_ID` > `THAI_LASER_CODE` > `BANK_ACCT` > `PHONE` after confidence and span length.

## 4. Build vs. Buy (Prior Art)

- **Microsoft Presidio (`data-privacy-stack/presidio`):** Includes a built-in `TH_TNIN` Thai ID recognizer, but ships as a Python/spaCy service without an OpenAI proxy, model fallback, or Thai bank/laser defaults.
- **`daslabhq/pii-proxy` & `nuttakulsv/thai-pii-scan`:** Validate real Thai PDPA demand. `thai-pii-guard` focuses specifically on a zero-Python Node.js/TypeScript OpenAI proxy with reversible per-request sessions, model fallback, structured zero-PII telemetry, and an automated zero-leak CI gate.

## 5. Framework Choice: Fastify 5 over NestJS / Hono / Rust

- **Over NestJS:** A single-route proxy needs zero DI container or decorator metadata overhead; Fastify's built-in `pino` logger (`redact` support) and port-free `app.inject()` tests match a zero-PII proxy directly.
- **Over Hono:** Fastify is standard for Node.js server deployments and provides native `pino` integration out of the box.
- **Over Rust (`axum`):** Masking already runs at `0.015 ms` p95 vs. `500+ ms` LLM network latency, so rewriting in Rust saves <0.02 ms while raising maintenance friction for Node.js/TypeScript teams.

## 6. Fallback, Output Guard & Zero-PII Logging

- **Fallback policy:** Retries `FALLBACK_MODEL` only on transient failures (`timeout`, network error, HTTP `429`, HTTP `5xx`, malformed upstream JSON). Client/auth errors (`400`, `401`, `403`, `404`) fail fast without wasting a fallback call. Upstream error bodies are never read or logged.
- **Output guard (`flag` vs `block`):** Runs on the **pre-restoration** reply. Flags or blocks (`502`) if the LLM emits raw PII (which it never received) or fabricates a placeholder token (`<THAI_ID_99>`) never issued by the session.
- **Zero-PII logs:** `MaskSession` maps live only in request scope and are garbage-collected on response. `pino` redacts auth headers, bodies, messages, and raw fields; `sanitizeTelemetryEvent` allow-lists only numeric counts/timings/model names; the Fastify error handler never logs raw `JSON.parse` error messages (which can quote request payloads).
