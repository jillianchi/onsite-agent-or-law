# AWS production reference architecture

This is a proposed production deployment using the demo's existing application API contract and verified external call names. Hosting, DynamoDB, scheduled Lambda invocation, per-customer wallet OAuth, merchant order integration and Stripe webhooks still need implementation. Current API handlers run in Next.js; this reference moves them to Lambda and serves a static storefront through CloudFront/S3.

## Annotated architecture image

The image keeps the original AWS service order and places all AWS components inside the AWS boundary. One Lambda deployment handles both API requests and separate scheduled invocations. The background handler uses deterministic application code, not another model call.

![Annotated AWS architecture for the OpenRouter commerce demo](aws-openrouter-architecture-annotated.png)

[Open full-size PNG](aws-openrouter-architecture-annotated.png) · [Editable SVG](aws-openrouter-architecture-annotated.svg) · [Original diagram source](aws-agentic-merchant.jpg)

## What is necessary?

This is one simple production option for a modest workload. The application does not require these exact AWS services.

| Capability | Reference choice | Requirement |
| --- | --- | --- |
| Storefront and backend hosting | CloudFront/S3 + API Gateway/Lambda | Hosting is needed; this AWS combination is a deployment choice. |
| Saved instructions and payment state | DynamoDB | Durable state is needed for unattended purchases; DynamoDB is replaceable. |
| Resume after restock and Link approval | EventBridge Scheduler invokes the same Lambda | A reliable trigger is needed; polling is the simplest reference here. Inventory events can reduce delay and polling. |
| Queue and separate worker | Omitted | SQS and a separate Lambda are optional for buffering, independent scaling and workload isolation. Configure retry/failure handling even without SQS. |
| Model provider | OpenRouter routes to the selected provider | Bedrock is one optional provider, not an additional required inference hop. |
| Purchase confirmation email | Resend | Used for this demo's OOS notification; another email provider can replace it. |

The Lambda entry point must dispatch API Gateway events to request handlers and scheduled events to `tick()`. Each invocation finishes after bounded work; saved state allows later invocations to continue. Keep batches bounded, use leases and idempotency, and recheck stock and price before payment. The scheduled code shares the Lambda deployment but does not run inside an open chat request.

`Validate & dispatch tool_calls` is local application code. The model requests `get_products`, `show_recommendations` or `prepare_purchase`; the application maps those requests to catalog lookup, `selectRecommendations()` and `preparePurchaseDraft()`. Preparing a purchase only opens a review form. Payment uses separate checkout or saved-watch processing after the required customer confirmation and approval.

## Minimal edits to the original image

| Original element | Edit |
| --- | --- |
| CloudFront, S3, API Gateway, Lambda | Keep. Route CloudFront static requests to S3 and `/api/*` requests to API Gateway; remove the S3-to-API Gateway request arrow. |
| `bedrock-handler.js` | Rename to `Commerce API handler`; include chat, checkout and saved-watch endpoints. |
| `ConverseCommand` arrow to Bedrock | Replace with Lambda → OpenRouter (`POST /api/v1/chat/completions`) → Bedrock / other model providers. OpenRouter belongs outside the AWS boundary. |
| MCP server / `callMCPTool()` | Replace with `Commerce tool functions`; catalog lookup and draft validation run in application code. |
| Merchant system | Keep catalog/inventory/order system. Add DynamoDB inside AWS for purchase instructions, reservations/references, leases and payment state. |
| Single Lambda | Keep one Lambda deployment; dispatch scheduled EventBridge Scheduler invocations to the background purchase handler. SQS and a separate worker are optional later. |
| Stripe Payments | Keep PaymentIntents and the browser's `stripe.confirmPayment()` arrow. Label the browser `Stripe Elements`; add a separate Link Agent Wallet box and worker-to-Stripe SPT payment arrow. |
| No email component | Add Resend → customer email, triggered only after a successful restock purchase in this demo. |

Use short product-level labels in the system image. The sequences below contain the call details. AWS IAM/Secrets Manager, CloudWatch and webhook authentication belong in a supporting operations note.

## System diagram

