@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
set "PORT=8635"
set "WORKSPACE_DATA_DIR="
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "YR_DEMO_DIR="
set "WECHAT_CLI_PYTHON="
echo 服务启动后访问 http://127.0.0.1:8635/dispatch.html?tab=link
echo 保留窗口，按 Ctrl+C 停止。
if not defined YL_NO_BROWSER start "" /b powershell.exe -NoProfile -NonInteractive -Command "$u='http://127.0.0.1:8635/dispatch.html?tab=link'; for($i=0;$i -lt 12;$i++){try{ $r=Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri $u; if($r.StatusCode -eq 200){Start-Process $u; break} }catch{}; Start-Sleep -Milliseconds 500}"
python demo.py
if errorlevel 1 goto fail
exit /b 0
:fail
echo 启动失败，请检查运行环境和端口 8635。详见本项目的「启动说明.md」。
if not defined YL_NO_BROWSER pause
exit /b 1
