@echo off
cd /d D:\AdminXue\Project\LiveAgentLink
set "PATH=D:\AdminXue\tools\node22;C:\Users\xc\.cargo\bin;%PATH%"
"D:\AdminXue\tools\node22\node.exe" run-tauri.cjs build --no-bundle > build-release.log 2>&1
