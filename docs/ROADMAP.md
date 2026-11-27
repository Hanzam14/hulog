# Hulog roadmap

The original §10.1–§10.15 features all have implementations in `main` at
`4016754`. See the [current product specification](SPEC.md#10-companion-features)
and the [original owner decisions](decisions/spec-decision-log.md).

## Open items from §10

- **Unverified on owner phones · §10.6, §10.11–§10.15.** Check the native share
  sheet for monthly and yearly cards, airplane-mode recording and single sync,
  recurring suggestions, reference visibility and edit limits, and zero-share
  expenses. Browser checks passed on 2026-11-06. The original phone scenarios
  are in the decision log.
- **Out of scope · §10.11.** The offline queue covers new round payments,
  shared expenses, and settlements. Offline edits, confirmations, deletes,
  shared ipon contributions, personal savings in a signed-in group, and
  Background Sync were excluded from that feature.
- **Out of scope · §10.14.** Hulog has no provider verification for GCash or
  Maya references and no dedicated reference rendering in Changes. The
  original decision also excluded references from export. The current generic
  CSV exporter includes fetched row fields such as `proof_ref`.
