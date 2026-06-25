#!/bin/bash

# 监控脚本：确保5000端口运行的是Node.js服务器
LOG_FILE="/app/work/logs/bypass/monitor.log"

echo "[$(date)] 监控进程启动..." >> "$LOG_FILE"

while true; do
  sleep 30  # 每30秒检查一次

  # 检查5000端口的服务
  port_info=$(ss -lptn 'sport = :5000' 2>/dev/null)

  if [ -z "$port_info" ]; then
    echo "[$(date)] 5000端口没有服务运行，正在启动Node.js服务器..." >> "$LOG_FILE"
    cd "${COZE_WORKSPACE_PATH:-/workspace/projects}"
    nohup node assets/server.js > /app/work/logs/bypass/server.log 2>&1 &
    continue
  fi

  # 检查是否是Python服务器
  if echo "$port_info" | grep -q "python"; then
    echo "[$(date)] 发现Python服务器在运行，正在切换到Node.js服务器..." >> "$LOG_FILE"
    pid=$(echo "$port_info" | grep -oP 'pid=\K\d+')
    kill -9 "$pid" 2>/dev/null
    sleep 1
    cd "${COZE_WORKSPACE_PATH:-/workspace/projects}"
    nohup node assets/server.js > /app/work/logs/bypass/server.log 2>&1 &
  fi
done
