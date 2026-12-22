# 6. Sign-in

**How to read it.** Time runs downwards. The admin page never sees a GitHub token: GitHub gives the code to the
Admin API, the API swaps it for the person's identity, throws the GitHub token away and hands the page its own signed
session token in the URL fragment (which is never sent to a server). Every later call carries that session token.
The routes are in [`worker/src/handler.ts`](../../worker/src/handler.ts); the functions are in the modules named in the table below.

**When sign-in fails.** Once the state checks out (signed here, for the admin page's address), every failure goes back to
the page as `#signin-error=<reason>&nonce=…`, and the page shows the reason only when the nonce is its own: cancelled at
GitHub, a code GitHub doesn't confirm, an account it can't read, GitHub unreachable (logged by the error's name only), or a
state past its 10 minutes. Only a state that wasn't signed here, or names another address, gets the plain-text 400.
At `/auth/login`, a `return` that isn't the admin page's gets the plain-text 400; a missing or malformed nonce goes back
with `#signin-error=` and an empty nonce, which the page ignores (it stays on its sign-in screen).

**Over the rate limit.** A sign-in over the `/auth/*` limit goes back to the page with `#signin-error=` (and
`Retry-After: 60`) when its address can be told safely: the login's `return`, or a state signed here (even expired) at the
callback (`authRateLimited`). Without one, it gets the JSON 429 every other route gets. Plain-text answers all go
through `text()` in [`http.ts`](../../worker/src/http.ts) (`no-store`, `nosniff`).

```mermaid
sequenceDiagram
  autonumber
  participant P as Admin page<br/>src/admin/main.ts
  participant A as Admin API<br/>worker/src/handler.ts → auth.ts, session.ts
  participant GH as GitHub (OAuth + API)
  participant KV as KV WAITING

  P->>P: make nonce, keep it in sessionStorage
  P->>A: GET /auth/login?return=…&nonce=…[&remember=1]
  A->>A: rateLimited? → authRateLimited: back with #signin-error=
  A->>A: authLogin: returnAllowed(return)? nonce format ok?<br/>sign 10-minute state {r, n, c, m?, exp}
  A-->>P: 302 to github.com/login/oauth/authorize?state=…
  P->>GH: person approves the GitHub App
  GH-->>A: GET /auth/callback?code=…&state=…
  A->>A: authCallback: verify state (crypto.ts)<br/>(expired but signed here → #signin-error=)
  A->>GH: POST login/oauth/access_token (code)
  A->>GH: GET /user (with that token)
  A->>A: drop the GitHub token,<br/>sign Session {id, login, m?, exp}<br/>12 h, or 30 days with "remember"
  A-->>P: 302 to return#session=TOKEN&nonce=…<br/>(or #signin-error=…)
  P->>P: nonce matches? store token, remove fragment
  P->>A: GET /session (Bearer TOKEN)
  A->>A: verify token, load access.json (cached)
  alt listed in access.json
    A-->>P: 200 {login, role, …}
  else not listed
    A->>KV: noteWaiting (once)
    A-->>P: 403 notListed
  end
  P->>A: POST /session/refresh (before expiry, from src/admin/github.ts,<br/>the page asks only for remembered sessions)
  A-->>P: new token from now: 30 days, or 12 h and still tab-only
```

Only a 401 (the session is over) leads back to the sign-in screen, and only `notListed` to the waiting screen. When
`GET /session` or the first load fails for any other reason (the network, a 5xx), the page keeps the session and offers
Try again. Signing out, a 401 and the waiting screen also empty the files the page keeps between visits
([`blob-store.ts`](../../src/admin/blob-store.ts)).

## Code

| Step | Where |
|---|---|
| Nonce, redirect to `/auth/login`, reading the fragment | [`src/admin/main.ts`](../../src/admin/main.ts); token storage in [`session-token.ts`](../../src/admin/session-token.ts), [`session.ts`](../../src/admin/session.ts) |
| `authLogin`, `authCallback`, `authRateLimited`, `refreshSession` | [`worker/src/auth.ts`](../../worker/src/auth.ts) (`authCallback`, `refreshSession` and `returnAllowed` in [`http.ts`](../../worker/src/http.ts) are copied by hand into fantasy-timeline's Worker, [diagram 2](02-embed-contract.md#hand-kept-copies)) |
| Signing and verifying state and session tokens (HMAC) | [`worker/src/crypto.ts`](../../worker/src/crypto.ts) (hand-kept copy shared with fantasy-timeline, [diagram 2](02-embed-contract.md)) |
| `/session`, waiting list, `requireSession`, `listedActor`, `loadAccess` | `sessionInfo` in [`account.ts`](../../worker/src/account.ts); `requireSession`, `listedActor` (with `need`, it reads the list fresh), `loadAccess`, `noteWaiting` in [`session.ts`](../../worker/src/session.ts); roles in [`src/shared/access.ts`](../../src/shared/access.ts) |
| Rate limits (`/auth/*` 20/min across instances; general limit) | [`worker/src/ratelimit.ts`](../../worker/src/ratelimit.ts), [`worker/wrangler.toml`](../../worker/wrangler.toml) |
| Refresh | `POST /session/refresh` from [`src/admin/github.ts`](../../src/admin/github.ts) |

Setup of the GitHub App and secrets: [`docs/admin-access.md`](../admin-access.md). Endpoint list:
[`docs/worker-api.md`](../worker-api.md).
