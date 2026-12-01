# thai-pii-guard

[![CI](https://github.com/narinthon-so/thai-pii-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/narinthon-so/thai-pii-guard/actions/workflows/ci.yml)
![Node 22+](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

**Thai banking, fintech, and retail teams can't send raw customer PII to third-party LLMs.**

`thai-pii-guard` is a lightweight, OpenAI-compatible TypeScript HTTP proxy (`POST /v1/chat/completions`) that deterministically detects and reversibly masks Thai/English PII before requests leave your network, restores original values on the way back, routes around upstream failures with model fallback, and enforces a zero-leak CI evaluation gate.

- **Reversible masking:** `<THAI_ID_1>`, `<THAI_LASER_CODE_1>`, `<PHONE_1>`, `<BANK_ACCT_1>`, `<EMAIL_1>` stored per-request in memory only and restored in a single pass.
- **Thai-specific precision:** Mod-11 checksum validation for 13-digit Thai IDs (ignores order IDs), line-aware context gating for 10–12 digit bank accounts, and Thai ID laser-code detection.
- **Reliability & safety:** Primary → fallback model routing on timeout/429/5xx, pre-restoration output guard (detects leaked raw PII or hallucinated tokens), and `pino` redaction enforcing zero raw PII in logs.

## Architecture

```mermaid
flowchart LR
  App["Client App"] -->|"POST /v1/chat/completions"| Validate["Zod Validation"]
  Validate --> Detect["Thai/EN Detectors<br/>(ID Mod-11, Laser, Phone, Bank, Email)"]
  Detect --> Mask["Reversible MaskSession<br/>(in-memory per request)"]
  Mask -->|"masked messages only"| Primary["Primary LLM<br/>(OpenRouter / OpenAI)"]
  Primary -->|"timeout / 429 / 5xx"| Fallback["Fallback LLM"]
  Primary --> Guard["Output Guard<br/>(raw PII + phantom tokens)"]
  Fallback --> Guard
  Guard --> Restore["Restore Placeholders<br/>+ Drop Session Map"]
  Restore -->|"OpenAI JSON + x-pii-guard-* headers"| App
  Restore -.->|"1 zero-PII JSON line (pino redact)"| Logs["Structured Telemetry"]
```

## Before / After Demo

**1. Your app sends:**
```text
ลูกค้าเลขบัตร 1-1007-01234-56-1 เลเซอร์ ME0-1234567-89 โทร 089-123-4567
โอนเข้าบัญชี กสิกร 123-4-56789-0 อีเมล somchai@demo.co.th (order 9999999999999)
```

**2. Upstream LLM actually receives (masked):**
```text
ลูกค้าเลขบัตร <THAI_ID_1> เลเซอร์ <THAI_LASER_CODE_1> โทร <PHONE_1>
โอนเข้าบัญชี กสิกร <BANK_ACCT_1> อีเมล <EMAIL_1> (order 9999999999999)
```
*(Notice `order 9999999999999` is left intact — it fails the Thai ID Mod-11 checksum.)*

**3. Your app gets back (restored) + headers:**
```http
x-pii-guard-entities: 5
x-pii-guard-fallback: false
x-pii-guard-output-check: pass
```
```text
ลูกค้าเลขบัตร 1-1007-01234-56-1 เลเซอร์ ME0-1234567-89 โทร 089-123-4567
โอนเข้าบัญชี กสิกร 123-4-56789-0 อีเมล somchai@demo.co.th (order 9999999999999)
```

**4. Telemetry log line (zero raw PII):**
```json
{"guard":{"reqId":"req-1","modelRequested":"openai/gpt-4o-mini","modelUsed":"openai/gpt-4o-mini","fallbackUsed":false,"entities":{"THAI_ID":1,"THAI_LASER_CODE":1,"PHONE":1,"BANK_ACCT":1,"EMAIL":1},"totalEntitiesMasked":5,"maskMs":0.02,"upstreamMs":412.5,"totalMs":413.1,"tokens":{"prompt":48,"completion":36,"total":84},"outputCheck":"pass","leakedCount":0,"phantomTokenCount":0}}
```

## Evaluation Benchmark (CI-Gated)

Run `pnpm eval:check` (executed automatically on every push and PR in [`.github/workflows/ci.yml`](.github/workflows/ci.yml)). Full generated report: [`eval/REPORT.md`](eval/REPORT.md) · Synthetic dataset: [`eval/cases.json`](eval/cases.json) (**85 cases**, including **27 hard negatives**).

| Entity | Precision | Recall | F1 | TP | FP | FN |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `THAI_ID` | 1.000 | 1.000 | 1.000 | 17 | 0 | 0 |
| `THAI_LASER_CODE` | 1.000 | 1.000 | 1.000 | 11 | 0 | 0 |
| `PHONE` | 1.000 | 1.000 | 1.000 | 22 | 0 | 0 |
| `BANK_ACCT` | 1.000 | 1.000 | 1.000 | 15 | 0 | 0 |
| `EMAIL` | 1.000 | 1.000 | 1.000 | 16 | 0 | 0 |
| **Overall** | **1.000** | **1.000** | **1.000** | **81** | **0** | **0** |

| Gate Check | Actual | Threshold | Result |
| --- | ---: | ---: | :---: |
| Upstream PII leak rate (echo mock) | **0 / 81** | `=== 0` | PASS |
| End-to-end restore check | **58 / 58** | `0 failures` | PASS |
| Masking latency overhead (2,550 runs) | **0.006 ms p50 / 0.015 ms p95** | `<= 10 ms` | PASS |

### Manual Live Smoke Test (Local Ollama `qwen2.5:1.5b`)

Beyond the deterministic CI echo-mock gate, the proxy was verified end-to-end against a real local `qwen2.5:1.5b` model over HTTP (`http://127.0.0.1:11434/v1`) with all 5 Thai/EN entity types plus an invalid-checksum 13-digit order ID (`9999999999999`):

- **Wire / log leaks:** `0 / 5` raw PII values sent upstream, `0` raw values or API keys in `pino` JSON logs (`x-pii-guard-output-check: pass`).
- **Round-trip:** `qwen2.5:1.5b` preserved `<THAI_ID_1>`, `<THAI_LASER_CODE_1>`, `<PHONE_1>`, `<BANK_ACCT_1>`, and `<EMAIL_1>` verbatim in Thai (including repeated references), and all occurrences restored losslessly.
- **Latency share:** `1.53 ms` cold mask vs `5,786 ms` local CPU inference (`0.026%` overhead; `168` prompt / `142` completion tokens).

## Quickstart

### Local (Node.js 22+ & pnpm)

```bash
pnpm install --frozen-lockfile
cp .env.example .env
# Set UPSTREAM_API_KEY in .env (e.g. OpenRouter or OpenAI key)
pnpm dev
```

Send a request:

```bash
curl -s http://localhost:3000/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{
    "messages": [
      {"role": "user", "content": "สรุปเคสลูกค้า บัตร 1-1007-01234-56-1 โทร 089-123-4567 บัญชี กสิกร 123-4-56789-0"}
    ]
  }'
```

### Docker

```bash
docker build -t thai-pii-guard .
docker run --rm -p 3000:3000 \
  -e UPSTREAM_API_KEY=sk-or-... \
  -e PRIMARY_MODEL=openai/gpt-4o-mini \
  -e FALLBACK_MODEL=anthropic/claude-3.5-haiku \
  thai-pii-guard
```

### Local LLM via Ollama (no API key required)

```bash
ollama pull qwen2.5:1.5b
UPSTREAM_BASE_URL=http://127.0.0.1:11434/v1 \
PRIMARY_MODEL=qwen2.5:1.5b \
UPSTREAM_TIMEOUT_MS=60000 \
pnpm dev
```

### Tests & Eval Commands

```bash
pnpm typecheck    # TypeScript strict check
pnpm test         # Unit, route (app.inject), telemetry & e2e tests (83 tests)
pnpm eval         # Print detector, zero-leak & latency report
pnpm eval:check   # Fail non-zero on any regression
```

## Configuration

| Env Var | Default | Description |
| --- | --- | --- |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Server bind address |
| `UPSTREAM_BASE_URL` | `https://openrouter.ai/api/v1` | OpenAI-compatible upstream base URL |
| `UPSTREAM_API_KEY` | *(empty)* | Bearer token sent upstream (redacted in logs) |
| `PRIMARY_MODEL` | `openai/gpt-4o-mini` | Default model if caller omits `model` |
| `FALLBACK_MODEL` | *(unset)* | Fallback model on timeout, network error, 429, or 5xx |
| `UPSTREAM_TIMEOUT_MS` | `15000` | Per-attempt `AbortSignal` timeout |
| `OUTPUT_GUARD_MODE` | `flag` | `flag` (header + log) or `block` (HTTP 502) on output guard failure |
| `LOG_LEVEL` / `PRETTY_LOGS` | `info` / `false` | `pino` logging config |

## Known Limitations & Design Tradeoffs

Intentional scope boundaries (see [`DECISIONS.md`](DECISIONS.md) for the threat model, false-positive policy, and build-vs-buy rationale):

- **Non-streaming only:** `stream: true` returns HTTP `400` (`streaming_not_supported`) because reversible unmasking + output validation require inspecting complete placeholder tokens before emission.
- **Structured Thai PII only:** Free-text Thai person names and street addresses are out of scope (requires NER with significantly higher latency and false-positive rate).
- **No prompt-injection classifier:** Kept out intentionally — regex blocklists provide false confidence without real defense.
