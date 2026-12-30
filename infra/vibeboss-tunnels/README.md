# VibeBoss tunnel issuer

The Worker verifies an EchoInk ES256 entitlement bound to an Ed25519 machine proof on enrollment, claim and renewal. Release and release-only lookup require the registered machine proof alone. Browsers connect to the assigned hostname. Keep this deployment separate from the relay. Use the local workspace Node version and install the workspace dependencies first.

## Offline verification

Install workspace dependencies with `vp i` from the repository root. Run the suite with either command below. Both use the package's declared dependencies. Miniflare runs workerd with local D1 and intercepts all outbound requests, including retries. No external account or tokens are needed.

```sh
vp test run infra/vibeboss-tunnels/test/worker.test.mjs
vp run --filter @t3tools/vibeboss-tunnels test
```

To check the migrations separately with Wrangler installed, run `wrangler d1 migrations apply vibeboss-tunnels --local` from this package directory.

A local Wrangler process can still make real outbound requests. Use the Miniflare fixture for integration tests. Never supply production credentials locally.

## Deployment checklist

**切换签发地址时，先备好桌面新版。** 在同一发布窗口部署 Worker，将 `AUDIENCE` 切到 `https://tunnels.vibeboss.io`，用新版验证签名登记和领取成功后立即发桌面版。期间旧版会在下次登记或续约时断线，必须升级才能恢复。

只切域名时复用原 Worker 和 D1。第 3 步找不到原库就停止。第 4 步在临时配置中保留原验签公钥，确认已应用 0005 后跳过迁移。第 5 步跳过 `secret put`，沿用现有运行令牌。匿名探测返回 401 只能说明请求被拒绝，仍需验证带签名的请求。

以下命令只用于已获授权的部署。先在本分支根目录安装工作区依赖，使用仓库指定的 Node 和 pnpm，并准备 Bash、curl、jq、git。只在第一次使用这台电脑时安装固定版本的 Wrangler。安装阶段不要注入令牌。

```bash
vp i
npm install --prefix infra/vibeboss-tunnels/.wrangler/tools --no-save --no-package-lock wrangler@4.92.0
```

### 1. 准备两个独立的 API 令牌

在 Cloudflare 的 My Profile → API Tokens → Create Token → Create Custom Token 创建。按行限定到同一目标账号和已激活的 vibeboss.io 域名区。确认本次只使用专属 Worker 和同名 D1 库，检查 150 台产品上限、账号隧道余量和域名区 DNS 余量，给其他业务预留容量。

| 环境变量               | 目标账号权限                      | 仅 vibeboss.io 域名区              | 用途                                                      |
| ---------------------- | --------------------------------- | ---------------------------------- | --------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN` | Workers Scripts → Edit，D1 → Edit | Zone → Read，Workers Routes → Edit | 查询域名区、部署脚本和自定义域名、写入 secret、管理 D1    |
| `TUNNEL_API_TOKEN`     | Cloudflare Tunnel → Edit          | DNS → Edit                         | 仅作为同名 Worker secret 运行。此权限涉及整个域名区的 DNS |

[查询域名区](https://developers.cloudflare.com/api/zones/methods/list/) 需要 Zone Read。本清单从同一条记录读取账号 ID，无需列出所有账号。[用 Wrangler 变更自定义域名](https://developers.cloudflare.com/workers/authorization/) 需要目标域名区的 Workers Routes Edit。[写入 secret](https://developers.cloudflare.com/api/workers/secrets/methods/update/) 和 [创建 D1](https://developers.cloudflare.com/api/d1/methods/create/) 也使用部署令牌。[创建隧道](https://developers.cloudflare.com/api/tunnels/methods/create/) 和 [写 DNS](https://developers.cloudflare.com/api/dns/records/methods/create/) 使用运行令牌。

### 2. 核对自定义域名，查账号和域名区

打开 Workers & Pages → vibeboss-tunnels → Settings → Domains & Routes，确认 `tunnels.vibeboss.io` 已绑定到这个 Worker，证书已生效。已绑定就不用再添加。首次部署时确认域名没有被其他服务占用，让 Wrangler 按 `routes` 中的 `custom_domain: true` [创建域名和证书](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)，再回到这里核对。不要手动添加 CNAME。

`workers_dev: true` 与现有路由设置一致。Worker 只接受请求地址和签名中的 `aud` 均匹配 `AUDIENCE` 的请求，不能通过 workers.dev 登记、领取、续约或释放。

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
export VIBEBOSS_TUNNEL_ISSUER="https://tunnels.vibeboss.io"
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
    -e "s/REPLACE_DATABASE_ID/$DB_ID/g" \
    wrangler.jsonc > "$CFG"
if grep -q REPLACE_ "$CFG"; then exit 1; fi
grep -Fq "\"AUDIENCE\": \"$VIBEBOSS_TUNNEL_ISSUER\"" "$CFG"
```

模板中的 DNS_LIMIT 和 TUNNEL_LIMIT 是包含已有业务的总上限。默认按 200 和 1000 计算，若需要调低来预留容量，部署前在临时配置中调整。

### 4. 配置验签公钥，应用并验证 D1 迁移

