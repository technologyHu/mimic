# Task 01：项目脚手架和测试环境详细设计

## 目标

建立 Mimic 桌面应用的最小可运行工程骨架，使后续任务可以在统一的构建、测试和目录约定上迭代。该任务不实现业务能力，只提供 React 前端、TypeScript 类型检查、Vite 开发服务和 Vitest 测试环境。

## 范围

包含：

- 前端包管理与脚本。
- Vite + React 启动入口。
- TypeScript 严格模式配置。
- Vitest + React Testing Library 测试配置。
- Python core 目录和测试入口约定。
- 最小 `App` 组件和基础样式。

不包含：

- Tauri Rust 工程。
- 真实录屏能力。
- 业务领域模型。
- 权限、技能包、验证或安装功能。
- Python core 的真实视频分析、模型调用、能力计划和 Agent 调用实现。

## 前置依赖和输出产物

前置依赖：

- 项目根目录可写。
- 已确认使用 React、TypeScript、Vite 和 Vitest 作为前端基础栈。

输出产物：

- `package.json`、`vite.config.ts`、`tsconfig.json` 等工程配置。
- `apps/desktop-ui/src/main.tsx`、`apps/desktop-ui/src/App.tsx`、`apps/desktop-ui/src/styles.css` 和测试入口。
- `python/mimic_core/`和 `python/tests/` 目录约定。
- `pyproject.toml` 或等价 Python 测试配置，声明 `pydantic`、`pytest` 和后续 `openjiuwen` agent-core 依赖。
- 可执行的 `npm test -- --run` 验证命令。

交接给后续任务：

- Task 02 在 `apps/desktop-ui/src/core/` 中新增领域模型。
- Task 03 在现有测试环境中添加 reducer 单测。
- Task 05 复用当前应用入口和样式基线扩展桌面壳。

## 技术和编程语言选型

- **TypeScript**：作为前端主语言。理由是核心产物类型较多，后续要维护 `Session`、`TraceEvent`、`TaskModel`、`CapabilityPlan` 等跨组件数据契约，静态类型可以降低变更风险。
- **React**：用于桌面应用 UI。理由是项目需要较多状态驱动界面、预览面板和表单交互，React 生态成熟且便于测试。
- **Vite**：用于开发服务和打包。理由是启动快、配置少，适合早期 MVP。
- **Vitest**：用于单元测试和组件测试。理由是和 Vite 配合紧密，测试 TypeScript/React 成本低。
- **React Testing Library**：用于从用户视角测试界面行为。
- **Python 3.11+ + pytest + pydantic**：用于后续 Python core。Task 01 只建立配置和空测试入口，真实视频分析、模型理解、能力计划和 DeepAgent 调用在后续任务实现。
- **CSS**：首版使用单一 `apps/desktop-ui/src/styles.css`，避免过早引入 UI 框架；等组件稳定后再考虑设计系统抽象。

## 模块边界

- `package.json` 只管理脚本和依赖，不放业务配置。
- `pyproject.toml` 只管理 Python core 测试和运行依赖，不放用户模型配置或凭据。
- `vite.config.ts` 只负责 Vite 和 Vitest 配置。
- `apps/desktop-ui/src/main.tsx` 只负责挂载 React 应用。
- `apps/desktop-ui/src/App.tsx` 在本任务中只是最小入口，后续任务会逐步承载应用外壳。
- `apps/desktop-ui/src/test/setup.ts` 只放测试环境扩展。
- `apps/desktop-ui/src/styles.css` 提供全局布局和基础视觉变量。

## 数据契约

本任务没有业务数据契约。唯一契约是 `App` 必须渲染产品名 `Mimic` 和中文说明 `桌面录屏技能生成器`，作为后续 UI 测试的起点。

## 测试策略

- 用组件测试确认 `App` 能渲染产品入口。
- 先运行测试观察失败，再补齐配置和依赖，保证 TDD 起点成立。
- `npm test -- apps/desktop-ui/src/__tests__/app.test.tsx --run` 是任务级验证命令。

## 详细实施设计

### 依赖分组

- `dependencies` 只放运行时依赖：React、React DOM、Tauri 前端 API、图标库。
- `devDependencies` 放构建和测试依赖：TypeScript、Vite、Vitest、Testing Library。
- 暂不引入状态管理库、CSS-in-JS、路由库和组件库，避免首版工程过重。

### 脚本约定

