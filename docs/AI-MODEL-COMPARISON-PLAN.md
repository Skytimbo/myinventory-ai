# GPT-6 Luna comparison plan

**Status: not run. No paid call may be made until the owner approves the budget.**

Decide whether GPT-6 Luna is good enough to replace GPT-4o, which OpenAI retires on 2027-01-14, and whether reasoning or a Terra fallback is worth enabling. The GPT-4o baseline can only be measured before that date.

## Test set

12 items, one photo each: the four in `ai-eval-photos/` plus eight new ones.

- Three branded items with legible text, three generic household items, two natural or worthless objects, two unmarked antiques, one animal-material item, and one blurry photo.
- No people, documents, addresses, serial numbers, or screens. Strip location metadata first: photos are sent to OpenAI byte for byte.
- Before any run, record for each item an acceptable name and category, the text that must be read, and `expected-status.txt`.

## Configurations

| | Identify | Fallback | Valuation | Effort |
|---|---|---|---|---|
| A. Baseline | `gpt-4o-mini` | `gpt-4o` | `gpt-4o` | n/a |
| B. Proposed default | `gpt-6-luna` | off | `gpt-6-luna` | `none` |
| C. Luna with reasoning | `gpt-6-luna` | off | `gpt-6-luna` | `low` |
| D. Terra | `gpt-6.1-terra` | off | `gpt-6.1-terra` | `none` |

D runs Terra on every item because too few items would trigger it as a fallback to judge it.

## Steps

1. **Smoke test:** one item with B, then C (4 calls). This confirms that Luna accepts JSON mode, `seed`, and `temperature: 0`. Stop if any request is rejected.
2. **Comparison:** each configuration three times over the 12 items, using a temporary OpenAI project and key with a hard spend limit.
3. **Score** names, categories, and descriptions with the configuration hidden, then fill in the results.

```bash
AI_IDENTIFY_MODEL=gpt-4o-mini AI_IDENTIFY_FALLBACK_MODEL=gpt-4o AI_VALUATION_MODEL=gpt-4o pnpm ai:eval ai-eval-photos --out   # A
pnpm ai:eval ai-eval-photos --out                                                                                            # B
AI_REASONING_EFFORT=low pnpm ai:eval ai-eval-photos --out                                                                    # C
AI_IDENTIFY_MODEL=gpt-6.1-terra AI_VALUATION_MODEL=gpt-6.1-terra pnpm ai:eval ai-eval-photos --out                           # D
```

## Measures

| Measure | Source | Luna passes if |
|---|---|---|
| Correct name and category | Blind scoring | No worse than A by more than 2 of 36 |
| Required text read | Blind scoring | No worse than A by more than 1 of 9 |
| Invented brand, maker, or material | Blind scoring | No more than A |
| Valuation status matches expected | `match` | No worse than A by more than 2 of 36 |
| Failed or invalid responses | `summary.failures` | At most 1 of 36 |
| Latency, median and maximum | `usage` | Median no more than 1.5 times A |
| Tokens and cost | `usage` | Reported; not a gate |

With 12 items this finds large regressions, not small differences. Prefer B over C unless C is clearly more accurate. Enable Terra as a fallback only if D fixes items Luna gets wrong with confidence below 0.4; otherwise it would never run on them.

## Budget

Estimated from list prices on 2026-12-28, assuming about 3,000 image tokens per photo on GPT-6 (OpenAI does not publish Luna's or Terra's image multiplier), 200-250 output tokens per call, and 2,000 reasoning tokens per item for C.

| Configuration | Per item | 36 item runs |
|---|---|---|
| A | $0.017 | $0.61 |
| B | $0.0011 | $0.04 |
| C | $0.0021 | $0.08 (at most about $0.95 if every call hits its token limit) |
| D | $0.011 | $0.39 |

Expected total: about **$1.15**. Requested hard limit: **$3**.