```mermaid
flowchart LR
    Browser["Customer browser<br/>Storefront + Stripe Elements"]
    OR["OpenRouter<br/>Chat Completions API"]
    Other["Other model providers"]
    Stripe["Stripe Payments<br/>PaymentIntents"]
    Link["Link Agent Wallet<br/>Approval + SPT"]
    Email["Resend<br/>Confirmation email"]
    Merchant["Merchant systems<br/>Catalog, inventory, orders"]

    subgraph AWS["AWS — reference production deployment"]
        CF["CloudFront"]
        S3["S3<br/>Static storefront + product images"]
        APIGW["API Gateway"]
        subgraph API["Lambda — commerce API"]
            Handler["Chat + checkout + watch handlers"]
            Tools["Commerce tool functions"]
            Handler -->|"Validate & dispatch tool_calls"| Tools
            Worker["Scheduled handler: tick / processWatch / processOrderConfirmation"]
        end
        Bedrock["Amazon Bedrock"]
        DB[("DynamoDB<br/>Purchase instructions + order state")]
        Events["EventBridge Scheduler<br/>Periodic inventory + approval checks"]
        CF -->|"Static content"| S3
        CF -->|"/api/*"| APIGW
        APIGW --> Handler
        Handler <--> DB
        Events --> Worker
        Worker <--> DB
    end

    Browser <--> CF
    Handler -->|"POST /api/v1/chat/completions"| OR
    OR --> Bedrock
    OR --> Other
    Tools <--> Merchant
    Worker <--> Merchant
    Handler -->|"Create / retrieve PaymentIntent"| Stripe
    Handler -->|"clientSecret via API response"| Browser
    Browser -->|"stripe.confirmPayment()"| Stripe
    Worker -->|"Spend request / approval / retrieve SPT"| Link
    Browser -->|"Customer approval in Link"| Link
    Worker -->|"Confirm PaymentIntent with SPT"| Stripe
    Worker -->|"POST /emails"| Email
    Email --> Browser
```

## Normal payment sequence

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Customer / browser
    participant API as API Gateway + Lambda
    participant OR as OpenRouter
    participant Merchant as Catalog / inventory
    participant DB as DynamoDB
    participant Stripe as Stripe Payments

    Customer->>API: POST /api/chat {message, model, conversationHistory}
    API->>OR: POST https://openrouter.ai/api/v1/chat/completions<br/>{model, messages, tools, provider}
    OR-->>API: tool_calls: get_products
    API->>Merchant: Read catalog and current variant availability
    Merchant-->>API: Products, prices, inventory
    API->>OR: POST /api/v1/chat/completions<br/>Append assistant tool call + tool result
    OR-->>API: tool_calls: prepare_purchase
    API->>API: Validate product, variant and purchase draft
    API-->>Customer: {message, watchDraft}

    Customer->>API: POST /api/checkout/<br/>{action: "create", draft, requestId}
    API->>Merchant: Validate price and reserve selected stock
    API->>DB: Persist checkout and reservation reference
    API->>Stripe: POST https://api.stripe.com/v1/payment_intents<br/>amount, currency=usd, automatic_payment_methods[enabled]=true,<br/>metadata[purchase_id]
    Note over API,Stripe: Idempotency-Key: commerce-direct-{checkoutId}
    Stripe-->>API: PaymentIntent {id, client_secret, status}
    API->>DB: Save paymentIntentId
    API-->>Customer: {watch, paymentData}

    Customer->>API: POST /api/checkout/ {action: "open", id}
    API->>Stripe: GET /v1/payment_intents/{paymentIntentId}
    Stripe-->>API: Same PaymentIntent + client_secret
    API-->>Customer: paymentData {clientSecret, paymentIntentId, amount, currency}
    Customer->>Customer: Mount Elements with clientSecret<br/>PaymentElement + ExpressCheckoutElement + AddressElement
    Customer->>Stripe: stripe.confirmPayment({elements,<br/>confirmParams: {return_url}, redirect: "if_required"})
    Note over Customer,Stripe: Regular Link is an eligible checkout payment method.<br/>No Link Agent Wallet spend request is created.
    Stripe-->>Customer: PaymentIntent status

    Customer->>API: POST /api/checkout/ {action: "verify", id}
    API->>Stripe: GET /v1/payment_intents/{paymentIntentId}
    Stripe-->>API: Authoritative payment state
    API->>API: Verify ID, amount, currency, metadata and status
    alt status = succeeded
        API->>DB: Mark purchase paid, idempotently
        API-->>Customer: {watch: {status: "purchased"}}
        Customer->>Customer: Show order confirmation
    else payment incomplete or processing
        API-->>Customer: Current pending state; no paid-order confirmation
    end
    opt Production addition: asynchronous reconciliation
        Stripe-->>API: payment_intent.succeeded webhook
        API->>API: Verify signature and deduplicate event<br/>Retrieve and validate PaymentIntent
        API->>DB: Reconcile payment/order idempotently
    end
