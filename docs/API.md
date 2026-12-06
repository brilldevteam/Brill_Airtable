# Brill Tables API

Everything the app does goes through a JSON HTTP API, and the same API works with a **personal API token**.

## Tokens

1. Open **Account settings → API tokens** and create a token. It is shown **once** — copy it then.
2. Send it on every request:

```
Authorization: Bearer brl_xxxxxxxxxxxxxxxx
Content-Type: application/json
```

A token acts as you, with exactly your permissions (a client invited to one base can only reach that base).
Tokens can't change account settings or create more tokens. Delete a token to revoke it immediately.

## Common calls

| What | Request |
|---|---|
| Your workspaces and bases | `GET /api/workspaces` |
| A base's tables | `GET /api/bases/:baseId` |
| A table's fields and views | `GET /api/tables/:tableId` |
| Records of a view (filters and sorts of that view apply) | `GET /api/views/:viewId/records` |
| Create a record | `POST /api/tables/:tableId/records` `{ "cells": { "Name": "Hello" } }` |
| Update a record | `PATCH /api/records/:recordId` `{ "cells": { "<fieldId>": "value" } }` |
| Delete a record | `DELETE /api/records/:recordId` |

When creating records, cell keys may be field names or field ids. Select fields take option names.

```bash
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"cells":{"Name":"From curl"}}' https://YOUR-HOST/api/tables/tblXXXX/records
```

## Webhooks

In a base, open the base menu (click its name) → **Webhooks**, and add the URL to call. Optionally limit it to one table.

When something changes, Brill Tables POSTs JSON:

```json
{ "event": "records.created", "baseId": "bse…", "tableId": "tbl…", "recordId": "rec…", "at": "2026-12-06T10:00:00.000Z", "webhookId": "whk…" }
```

Events: `records.created`, `records.updated`, `records.deleted`, `schema.changed` (fields or tables), and `test`.
The message carries **ids only** — fetch the record with your API token if you need the data.

Verify the sender with the secret shown in the dialog: the `X-Brill-Signature` header is
`sha256=` + hex HMAC-SHA256 of the raw request body using that secret.

```js
const expected = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
```

A failed delivery is retried once; after 20 failures in a row the webhook is paused (switch it back on in the dialog).
Webhook URLs can't point at private or local networks.

Zapier, Make and n8n: use their "Webhooks" trigger with this URL and their "HTTP" action with your token to read the record.
