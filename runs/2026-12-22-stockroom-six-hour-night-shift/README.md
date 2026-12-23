# Six-hour Night Shift on Stockroom

A genuine, unattended Tywin Night Shift against [varunchauhan12/stockroom](https://github.com/varunchauhan12/stockroom).

| | |
| --- | --- |
| Shift | `shift-4fe6f915-2985-487c-ae16-dcadb0d9415d` |
| Window | 2026-12-21 19:36:04 UTC to 2026-12-22 01:51:04 UTC (6 h 15 min; 01:06 to 07:21 IST) |
| Ended | `duration_elapsed`: the configured window ran out |
| Authorization | 6 exact PR revisions, pinned by base and head SHA ([state.json](shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/state.json)) |
| Discovery | 75 GitHub polls, every 5 minutes, all read-only |
| Model requests | 15 observed, 15 of 18 charged (ceiling: 6 PRs × 3 specialists × 1 request) |
| Execution time | 5 min 13 s; the rest was monitoring |
| Interruptions | None recorded |

**Read the [Morning Brief](MORNING-BRIEF.md)**, Tywin's [original brief](shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/brief.md), or the [full event log](shifts/shift-4fe6f915-2985-487c-ae16-dcadb0d9415d/events.jsonl).

## Results

| PR | Change | Head | Failing tests before → after | Outcome | Patch |
| --- | --- | --- | --- | --- | --- |
| #1 | API contract regression | `a2aa7e1c` | 14 of 133 → 0 | repair validated | [diff](run-5f5f7e07-e0fc-4aca-b0e5-d1607341eccc/repair.diff) |
| #2 | Low-stock threshold regression | `c7ccf9c8` | 11 of 133 → 0 | repair validated | [diff](run-6d5c9413-2a7c-4d90-9c41-60ddc015af69/repair.diff) |
| #3 | Product search filtering regression | `805724f7` | 3 of 133 → 0 | repair validated | [diff](run-33e53668-7e2f-456d-9a93-42b9d84a0467/repair.diff) |
| #4 | Product response field regression | `32ced89d` | 21 of 133 → 0 | repair validated | [diff](run-cc3f81ae-728d-4c92-8e0b-6ff32789160b/repair.diff) |
| #5 | Inventory value calculation regression | `80fc85f6` | 6 of 133 → 0 | repair validated | [diff](run-361c6caa-e710-4295-bf09-622277e7dc88/repair.diff) |
| #6 | Clear filters feature (healthy) | `048348a4` | 0 of 135 | already passing, no model call | none |

55 failing tests were eliminated. Each repair used one attempt per specialist (Investigator, Repair Engineer, Reviewer). Each was validated by re-running the original test suite with an unchanged test inventory. The patches were not applied, published or merged. Stockroom's demo PRs stay open as a test bed.

## Provenance

- All 14 verbatim files in this folder are byte-identical to the private evidence. Their SHA-256 values in [MANIFEST.json](MANIFEST.json) match the 86-file checksum manifest captured on 2026-12-22, before any console work touched the run.
- The private originals are kept on the operator's machine and re-verified against that manifest.
- Redactions are listed in [MANIFEST.json](MANIFEST.json) and explained in [../README.md](../README.md).
- The run used Tywin's economy policy: 1 attempt × 1 request per specialist, macOS Seatbelt confinement, and offline dependency installation. No GitHub, publication, Discord or SonarQube credential was configured.
