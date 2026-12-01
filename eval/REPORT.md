# thai-pii-guard eval report

Cases: **85** (27 hard negatives)

## Detector accuracy

| Entity | Precision | Recall | F1 | TP | FP | FN |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| THAI_ID | 1.000 | 1.000 | 1.000 | 17 | 0 | 0 |
| THAI_LASER_CODE | 1.000 | 1.000 | 1.000 | 11 | 0 | 0 |
| PHONE | 1.000 | 1.000 | 1.000 | 22 | 0 | 0 |
| BANK_ACCT | 1.000 | 1.000 | 1.000 | 15 | 0 | 0 |
| EMAIL | 1.000 | 1.000 | 1.000 | 16 | 0 | 0 |
| **Overall** | 1.000 | 1.000 | 1.000 | 81 | 0 | 0 |

## End-to-end zero-leak (echo mock upstream)

- Upstream leak rate: **0 / 81** raw PII values leaked
- Restore check: 58 / 58 responses fully restored

## Masking latency overhead

| p50 ms | p95 ms | iterations |
| ---: | ---: | ---: |
| 0.006 | 0.015 | 2550 |

## Regression gate: PASS

| Check | Actual | Threshold | Result |
| --- | ---: | ---: | :---: |
| Overall precision | 1.0000 | >= 0.95 | pass |
| Overall recall | 1.0000 | >= 0.95 | pass |
| Upstream PII leaks | 0 | === 0 | pass |
| Restore failures | 0 | === 0 | pass |
| Masking p95 latency | 0.015 ms | <= 10 ms | pass |

