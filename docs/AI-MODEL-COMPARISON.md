# GPT-6 model comparison, 2026-12-28

**Decision:** GPT-6.1 Terra for identification, GPT-6 Luna for valuation, no automatic fallback.

OpenAI retires `gpt-4o` and `gpt-4o-mini` on 2027-01-14. This small test replaced a larger plan (12 items, 144 runs).

## Method

- Four photos, one per item: DeWalt drill, river rock, ceramic mug, fur mukluks.
- The answer key was frozen before the comparison (SHA-256 `5520598c...87a775`). It separates what the photo shows, what only the owner knows, and what is unknown.
- One scored run per model and item, reasoning effort `none`, prompts `identify-v3` and `valuation-v4`.
- "GPT-4o setup" is the production policy: `gpt-4o-mini`, then `gpt-4o` below 0.4 confidence (never triggered), with `gpt-4o` for valuation.
- Costs are estimates from list prices, including cache writes.

## Identification

| Item | GPT-6 Luna | GPT-4o setup | GPT-6.1 Terra |
|---|---|---|---|
| Drill | Right item; missed 18V, invented a side handle | Correct; read DeWalt, XRP, 18V | Correct; also saw the battery was separate |
| River rock | "Patterned rock", correct | "River rock", correct | "Rock", correct |
| Mug | Correct | Correct | Correct |
| Mukluks | **Wrong: "slippers"** | "Fur boots", correct | "Fur-covered winter boots", correct |
| Correct item | 3 of 4 | 4 of 4 | 4 of 4 |
| Median latency | 8.0 s | 13.1 s | 10.0 s |
| Average tokens in / out | 3,486 / 152 | 37,392 / 114 | 3,486 / 136 |
| Average cost | $0.0004 | $0.0057 | $0.0050 |

Luna reported 0.94 and 0.91 confidence on its two bad answers. A fallback that runs below 0.4 would not have caught them.

## Valuation

These are AI judgments. No market evidence was collected, so the amounts are not scored.

| Item | GPT-6 Luna | GPT-4o |
|---|---|---|
| Drill | $15-$60, likely $35 | $30-$70, likely $50 |
| River rock | nonmarketable | nonmarketable |
| Mug (category baseline) | $5-$20, likely $12 | $5-$15, likely $10 |
| Median latency | 7.0 s | 9.9 s |
| Average cost | $0.0006 | $0.0073 |

Both gave an acceptable outcome on all three. Together, the chosen models cost about $0.006 per item, compared with $0.013.

## Limitations

- Four items with one scored run each can show serious mistakes but cannot measure accuracy.
- Luna valued items from its own identifications. Terra identification followed by Luna valuation has not been run together.
- Luna's answers varied: it read 18V in an earlier smoke test but not here.
- The drill was not a blind item, because Luna's smoke-test answers were seen before the key was written.
- The first GPT-4o valuation was refused (403) shortly after access was granted, so the drill baseline was rerun. Its identification was the same.

Total spent: about $0.074, including $0.002 for the smoke test. Raw results are in the gitignored `ai-eval-results/` folder.
