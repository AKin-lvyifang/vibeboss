# VibeBoss tunnel issuer

The Worker handles enrollment and leases only. Browsers connect to the assigned hostname. Keep this deployment separate from the relay. Use the local workspace Node version and install the workspace dependencies first.

## Offline verification

The harness uses Miniflare with a local D1 binding. Its outbound service intercepts **all** fetches, including retries. Supply the following tools from an isolated local prefix, outside the workspace dependency graph. The versions tested are Wrangler 4.92.0, Miniflare 4.20260515.0 and esbuild 0.27.3. To populate a new tools directory when package downloads are allowed, run the first command from the repository root.

```sh
npm install --prefix .t3/tools --no-save wrangler@4.92.0 miniflare@4.20260515.0 esbuild@0.27.3
export NODE_PATH="$PWD/.t3/tools/node_modules"
export PATH="$NODE_PATH/.bin:$PATH"
node --test infra/vibeboss-tunnels/test/worker.node.mjs
cd infra/vibeboss-tunnels
wrangler d1 migrations apply vibeboss-tunnels --local
```

A local Wrangler process can still make real outbound requests. Use the Miniflare fixture for integration tests. Never supply production credentials locally.

## Deployment checklist

These steps change remote resources and require separate approval. Run from this directory. Disable shell tracing and use a secure input channel for secrets.

1. Use a dedicated Worker and an existing workers.dev subdomain. Restrict the deployment API token to the target account with **Workers Scripts Edit** and **D1 Edit**. Supply it only as `CLOUDFLARE_API_TOKEN` in the deployment process. Set the account ID explicitly. No Worker Routes permission is needed for this workers.dev setup.
2. Prepare a **different** runtime API token with **Cloudflare Tunnel Edit** on the target account and **DNS Edit** restricted to the tunnel zone. Do not grant Worker or D1 management. The Worker secret is `TUNNEL_API_TOKEN`. This token can modify the entire specified DNS zone, including unrelated records. Keep the beta invitation-only.
3. Copy `wrangler.jsonc` to the ignored `wrangler.production.jsonc`. Fill in account_id, ACCOUNT, ZONE, DOMAIN and AUDIENCE (exact HTTPS workers.dev origin, no trailing slash). Verify the actual zone and account limits. DNS_LIMIT and TUNNEL_LIMIT are absolute limits including other users of the zone/account. Keep the product cap at 150. Check both limits against the dashboard and reserve operational headroom by reducing them as needed.
4. Create D1 with `wrangler d1 create vibeboss-tunnels --config wrangler.production.jsonc`. Put its returned ID in database_id. Keep the DB binding and migrations directory. Verify every placeholder is replaced. Configure the desktop launch environment VIBEBOSS_TUNNEL_ISSUER to exactly AUDIENCE (https://vibeboss-tunnels.<subdomain>.workers.dev). Restart the desktop app from that environment. Without it, the app reports an unconfigured service. A public release must embed the verified deployment origin as its default.
5. Run `wrangler d1 migrations apply vibeboss-tunnels --remote --config wrangler.production.jsonc`. Confirm only the new database is targeted. Before any future migration, retain a restore point.
6. Run `wrangler deploy --config wrangler.production.jsonc` and immediately set the secret through the hidden prompt of `wrangler secret put TUNNEL_API_TOKEN --config wrangler.production.jsonc`. Do not issue invitations until provisioned. Confirm the ten-minute Cron trigger and that request body logging is off. Remove the deployment token from the environment after use.
7. Generate one invitation with `node scripts/invite.ts --out invites/first` using a fresh directory for each person. The private file invite.txt is for the recipient only. Apply **only** register.sql with `wrangler d1 execute vibeboss-tunnels --remote --file invites/first/register.sql --config wrangler.production.jsonc` using the deployment token. The SQL stores only the digest. Never paste the invitation into logs or commit the directory. Remove an unused digest from D1 to cancel an invitation.
8. Test two isolated clients over real HTTPS and cellular data, including restart, port change, browser revocation, offline release and DNS removal. Confirm usage and check provider response pagination before expanding invitations. Roll back by stopping new enrollment, using the working issuer to release test leases, verifying resource ownership and cleanup, then restoring the previous Worker version. Keep the database and hostname reservations. Do not remove the issuer first and strand connectors.
