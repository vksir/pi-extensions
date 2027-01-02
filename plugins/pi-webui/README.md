# VK WebUI

Pi Roam Web UI 插件（`vksir.webui`），当前做三件事：

1. **位置页最近文件夹可删除**：位置页（选择项目/会话工作路径的文件夹页）的每条“最近文件夹”行右侧有一个 `x` 按钮（悬停/聚焦显示），点击后从最近列表移除该选项，不触发选中。
2. **左侧 Rail 会话按路径分组**：Global 与各项目层级里的会话按主对话的工作目录分组。一级分类行显示路径末段目录名（如 `D:/Code/A/B` → `B`），带 `MenuIcon` 图标（三条横线，与项目文件夹图标区分）、折叠箭头与完整路径 `title`，默认展开；二级会话行缩进一层，仍由内置 `RailRowView` 渲染（保留选中、菜单、拖拽、状态与时间）。分组按路径排序，组内保持原会话顺序（最新在前）；未解析出路径的会话作为普通行直接显示，不丢会话。
3. **路径胶囊悬停显示完整路径**：开始页路径胶囊（`LocationPicker` 的 `phrase` look，外层是 coding 的 `[data-coding-where]` 按钮）被省略时，悬停显示完整路径的原生 `title`；内层触发元素和外层按钮都会设置，路径变化或卸载时恢复。
4. **会话行快捷归档**：左侧栏每条会话行的 ⋯ 菜单左侧新增一个归档按钮（`ArchiveIcon`），与 ⋯ 一起悬停/聚焦显示；点击按与菜单归档项相同的父级 `move.archiveWorkspace` 调用归档该会话，若该会话正是主区域显示的会话则先返回其父级。桌面宽度（≥48rem）生效。

## 实现取舍与约束

- **入口**：`web.tsx` 用 `Components` 替换 `LocationPicker`、`LocationPage`、`RailView` 三个 token，并向 coding 的 `CodingRailSections` 贡献 `vksir.webui.places`（order 50，替换被 `RailView` 过滤掉的内置 `pi.coding.places`）。`server.ts` 只向 `Preferences` 注册偏好 `vksir.webui.hidden-recent-folders`，不保存其他状态。
- **最近文件夹的读取**：`pi.sessions` 的 `RecentFolders` 对象在私有 `own.ts` 中，没有公开读/删接口；`location/recent.ts` 用公共 schema 镜像同一对象声明（同名 `pi.sessions.recent-folders`、version、params、state；fingerprint 与内置一致），页面通过 `useHeld` 读它。**若 Pi Roam 更新了 sessions 的该对象声明，镜像必须同步，否则 hold 会 contract_mismatch。**
- **“删除”最近文件夹**：sessions 插件没有删除接口，因此不改它的表，而是把 `{machine, folder}` 写入当前用户偏好 `vksir.webui.hidden-recent-folders`（服务端持久化、跨设备同步），位置页渲染最近列表时过滤掉。被移除的目录仍可通过搜索/浏览找到；重新使用该目录建会话后也仍保持隐藏（偏好未清）。最近行上的 `x` 是叠在 `CommandItem` 右侧的兄弟按钮（`position:relative` 容器），避免改动命令菜单组件。
- **位置相关代码**：`location/` 下的 `location-page.tsx`、`location-picker.tsx`、`location-words.tsx`、`location-query.ts` 与 CSS 复制自内置 `pi.sessions` 并改用公共入口 import，页面文案直接复用 `@earendil-works/pi-roam/v1/sessions` 导出的 `messages`（自动跟随内置翻译）。`phrase` look 不再使用 Elanor Tooltip，改为原生 `title` 并同步到最近的 `[data-coding-where]` 祖先（卸载/变化时恢复原值）。
- **Rail 替换**：`rail/places-section.tsx` 复制内置 Places 树（含每层 content/things 展示、空提示、会话自身 things 等），把每层会话交给 `GroupedSessions`：为每个会话挂一个隐藏的 `LocationProbe` 调 `useConversationLocation`，上报 `{machine, folder}` 或 `null`（loading 不报）；纯函数 `rail/grouping.ts` 按 `machine + folder` 建组、按 `folder` 排序、组内保序，未解析/无处工作的行进 loose 直接渲染。分组头用 `MenuIcon` 作前缀图标（三条横线，避免与项目 `FolderIcon` 混淆），使用 `--rail-depth` 网格缩进，子会话放在 `Nested`（`--rail-depth` +1）里的新 `SideNavigation.List`。
- **Rail 的其他部分**：Search（内置 header section）、Pinned、Archive 仍来自 `model.sections`（`RailView` 只过滤 `pi.coding.places`）；树里过滤 Pinned 会话按行上的 `pi.coding.pinned` mark 判断（内置 Pinned 列表上报 context 是私有的）。`rail-new.tsx` 复制 “+ New” 行与 ⋯ 菜单，开始页通过 `navigate(homePath(["~new", place], CodingApp))` 打开。分组折叠与 things 组折叠使用组件本地 state（默认：分组展开、things 折叠），不持久化到 page slot。
- **会话行归档按钮**：coding 的 `RailRowView` 内部无法直接加控件，所以 `rail/session-archive.tsx` 用 MutationObserver 扫描当前 rail 中会话行（本插件 Places 树与内置 Pinned 区都覆盖），把 Elanor `IconButton` 用 `createPortal` 渲染进行末控制单元（`.reveal`，与 ⋯ 同一格），CSS `order:-1` 让它显示在 ⋯ 左侧；通过 `useWorkspace(session, ["info"])` 取 `parent`，再用 `model.source.useFacts(parent).may.move.archiveWorkspace` 归档（无权限时不渲染按钮）。
- **依赖**：`plugin.json` 的 `requires` 为 `pi.coding`、`pi.sessions`、`pi.preferences`；插件无运行时依赖，开发依赖由仓库根 `node_modules` 提供。

## Develop

```sh
npm run format
npm run check
npm test
CHROMIUM_BIN="C:/Program Files/Google/Chrome/Application/chrome.exe" npm run test:page
```

测试：`test/grouping.test.ts`、`test/location.test.ts`（纯函数）；`test/rail.test.tsx`（真实 server + Chromium 整页渲染 coding app 的 Rail 分组）；`test/location.test.tsx`（位置页最近文件夹删除与偏好持久化、路径胶囊 title、真实 StartComposer）。
