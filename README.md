# Tauri + Vue 3

This template should help get you started developing with Tauri + Vue 3 in Vite. The template uses Vue 3 `<script setup>` SFCs, check out the [script setup docs](https://v3.vuejs.org/api/sfc-script-setup.html#sfc-script-setup) to learn more.

## Recommended IDE Setup

- [VS Code](https://code.visualstudio.com/) + [Vue - Official](https://marketplace.visualstudio.com/items?itemName=Vue.volar) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)

## macOS 应用名称

通过 `VITE_DEPLOY_TARGET` 统一选择前端品牌和 macOS 应用菜单名称：`aicut` 对应“艾咔”，`custom` 对应“视频编辑系统”。未配置时默认使用 `aicut`。

`npm start` / `npm run start:local` 读取 `.env.development`；`npm run build:dmg` / `npm run build:mas:app` / `npm run build:mas:pkg` 读取 `.env.production`，同时遵循 Vite 的 `.env`、`.env.local`、`.env.[mode].local` 和环境变量优先级。也可以使用 `npm run tauri -- dev` / `npm run tauri -- build`。直接调用原始 `tauri` / `cargo` 命令不会经过此品牌入口。

窗口标题文字隐藏，但保留关闭、最小化、全屏按钮和系统菜单。macOS 的 `.app` / `.dmg` 名称也会随应用名称切换；应用标识、数据目录和 Windows 安装包名称不变。修改配置后需重启开发应用，已打包的应用需重新打包。
