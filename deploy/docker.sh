#!/usr/bin/env bash
# 在目标服务器上执行：bash deploy/docker.sh
# 需要 docker + docker compose 插件
set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v docker >/dev/null 2>&1; then
  echo "没有 docker，先装：curl -fsSL https://get.docker.com | sh"
  exit 1
fi

if [ ! -f .env ]; then
  cat > .env <<'EOF'
ADMIN=改成你的面板密码
KEY=改成你的订阅密钥
UUID=11111111-1111-4111-8111-111111111111
STORAGE=memory
EOF
  echo "已生成 .env，记得改掉 ADMIN / KEY 再重启"
fi

docker compose up -d --build
docker compose ps
echo
echo "面板: http://<服务器IP>:8787/admin"
echo "看日志: docker compose logs -f"