- `npm run dev`：启动 Vite 开发服务，绑定 `127.0.0.1`，方便 Tauri devUrl 使用。
- `npm run build`：先执行 TypeScript 类型检查，再执行 Vite build。
- `npm test`：交互式或 watch 测试入口。
- `npm test -- --run`：CI/agent 执行入口。
- `npm run tauri`：后续 Tauri 命令入口。
- `python -m pytest python/tests`：Python core 测试入口。

### 目录约定

- `apps/desktop-ui/src/core/`：只能放纯领域逻辑，不能依赖 React 和 Tauri。
- `apps/desktop-ui/src/components/`：放可复用 UI 组件。
- `apps/desktop-ui/src/model/`：放模型配置、provider 接口和前端模型状态适配。
- `apps/desktop-ui/src/native/`：放 Tauri invoke 封装，避免组件直接调用本机命令。
- `apps/desktop-ui/src/__tests__/`：放任务级测试，首版不拆复杂测试目录。
- `apps/desktop-ui/src/test/setup.ts`：测试环境全局扩展，只引入 `jest-dom`。
- `python/mimic_core/`：放 Python core，负责视频分析、模型理解、能力计划、技能生成上下文、DeepAgent 调用和输出校验。
- `python/tests/`：放 Python core 单元测试、fake `openjiuwen` Model 和 fake DeepAgent 测试。

### TypeScript 约束

- 开启 `strict`，防止领域模型出现隐式 `any`。
- 开启 `isolatedModules`，兼容 Vite 和未来构建工具。
- `noEmit` 交给 Vite 输出，TypeScript 只做类型检查。

### 样式基线

- 全局字体使用系统 UI 字体，保证桌面应用原生感。
- 基础背景使用浅色暖灰，不使用强品牌渐变。
- 首版只定义盒模型、body、根容器和基础排版，后续任务再加入具体组件样式。

### 失败处理

- 如果 `npm install` 因网络失败中断，先不要改代码；记录错误并重试或确认网络。
- 如果 `vitest` 报 `jsdom` 环境缺失，检查 Vitest 版本和测试环境配置。
- 如果 React 测试找不到 `toBeInTheDocument`，检查 `apps/desktop-ui/src/test/setup.ts` 是否被 `vite.config.ts` 引入。
- 如果 `pytest` 或 `pydantic` 不可用，先检查 Python 依赖安装和 `pyproject.toml`，不要在 Task 01 中实现 Agent 业务逻辑来绕过测试。

### 面向真实 macOS 能力的脚手架要求

脚手架阶段就要预留真实能力目录和配置入口：

```text
apps/desktop-ui/src/
  native/
    bridge.ts              # Tauri invoke 包装
  model/
    modelConfig.ts         # 模型配置类型和默认值
    modelBridge.ts         # Python core 模型调用状态适配
apps/desktop-host/
  apps/desktop-ui/src/
    macos/
      screen_capture.rs    # ScreenCaptureKit
      accessibility.rs     # Accessibility API
      browser_url.rs       # 浏览器 URL 采集
      file_events.rs       # FSEvents
      clipboard.rs         # 剪贴板
python/
  mimic_core/
    __main__.py            # python -m mimic_core ...
    schemas/               # Mimic artifact Pydantic schema
    video_analysis/agent.py # video-analysis Agent 入口和编排
    video_analysis/tools.py # 关键帧、OCR、上下文读取、trace 工具
    task_understanding.py  # task-model/workflow schema 和输出校验
    capability_discovery.py # 能力发现入口
    capability_planner.py  # 能力计划
    generate_skill.py      # DeepAgent + skill-creator 技能生成
  tests/
    test_generate_skill.py
```

本任务可以先创建目录或在后续任务创建，但工程约定必须从一开始明确：UI 不直接耦合某个具体模型供应商，也不直接调用 macOS API。

## 风险和约束

- `npm install` 需要网络或本机缓存；网络失败时不能继续前端测试。
- 依赖版本应尽量固定在当前计划中给出的主版本，避免 Vite、Vitest 或 Testing Library 的行为差异。
- 首版 CSS 不应引入过多视觉装饰，避免和后续录屏工具风格冲突。

## 完成标准

- `npm test -- apps/desktop-ui/src/__tests__/app.test.tsx --run` 通过。
- `python -m pytest python/tests` 可以运行，并至少通过一个 Python 测试入口 smoke test。
- `package-lock.json` 生成并纳入版本控制。
- 项目可以通过 `npm run dev` 启动前端开发服务。
- 根入口显示 Mimic 产品名和中文描述。
