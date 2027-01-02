
- **已知边界**：复制失败时（极少见的 worker/权限错误）已新建的空会话会留在原位置，不自动回滚；历史回溯只取当前对话本人的普通输入，最多 20 页（每页 100 条 entry）或 100 条本人输入；分叉按钮只复制到被点击的那条最终回答（含），不复制其后的 entry 与子 agent。

## Develop

```sh
npm run format
npm run check
npm test
CHROMIUM_BIN="C:/Program Files/Google/Chrome/Application/chrome.exe" npm run test:page
```

测试：`test/entries.test.ts`（answer key 解析、entry id 重映射、回答匹配）；`test/fix.test.tsx`（真实 server + Chromium 中打开 coding app：分叉按钮新建并复制会话，以及 composer 上下键历史召回）。
