#!/usr/bin/env bash
set -u

cd "$(dirname "$0")" || exit 1

finish() {
  local code="${1:-0}"
  echo
  read -r -p "按回车键关闭窗口..." _
  exit "$code"
}

echo "==> Wyckoff Self-Host 一键更新并重启"
echo "目录: $(pwd)"
echo

if ! command -v docker >/dev/null 2>&1; then
  echo "[错误] 未找到 docker 命令，请先安装 Docker Desktop。"
  finish 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "[错误] Docker 未运行，请先启动 Docker Desktop 后再双击本脚本。"
  finish 1
fi

echo "==> [1/3] 拉取最新代码 (git pull --ff-only)..."
if ! git pull --ff-only; then
  echo "[错误] 拉取代码失败：请检查网络或本地未提交改动（未覆盖任何本地文件）。"
  finish 1
fi

echo
echo "==> [2/3] 重新构建镜像并重启容器 (docker compose up -d --build)..."
if ! docker compose up -d --build; then
  echo "[错误] Docker 构建或启动失败，请查看上方日志。"
  finish 1
fi

echo
echo "==> [3/3] 当前容器状态："
docker compose ps

echo
echo "更新完成！请打开 http://127.0.0.1:8787 并按 Cmd+Shift+R 硬刷新页面。"
finish 0
