#!/bin/bash

echo "===== 启动Node.js服务器 ====="
echo "正在清理5000端口..."

# 确保停止任何占用5000端口的Python服务器
pid=$(ss -lptn 'sport = :5000' 2>/dev/null | grep -oP 'pid=\K\d+' | head -1)
if [ ! -z "$pid" ]; then
  echo "发现进程 $pid，正在检查类型..."
  process_cmd=$(ps -o cmd= -p "$pid" 2>/dev/null)
  if echo "$process_cmd" | grep -q "python.*http.server"; then
    echo "发现Python服务器，正在停止..."
    kill -9 "$pid"
    sleep 1
  fi
fi

# 再次确保没有Python进程
killall -9 python 2>/dev/null
sleep 1

# 启动Node.js服务器
echo "正在启动Node.js服务器..."
cd /workspace/projects
exec node assets/server.js
