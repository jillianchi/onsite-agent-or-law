# Validation

This repository runs a local Next.js storefront/API and a separate Node purchase worker, with durable state in SQLite. Proposed AWS deployment diagrams are reference material in [ARCHITECTURE.md](ARCHITECTURE.md).

## Checks

Run from the repository root:

```sh
npm test
npm run typecheck
npm run build
```

The 73 automated tests cover:

- Model allowlists, tool support, price ceilings, optional Bedrock pinning, quota errors and request traces.
- Catalog-grounded recommendations, bounded product cards and purchase drafts that cannot execute payments.
- Server-priced checkout, reservations, deduplication, ownership/origin checks and verified Stripe payment outcomes.
- Link approval and SPT payments, idempotent retries, expiry, cancellation, leases and uncertain payment outcomes.
- Repeatable limited-edition restock, OOS-only confirmation email, durable email retries and receipt validation.
- Checkout contention, session-scoped logs and order-closing messages that update with email status.

External inference, payments, Link operations and email are mocked in tests. Passing tests do not verify current provider availability, real payment authorization or email delivery.

## Browser checks

Previous mocked browser walkthroughs covered normal checkout and deferred purchases, including refresh, resuming the same PaymentIntent, cancellation, docked console behavior and mobile layout. Refresh/New chat clear visible logs and conversation while retaining saved purchases. An unfinished checkout remains a compact summary until the customer chooses Resume payment.

The publication cleanup passes the test suite, TypeScript (including unused-local/parameter checks), and an isolated production build without local credentials or purchase data. The original storefront and payment interactions are retained; these checks do not constitute a new live payment or model-provider test.

## Runtime boundaries

- One locally connected Link CLI account; visitor OAuth and hosted multi-customer operation are not implemented.
- Stripe sandbox keys and a test wallet profile are required. Link Agent Wallet access and the configured preview API version must be available to the developer's account.
- The Node worker must keep running to process inventory, approvals, payment reconciliation and email after the browser closes.
- Catalog data is local JSON. Most product images use existing public S3 URLs; the limited-edition tote image is local.
- Bedrock is an availability-gated routing option through OpenRouter, not the default provider or a direct AWS integration.
- Stripe/Resend webhooks, merchant fulfillment, email delivery/bounce tracking and AWS deployment are not implemented.
- Local keys, generated build output, and `.local-commerce` purchase data are ignored by Git.
