# Custom store push API

A custom-built store sends its orders, and optionally its products, to Mind your Business. Connect the store under Business, Online stores, Connect a store, Custom-built store. The address and the push key are shown once. If the key is lost, use Replace key on the store's Connection tab; the old key stops working at once.

## Endpoints

| Method and path | Body |
|---|---|
| `POST /api/v1/businesses/{businessID}/stores/{storeID}/ingest/orders` | `{"orders": [Order, ...]}` |
| `POST /api/v1/businesses/{businessID}/stores/{storeID}/ingest/products` | `{"products": [Product, ...]}` |

Send `Authorization: Bearer <push key>` and `Content-Type: application/json`. Call from your server only: the key is a secret.

## Order

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | Your order id. Sending the same id again updates the order |
| `number` | string | no | Shown to the owner. Defaults to `id` |
| `created_at` | RFC 3339 time | yes | When the order was placed; not in the future |
| `updated_at` | RFC 3339 time | no | When it last changed; a refund is dated by this |
| `status` | string | yes | `pending`, `paid`, `partially_refunded`, `refunded` or `cancelled` |
| `currency` | string | no | ISO code, default `ZAR`. Other currencies are kept but not recorded in the books |
| `customer` | object | no | `{"name": "...", "email": "..."}`. The email links the buyer to a customer |
| `subtotal`, `discount`, `shipping`, `tax` | amount | no | `tax` is the VAT included in `total` |
| `total` | amount | yes | What the buyer paid, VAT included. An order with no total is kept but not recorded in the books |
| `refunded` | amount | no | Total refunded so far, as a positive amount |
| `items` | array | no | `[{"name", "sku", "quantity", "unit_price", "total"}]`. `name` is required per item |

Amounts are rand with up to two decimals, as a JSON number or a string (`1150`, `"1150.00"`). Thousands separators and currency symbols are refused rather than guessed.

## Product

`{"id", "name", "sku", "price", "stock_quantity", "status"}`. `id` and `name` are required. A product whose SKU matches one in Inventory is linked to it.

## Response

```json
{"received": 2, "saved": 2, "new": 1, "changed": 1, "entries_posted": 1, "problems": []}
```

Orders with a problem are listed in `problems` as `{"index", "id", "message"}` (the position in your list, your id, and what is wrong) and the rest are saved. Send the corrected order again.

## Limits and errors

| Status | Meaning |
|---|---|
| 400 | Not valid JSON, or a field this page does not list. Unknown fields are refused so a typo is not silently ignored |
| 401 | Missing or wrong key |
| 409 | The store is paused in Mind your Business |
| 422 | A field has the wrong type, or more than 200 orders or products in one request |
| 429 | More than 120 requests a minute for this store. Wait for `Retry-After` |

## Example

```bash
curl -X POST "https://business.example.co.za/api/v1/businesses/<businessID>/stores/<storeID>/ingest/orders" \
  -H "Authorization: Bearer <push key>" \
  -H "Content-Type: application/json" \
  -d '{"orders":[{"id":"1001","number":"1001","created_at":"2026-12-01T14:30:00+02:00","status":"paid","currency":"ZAR","total":"1150.00","tax":"150.00","customer":{"name":"Lerato Dube","email":"lerato@example.co.za"},"items":[{"name":"Rooibos tin","sku":"RB-1","quantity":2,"unit_price":"575.00","total":"1150.00"}]}]}'
```