```

## Out-of-stock payment sequence

```mermaid
sequenceDiagram
    autonumber
    actor Customer
    participant API as API Gateway + Lambda
    participant DB as DynamoDB
    participant Merchant as Inventory / commerce system
    participant Events as EventBridge Scheduler
    participant Worker as Same Lambda / scheduled handler
    participant Link as Link Agent Wallet
    participant Stripe as Stripe Payments
    participant Email as Resend

    Note over Customer,Link: Production prerequisite: authenticated buyer<br/>with per-customer Link OAuth authorization
    Customer->>API: POST /api/watches/<br/>{productId, model, color, quantity, maxTotalCents, expiresDays}
    API->>API: Validate purchase constraints and wallet binding
    API->>DB: Save watch; status = watching
    API-->>Customer: 201 {watch}
    Note over Customer,Events: Customer leaves the storefront.<br/>Saved instructions remain active.

    Events->>Worker: Scheduled invocation → tick()
    Note over Worker,Merchant: Each invocation checks due watches.<br/>If stock is unavailable, retain watch and finish.
    Worker->>DB: Claim eligible watch using conditional lease
    Worker->>Merchant: Recheck price, availability and reserve stock
    Worker->>Worker: Enforce expiry, quantity and maxTotalCents
    Worker->>Link: link-cli spend-request create<br/>--credential-type shared_payment_token<br/>--network-id NETWORK_ID --amount AMOUNT --currency usd<br/>--no-request-approval --idempotency-key commerce-watch-{watchId}
    Link-->>Worker: {id: lsrq_..., status}
    Worker->>DB: Persist spendRequestId
    Worker->>Link: link-cli spend-request request-approval lsrq_...
    Link-->>Worker: {approval_url}
    Worker->>DB: Save approval URL; status = awaiting_approval
    Link-->>Customer: Approval request in Link
    Note over Worker,Events: End invocation while awaiting approval.<br/>A scheduled job resumes processing; no Lambda sleeps or long-polls.

    Customer->>Link: Approve purchase
    Events->>Worker: Scheduled reconciliation for saved watch
    Worker->>DB: Claim watch; load saved spendRequestId
    Worker->>Link: link-cli spend-request retrieve lsrq_...
    Link-->>Worker: {status, amount, currency, shared_payment_token: {id: spt_...}}
    alt Approved with valid SPT and matching purchase constraints
        Worker->>Stripe: POST https://api.stripe.com/v1/payment_intents<br/>amount, currency=usd, confirm=true,<br/>payment_method_data[shared_payment_granted_token]=spt_...,<br/>metadata[watch_id], metadata[link_spend_request_id]
        Note over Worker,Stripe: Idempotency-Key: commerce-watch-payment-{watchId}<br/>SPT remains server-side.
        Stripe-->>Worker: PaymentIntent {id, status, amount, currency}
        alt status = succeeded
            Worker->>DB: Mark purchased; persist confirmation-email job
            Worker->>Merchant: Record confirmed order (production integration)
            Worker->>Stripe: GET /v1/payment_intents/{id}?expand[]=latest_charge
            Stripe-->>Worker: latest_charge.receipt_url
            Worker->>Email: POST https://api.resend.com/emails<br/>{from, to, subject, html, text}
            Note over Worker,Email: Idempotency-Key: commerce-confirmation-{watchId}
            Email-->>Worker: {id} — email accepted
            Worker->>DB: Save email acceptance state
            Email-->>Customer: Back-in-stock order confirmation + receipt link
        else Payment not succeeded
            Worker->>DB: Persist pending / review state; no success email
        end
    else Approval still pending
        Worker->>DB: Keep awaiting_approval; schedule another check
    else Declined or expired before payment
        Worker->>Merchant: Release reservation
        Worker->>DB: Close watch without payment
    end
```

## Scope and call conventions

- `/api/chat`, `/api/checkout/` and `/api/watches/` are this application's routes, not Stripe endpoints. Keep these paths when mapping handlers to API Gateway.
- Link operations use the exact CLI command interface implemented by this build; each command also uses `--format json`. The create command additionally supplies context, line items and a total. The demo adds `--test` and uses a `profile_test_` profile. Production requires an adapter using each buyer's OAuth credentials, not the laptop's shared CLI login.
- Merchant inventory lookups/reservations and order creation are integration responsibilities; no merchant HTTP endpoint names are prescribed here. DynamoDB leases and scheduled handlers must be idempotent because scheduled invocations and retries can overlap or repeat.
- The demo restock trigger is `POST /api/restock/ {watchId}`. The simplified production reference periodically checks retailer inventory and Link approval using EventBridge Scheduler and short-lived invocations of the same Lambda. Inventory events, SQS and a separate worker can be added later.
- SPT PaymentIntent requests also enable automatic payment methods and disallow redirects. Keep stable idempotency keys on payment retries. Payment uncertainty must be reconciled before retrying or releasing stock.
- Stripe API version in the current integration is `2026-09-30.preview`; confirm product access and supported API versions before a production rollout.
- Signed Stripe webhooks are a production addition. Browser callbacks are not proof of payment. Email delivery is separate from provider acceptance, and email retry never replays a payment.
- The current demo emails the configured fixed address. Production resolves the recipient from the authenticated buyer/order record. The background purchase path does not need another LLM call to authorize or execute payment.
