# VibeBoss tunnel issuer

The Worker handles enrollment and leases only. Browsers connect to the assigned hostname. Keep this deployment separate from the relay. Use the local workspace Node version and install the workspace dependencies first.

## Offline verification

Install workspace dependencies with `vp i` from the repository root. Run the suite with either command below. Both use the package's declared dependencies. Miniflare runs workerd with local D1 and intercepts all outbound requests, including retries. No external account or tokens are needed.

```sh
vp test run infra/vibeboss-tunnels/test/worker.test.mjs
vp run --filter @t3tools/vibeboss-tunnels test
```

To check the migrations separately with Wrangler installed, run `wrangler d1 migrations apply vibeboss-tunnels --local` from this package directory.

A local Wrangler process can still make real outbound requests. Use the Miniflare fixture for integration tests. Never supply production credentials locally.

## Deployment checklist

以下命令只用于已获授权的部署。先在本分支根目录安装工作区依赖，使用仓库指定的 Node 和 pnpm，并准备 Bash、curl、jq、git。只在第一次使用这台电脑时安装固定版本的 Wrangler。安装阶段不要注入令牌。

```bash
vp i
npm install --prefix infra/vibeboss-tunnels/.wrangler/tools --no-save --no-package-lock wrangler@4.92.0
```

### 1. 准备两个独立的 API 令牌

在 Cloudflare 的 My Profile → API Tokens → Create Token → Create Custom Token 创建。按行限定到同一目标账号和已激活的 vibeboss.io 域名区。先在 Workers & Pages 确认账号已开通 workers.dev 子域名。确认本次只使用专属 Worker 和同名 D1 库，检查 150 台产品上限、账号隧道余量和域名区 DNS 余量，给其他业务预留容量。

| 环境变量               | 目标账号权限                      | 仅 vibeboss.io 域名区 | 用途                                                      |
| ---------------------- | --------------------------------- | --------------------- | --------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN` | Workers Scripts → Edit，D1 → Edit | Zone → Read           | 查询账号与域名区 ID、部署脚本、写入 secret、管理 D1       |
| `TUNNEL_API_TOKEN`     | Cloudflare Tunnel → Edit          | DNS → Edit            | 仅作为同名 Worker secret 运行。此权限涉及整个域名区的 DNS |

[查询域名区](https://developers.cloudflare.com/api/zones/methods/list/) 需要 Zone Read。本清单从同一条记录读取账号 ID，无需列出所有账号。仅用 workers.dev 发布，无需 Workers Routes Edit。[查询子域名](https://developers.cloudflare.com/api/workers/subdomains/methods/get/)、[写入 secret](https://developers.cloudflare.com/api/workers/secrets/methods/update/) 和 [创建 D1](https://developers.cloudflare.com/api/d1/methods/create/) 都使用部署令牌。[创建隧道](https://developers.cloudflare.com/api/tunnels/methods/create/) 和 [写 DNS](https://developers.cloudflare.com/api/dns/records/methods/create/) 使用运行令牌。

### 2. 查账号、域名区和公开地址

从本分支根目录开始。用安全方式将两个环境变量注入一个新的 Bash 会话，以下各段在这个会话内顺序执行。不要把令牌写入命令、历史、配置文件或日志。任一命令失败就停止，修正后重跑。示例使用本机代理，若网络环境不同，先调整 PROXY。

```bash
set +x
set -euo pipefail
umask 077
: "${CLOUDFLARE_API_TOKEN:?missing deployment token}"
: "${TUNNEL_API_TOKEN:?missing runtime token}"
export -n CLOUDFLARE_API_TOKEN TUNNEL_API_TOKEN
[[ "$CLOUDFLARE_API_TOKEN" != "$TUNNEL_API_TOKEN" ]] || exit 1
ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT/infra/vibeboss-tunnels"
WRANGLER="$PWD/.wrangler/tools/node_modules/.bin/wrangler"
test -x "$WRANGLER"
PROXY=http://127.0.0.1:7890
DOMAIN=vibeboss.io
DB_NAME=vibeboss-tunnels
CFG="$PWD/wrangler.production.jsonc"