在临时配置 `$CFG` 的 `vars.ECHOINK_KEYS` 中填入从可信 EchoInk 服务 `/api/keys` 核对过的完整 JSON 对象。其 `keys` 数组每项含唯一 `kid`、`alg`（ES256）和 `publicKey`（EC、P-256 公共 JWK）。不要放私钥。模板留空时拒绝全部新登记、领取和续约。轮换先在 Worker 配齐新旧两项，再切换签发版本。旧版最后签发满 6 小时且全部失效后再移除。

已有库须先确认恢复点，在隔离副本记录已登记机器数、各状态数量、固定地址和代次，验证迁移后逐项一致。暂停旧 Worker 写入和调度，在同一维护窗口做迁移和发布。首次部署顺序应用 0001 至 0005，旧库只补未执行的迁移。0004 移除邀请码，旧活动线路因未核验资格立即进入到期队列。只恢复已登记机器的身份和地址，重新领取须通过双重校验。

0005 只去掉密钥指纹的唯一约束，新旧 Worker 都兼容。已应用 0004 的库可以单独执行它，无需停写，也不用重新发布 Worker。

```bash
if grep -Eq '"keys"[[:space:]]*:[[:space:]]*\[[[:space:]]*\]' "$CFG"; then exit 1; fi
issuer_wrangler d1 migrations list "$DB_NAME" --remote
issuer_wrangler d1 migrations apply "$DB_NAME" --remote
issuer_wrangler d1 migrations list "$DB_NAME" --remote
issuer_wrangler d1 execute "$DB_NAME" --remote --json \
  --command "SELECT name FROM d1_migrations ORDER BY id" |
  jq -e '[.[].results[].name] == ["0001_tunnels.sql","0002_recovery.sql","0003_last_alive.sql","0004_line_credentials.sql","0005_shared_machine_key.sql"]'
issuer_wrangler d1 execute "$DB_NAME" --remote --json --command "PRAGMA foreign_key_check" |
  jq -e '.[0].results | length == 0'
issuer_wrangler d1 execute "$DB_NAME" --remote --json \
  --command "SELECT count(*) AS invalid FROM allocations WHERE last_alive IS NULL OR last_alive < renewed OR inspect_after < 0 OR inspect_failures NOT BETWEEN 0 AND 3" |
  jq -e '.[0].results[0].invalid == 0'
```

### 5. 发布 Worker 并设置运行时 secret

首次部署先发布代码，再用标准输入写入运行令牌。完成校验后再放开请求。Secret 只检查绑定名称，匿名请求预期被拒绝。再到 Workers & Pages → vibeboss-tunnels → Settings 核实 DB 绑定、每 10 分钟一次的定时任务和日志设置。

```bash
issuer_wrangler deploy
printf '%s' "$TUNNEL_API_TOKEN" | issuer_wrangler secret put TUNNEL_API_TOKEN
unset TUNNEL_API_TOKEN
issuer_wrangler secret list --format json | jq -e 'any(.[]; .name == "TUNNEL_API_TOKEN")'
STATUS=$(curl -q -sS --proxy "$PROXY" -o /dev/null -w '%{http_code}' \
  -H 'Content-Type: application/json' --data '{}' "$VIBEBOSS_TUNNEL_ISSUER/v1/tunnel/claim")
[[ "$STATUS" == 401 ]] || { echo "Unexpected probe status: $STATUS" >&2; exit 1; }
```

### 6. 用同一个 Bash 会话启动隔离桌面版

正式包固定使用 `https://tunnels.vibeboss.io`，忽略环境变量。以下开发版使用第 2 步的地址，必须与 AUDIENCE 完全一致，不带结尾斜线或路径。启动前清除两个管理令牌，避免被桌面及其子进程继承。已有的桌面进程不会自动接收新环境变量。以下命令使用本分支、独立数据目录和新端口，不接管其他开发实例。先检查预演输出的目录和两个端口均独立，重启验收沿用原来的 VB_HOME。

```bash
cd "$ROOT"
unset CLOUDFLARE_API_TOKEN TUNNEL_API_TOKEN
rm -f -- "$CFG"
trap - EXIT
export VIBEBOSS_TUNNEL_ISSUER
export T3CODE_PORT_OFFSET=2480
mkdir -p "$ROOT/.t3"
VB_HOME=$(mktemp -d "$ROOT/.t3/verify-free-XXXXXXXX")
vp run dev:desktop --home-dir "$VB_HOME" --port 48571 --no-seed --dry-run
```

```bash
vp run dev:desktop --home-dir "$VB_HOME" --port 48571 --no-seed
```

通过已授权的测试账号开启 VibeBoss 线路。验证换绑时先关旧线路再开新线路，旧机不能续约，原机换回时保留地址。核对手机配对、重启、撤销和离线释放。桌面在凭证过期时关闭入口，Worker 到点拒绝失效凭证，云端每 10 分钟分批断开残留连接。服务商限流或故障会延迟清理。

回退时暂停写入和调度，先核对并处理迁移后新增或删除的云端资源，再按同一恢复点恢复匹配的数据库和 Worker。勿让旧程序写入新库，保留全部历史主机名。
