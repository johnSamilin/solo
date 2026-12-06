# Semantic Search Relevance — What We Need From You

## Goal

Before touching quantization, chunking or ranking in `instruments/semantic-search`,
we need ground truth: a small, honest evaluation set collected from a real Solo
archive. Without it every "improvement" is guesswork — we cannot tell whether
int8 storage, the 128-token chunk limit, BM25 fusion or the tag boost is what
hurts relevance.

This document describes exactly what input is needed from you, in what format,
and how it will be used.

## Why your input is required

- Relevance is subjective and corpus-dependent. Your notes (mixed RU/EN,
  paragraph tags, long diary-style paragraphs) are unlike public benchmarks.
- The current pipeline has several tunable knobs (quantization format, chunk
  splitting, RRF behavior, `TagBoostWeight = 0.15`), and choosing between them
  requires measured `Recall@10` / `nDCG@10`, not intuition.
- Privacy: the evaluation set never needs to leave your machine. Only aggregate
  metrics (numbers) are used to compare variants.

## 1. The gold query set (the main deliverable)

Collect **30–50 real queries** you actually typed (or would type) into Solo
search. For each query, note which paragraphs/notes *should* be found.

Suggested format — a simple JSON file (kept private, not committed):

```json
[
  {
    "query": "планы на отпуск в Японии",
    "expected": ["notebook/travel.html#1"],
    "relevant": ["notebook/travel.html#3"],
    "notes": "found only by exact words today, should match by meaning"
  },
  {
    "query": "how I fixed the deploy script",
    "expected": ["work/notes/deploy.html#0"],
    "notes": "long paragraph, key sentence is at the end (128-token truncation suspect)"
  }
]
```

Conventions:

- `expected` — must appear in top-10 (hard requirement).
- `relevant` — nice to have in top-20 (soft signal).
- `#N` is the paragraph index (the same `paragraphIndex` Solo returns in search
  results). If unsure, the file path alone is fine — the harness will treat any
  paragraph of that file as a hit.
- Aim for a mix: ~1/3 pure-meaning (no keyword overlap), ~1/3 exact Russian
  morphology cases, ~1/3 long-paragraph cases.

## 2. Bad-result examples (cheap, high value)

For 5–10 queries where current results annoyed you, record what was returned
versus what you expected. The `solo-search query` JSON already contains
`semanticScore` / `lexicalScore` / `tagMatched` per hit — paste a couple of
these responses. This lets us attribute failures to a specific track:

- semantic score high, result wrong → embedding/chunking problem;
- lexical score high, result wrong → BM25/stemming problem;
- correct paragraph exists but ranks below tag-boosted noise →
  `TagBoostWeight` problem.

## 3. Decisions we need from you

| Decision | Options | Default if no answer |
|---|---|---|
| Index size vs precision | keep int8 (~1 B/dim) vs float16 (~2 B/dim) | keep int8 unless eval shows degradation |
| Evaluation corpus | run harness on your real archive vs a synthetic copy | real archive, metrics only, no content leaves the machine |
| Query language mix | RU-heavy / EN-heavy / balanced | balanced, matching your actual usage |
| Effort budget | full eval kit first, or quick wins (fix reindex, long-paragraph split) in parallel | do quick wins in parallel with collection |

## 4. What we build once the set exists

- `instruments/semantic-search/cmd/solo-eval/` — a small Go harness that runs
  the gold set through the current pipeline and prints `Recall@10`, `nDCG@10`
  and per-track diagnostics.
- A/B flags: `float32` vs `int8` embeddings, chunk-splitting for paragraphs over
  `maxSeqLen`, BM25 zero-score exclusion from RRF, tag-boost weight sweep.
- A regression baseline: the numbers go into the README so future model or
  ranking changes are checked against the same gold set.

## Acceptance

The kit is useful when we can answer, with numbers: "switching X improves
Recall@10 by Y on your archive" — for at least the quantization and
long-paragraph questions.
