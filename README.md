# Onsite Agent with OpenRouter and Link Agent Wallet

Recyclops is a Dunder Mifflin shopping assistant demonstrating multi-model inference, embedded customer checkout, and approval-based agent purchasing after restock.

## Products and integrations

| Product | Role in this demo |
| --- | --- |
| **OpenRouter** | Server-side Chat Completions and tool calling; model selection, provider routing, capability validation and price ceilings through one API. |
| **Stripe Payments** | PaymentIntents for both customer checkout and agent purchases; server-side amount, currency, identity and payment-status verification. |
| **Stripe Elements / Stripe.js** | In-chat **Payment Element**, **Express Checkout Element** and **Address Element**. Supports card and eligible wallets, including ordinary Link. |
| **Link Agent Wallet** | Restock purchase approval and **Shared Payment Token (SPT)** credentials. The background worker uses Link CLI to access the locally connected buyer's wallet. |
| **Amazon S3** | Serves existing product images over public HTTPS URLs; the catalog is a local JSON file. |
| **Resend** | Sends restock-order confirmations with the purchased item and Stripe receipt after payment succeeds. |
| **Next.js / Node.js / SQLite** | Storefront, API routes and durable inventory/order state shared with a separate Node worker. |

The storefront, API routes and background worker run locally. The code also supports optional Claude routing through OpenRouter to Amazon Bedrock when a compatible endpoint is available. This is not the default route or a direct AWS integration; AWS BYOK is not configured.

## Payment flows

**Customer-present checkout — Stripe Elements**

`Purchase review → /api/checkout → PaymentIntent → Stripe.js confirmPayment → server verification → order confirmation`

The customer pays in chat. Regular Link can be a payment method inside Elements. Refresh restores an unpaid checkout as a compact Resume payment card; resuming uses the same PaymentIntent. This path sends no demo email.

**Deferred purchase — Link Agent Wallet + SPT**

`Buy when available → saved watch → restock → Link spend request → customer approval → SPT → Stripe PaymentIntent → Resend confirmation`

The worker creates a test spend request with `credential-type=shared_payment_token`, requests approval, and retrieves the resulting SPT. It confirms a PaymentIntent using `payment_method_data[shared_payment_granted_token]`. Wallet credentials remain server-side. The buyer can leave the storefront before approving in Link.

The Limited Edition Tote is the dedicated sold-out item. Its **Simulate restock** action allocates only that watch's quantity; subsequent demos still start sold out. Email goes to the recipient configured in `ORDER_CONFIRMATION_TO`.

## Local setup

Requires Node.js 22.13+, npm, and Link CLI signed in to the buyer's account.

```sh
npm --prefix chat-frontend ci
cp chat-frontend/.env.example chat-frontend/.env.local
```

Configure the ignored environment file:

| Variables | Integration |
| --- | --- |
| `OPENROUTER_API_KEY` | Model inference |
| `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PK` | Matching `sk_test_` / `pk_test_` payment keys |
| `NETWORK_ID` | Link SPT `profile_test_` profile |
| `LINK_CLI_PATH` | Optional Link CLI executable path |
| `RESEND_API_KEY`, `ORDER_CONFIRMATION_TO`, `ORDER_CONFIRMATION_FROM` | Restock email; Resend's default sender requires the recipient to own the Resend account |

Run `npm run dev` and `npm run worker` in separate terminals. Open http://127.0.0.1:3000. Both processes read `chat-frontend/.env.local`; restart them after configuration changes.

## Implementation

- [commerce.ts](chat-frontend/src/lib/commerce.ts): assistant prompt, catalog tools and OpenRouter calls. [model-options.ts](chat-frontend/src/lib/model-options.ts): curated models and routing price limits.
- [direct-checkout.ts](chat-frontend/src/lib/direct-checkout.ts): customer PaymentIntents. [link-wallet.ts](chat-frontend/src/lib/link-wallet.ts): Link Agent Wallet spend requests and SPT payment.
- [watch-worker.ts](chat-frontend/src/lib/watch-worker.ts): restock, approval and payment processing. [confirmation-worker.ts](chat-frontend/src/lib/confirmation-worker.ts): independent email processing.
- [catalog.json](chat-frontend/src/data/catalog.json): products and starter prompts. SQLite persists inventory, reservations, orders and worker leases in `chat-frontend/.local-commerce/state.sqlite`.

**Demo console → Requests** exposes redacted OpenRouter, Link CLI, Stripe and Resend requests/results. Refresh/New chat resets visible logs while saved purchase state persists. Model changes preserve the current conversation; automatic model fallback is not enabled.

Payments use sandbox credentials. The server enforces catalog prices, reservations, stable idempotency keys and verified payment status. This local deployment uses one connected Link account and loopback-only purchase mutations. OpenRouter token-price ceilings are separate from the API key's total spending limit.

Run `npm test`, `npm run typecheck` and `npm run build`. See [validation details](docs/VALIDATION.md) for coverage and runtime limits.
