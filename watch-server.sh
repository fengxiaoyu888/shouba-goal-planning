#!/bin/bash

# 服务器守护脚本 - 确保Node.js服务器始终运行在5000端口

while true; do
  # 检查5000端口当前的服务类型
  current_service=$(ss -lptn 'sport = :5000' 2>/dev/null | grep -oP 'users:\(\("[^"]+",pid=\K\d+' | head -1)
  
  if [ ! -z "$current_service" ]; then
    # 获取进程命令
    process_cmd=$(ps -o cmd= -p "$current_service" 2>/dev/null)
    
    # 如果是Python服务器，杀掉它
    if echo "$process_cmd" | grep -q "python.*http.server"; then
      echo "[$(date)] 检测到Python服务器(PID $current_service)，正在停止..."
      kill -9 "$current_service"
      sleep 1
      
      # 启动Node.js服务器
      echo "[$(date)] 正在启动Node.js服务器..."
      cd /workspace/projects
      nohup node assets/server.js > /app/work/logs/bypass/server.log 2>&1 &
      sleep 2
      
      # 验证是否成功启动
      if ss -lptn 'sport = :5000' 2>/dev/null | grep -q "node\|MainThread"; then
        echo "[$(date)] ✅ Node.js服务器启动成功"
      else
        echo "[$(date)] ❌ Node.js服务器启动失败"
      fi
    fi
  else
    # 5000端口没有服务，启动Node.js
    echo "[$(date)] 5000端口无服务，正在启动Node.js服务器..."
    cd /workspace/projects
    nohup node assets/server.js > /app/work/logs/bypass/server.log 2>&1 &
    sleep 2
  fi
  
  # 每5秒检查一次
  sleep 5
done