issuer_get() {
  printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN" |
    curl -q -fsS --proxy "$PROXY" --header @- "https://api.cloudflare.com/client/v4/$1" |
    jq -ce 'if .success then .result else error("Cloudflare lookup failed") end'
}
ZONE=$(issuer_get "zones?name=$DOMAIN&status=active" |
  jq -ce --arg domain "$DOMAIN" 'map(select(.name == $domain and .status == "active")) |
    if length == 1 then .[0] else error("expected exactly one active zone") end')
ACCOUNT_ID=$(jq -er '.account.id | select(test("^[a-f0-9]{32}$"))' <<<"$ZONE")
ZONE_ID=$(jq -er '.id | select(test("^[a-f0-9]{32}$"))' <<<"$ZONE")
SUBDOMAIN=$(issuer_get "accounts/$ACCOUNT_ID/workers/subdomain" |
  jq -er '.subdomain | select(test("^[a-z0-9-]+$"))')
export VIBEBOSS_TUNNEL_ISSUER="https://vibeboss-tunnels.$SUBDOMAIN.workers.dev"
printf 'Worker address: %s\n' "$VIBEBOSS_TUNNEL_ISSUER"
```

### 3. 创建或复用 D1，生成临时配置

只有同名数据库确属本服务才可复用。使用临时配置，不修改提交中的模板。临时文件已忽略，退出会话时清理。若文件已存在，先核实来源，本命令不会覆盖。

```bash
(set -C; printf '{"account_id":"%s"}\n' "$ACCOUNT_ID" > "$CFG")
trap 'rm -f -- "$CFG"' EXIT
issuer_wrangler() {
  CLOUDFLARE_API_TOKEN="$CLOUDFLARE_API_TOKEN" CLOUDFLARE_ACCOUNT_ID="$ACCOUNT_ID" \
  HTTPS_PROXY="$PROXY" HTTP_PROXY="$PROXY" NO_PROXY=127.0.0.1,localhost \
  CI=true WRANGLER_SEND_METRICS=false "$WRANGLER" "$@" --config "$CFG"
}
issuer_db_id() {
  issuer_wrangler d1 list --json |
    jq -er --arg name "$DB_NAME" 'map(select(.name == $name)) |
      if length == 0 then "" elif length == 1 then .[0].uuid else error("ambiguous D1 name") end'
}
DB_ID=$(issuer_db_id)
if [[ -z "$DB_ID" ]]; then
  issuer_wrangler d1 create "$DB_NAME" --update-config=false
  DB_ID=$(issuer_db_id)
fi
[[ "$DB_ID" =~ ^[a-fA-F0-9-]{36}$ ]] || exit 1
sed -e "s/REPLACE_ACCOUNT_ID/$ACCOUNT_ID/g" -e "s/REPLACE_ZONE_ID/$ZONE_ID/g" \
    -e "s/REPLACE_DATABASE_ID/$DB_ID/g" -e "s/REPLACE_SUBDOMAIN/$SUBDOMAIN/g" \
    wrangler.jsonc > "$CFG"
if grep -q REPLACE_ "$CFG"; then exit 1; fi
grep -Fq "$VIBEBOSS_TUNNEL_ISSUER" "$CFG"
```

模板中的 DNS_LIMIT 和 TUNNEL_LIMIT 是包含已有业务的总上限。默认按 200 和 1000 计算，若需要调低来预留容量，部署前在临时配置中调整。

### 4. 发布 Worker 之前先应用并验证 D1 迁移

已有数据时，先在 D1 控制台确认可用的恢复点。首次部署按顺序应用 0001、0002 和 0003。已执行前两项的环境只需补 `0003_last_alive.sql`，确认成功后再发布新 Worker。迁移保留原地址、登记和释放进度，清除旧的候选批次暂缓时间。新加的单条线路查询失败次数和冷却时间默认为 0。老记录的 `last_alive` 初始值等于 `renewed`。下列检查只返回迁移名称和异常记录总数。

```bash
issuer_wrangler d1 migrations list "$DB_NAME" --remote
issuer_wrangler d1 migrations apply "$DB_NAME" --remote
issuer_wrangler d1 migrations list "$DB_NAME" --remote
issuer_wrangler d1 execute "$DB_NAME" --remote --json \
  --command "SELECT name FROM d1_migrations ORDER BY id" |
  jq -e '[.[].results[].name] == ["0001_tunnels.sql","0002_recovery.sql","0003_last_alive.sql"]'
issuer_wrangler d1 execute "$DB_NAME" --remote --json \
  --command "SELECT count(*) AS invalid FROM allocations WHERE last_alive IS NULL OR last_alive < renewed OR inspect_after < 0 OR inspect_failures NOT BETWEEN 0 AND 3" |
  jq -e '.[0].results[0].invalid == 0'
```

### 5. 发布 Worker 并设置运行时 secret

首次部署先发布代码，再用标准输入写入运行令牌。完成校验前不发放邀请码。Secret 只检查绑定名称，匿名请求预期被拒绝。再到 Workers & Pages → vibeboss-tunnels → Settings 核实 DB 绑定、每 10 分钟一次的定时任务和日志设置。

```bash
issuer_wrangler deploy
printf '%s' "$TUNNEL_API_TOKEN" | issuer_wrangler secret put TUNNEL_API_TOKEN
unset TUNNEL_API_TOKEN
issuer_wrangler secret list --format json | jq -e 'any(.[]; .name == "TUNNEL_API_TOKEN")'
STATUS=$(curl -q -sS --proxy "$PROXY" -o /dev/null -w '%{http_code}' \
  -H 'Content-Type: application/json' --data '{}' "$VIBEBOSS_TUNNEL_ISSUER/v1/tunnel/claim")
[[ "$STATUS" == 401 ]] || { echo "Unexpected probe status: $STATUS" >&2; exit 1; }
```

### 6. 生成单个邀请码，只导入摘要

为每个人使用全新目录。明文仅保存在权限为 0600 的 invite.txt。不要把它打印到终端、粘贴到聊天或提交到仓库。远程导入失败时先查明原因，保留原目录，避免重复发码。

```bash
mkdir -p invites
INVITE_DIR="$PWD/invites/$(node -p 'crypto.randomUUID()')"
node scripts/invite.ts --out "$INVITE_DIR"
issuer_wrangler d1 execute "$DB_NAME" --remote --yes --file "$INVITE_DIR/register.sql"
printf 'Private invitation file: %s/invite.txt\n' "$INVITE_DIR"
unset CLOUDFLARE_API_TOKEN
rm -f -- "$CFG"
trap - EXIT
```

### 7. 用同一个 Bash 会话启动隔离桌面版

桌面只需要第 2 步导出的公开地址，必须与 AUDIENCE 完全一致，不带结尾斜线或路径。启动前清除两个管理令牌，避免被桌面及其子进程继承。已有的桌面进程不会自动接收新环境变量。以下命令使用本分支、独立数据目录和新端口，不接管其他开发实例。先检查预演输出的目录和两个端口均独立，重启验收沿用原来的 VB_HOME。

```bash
cd "$ROOT"
unset CLOUDFLARE_API_TOKEN TUNNEL_API_TOKEN
export VIBEBOSS_TUNNEL_ISSUER
export T3CODE_PORT_OFFSET=2480
mkdir -p "$ROOT/.t3"
VB_HOME=$(mktemp -d "$ROOT/.t3/verify-free-XXXXXXXX")
vp run dev:desktop --home-dir "$VB_HOME" --port 48571 --no-seed --dry-run
```

```bash
vp run dev:desktop --home-dir "$VB_HOME" --port 48571 --no-seed
```

在「设置 → 共享与访问 → 手机访问」开启免费线路，首次输入邀请码。验证两台电脑独立分配、蜂窝网络配对、实时连接、重启、撤销及离线释放。公开之前再确认真实余量、DNS 传播和实际使用成本。回退时先停止新登记，用可用的发放服务释放测试线路并确认资源归属和清理结果，再回退 Worker。保留数据库及历史主机名，避免遗留连接器或重复分配旧地址。
