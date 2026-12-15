# Facilitator credit display

Updated 14 December 2026.

The header shows a compact balance control in text and expanded voice modes.
Hover or click opens the details; keyboard activation and Escape are supported.
Hover does not move focus away from the composer. The former full-width credit
row is removed. The minimized voice dock remains focused on call controls.

## Balance meanings

- **Remaining:** granted credits minus confirmed spent credits, including any
  funds temporarily held. This is the primary number.
- **Available now:** the server's amount available to admit new requests.
- **Temporarily held:** reservations for usage awaiting confirmation. This is
  shown separately when nonzero and is never described as a final debit.

For example, remaining 98 with a temporary hold of 7 shows **98 credits** in the
header and **91 available now** in details. If the final charge is 1, remaining
becomes 97. The primary number does not temporarily fall to 91 and rebound to 97.
Actual grants/refunds may still increase it; the UI never imposes a decreasing
balance or delays a verified charge.

The existing authenticated read-only balance endpoint now forwards account ID,
granted/spent amounts and revision alongside available/reserved amounts. SSO
already provides these fields. No schema migration, grant, reservation or
settlement behavior changes. Displaying remaining funds is not permission to
spend held credits; backend admission still uses available funds.

Arithmetic uses scaled integers to preserve all 12 decimal places. Compact values
truncate to two places rather than overstate availability; positive sub-cent
values show `<0.01`. Exact values are retained as detail-row title attributes.
The query is user-scoped and versioned. Older revisions cannot replace a newer
snapshot of the same account, while new account identities and genuine top-ups
remain valid. Failed background refreshes retain the last confirmed value with
an explicit stale notice; missing data never becomes a made-up zero.

## Verification

75 unique affected tests passed across the balance model/UI, API projection,
endpoint, main panel and voice panel. Pages Functions compilation passed after
correcting a pre-existing `ckimport` typo in course indexing. The isolated mocked
credit/header preview was inspected at 1280px desktop and 390px mobile widths;
the popover stayed inside the viewport with no horizontal document overflow.
This is component-preview verification, not a signed-in application or real
provider/credit-debit test. Full repository typechecking was stopped after several
minutes without diagnostics and is not claimed as passing.

The frontend and its extended display endpoint should be released together.
No database balances or paid provider calls were used for this UI change.
