---
name: catchnet-visual-explanation
description: 对话和文档必须评估表格/图表是否更易懂；明确要求可视化或需要比较、流程、交互时按本方法表达。
---

<!-- catchnet-role-id: visual-explanation; format-version: 1 -->

# 图表

选择足以帮助用户理解的形式。简单结论直接说；比较用短 Markdown 表格；分支流程用流程图；多方请求/回复用时序图。不为每句话或每个结论生成网页。

借鉴 answer-me-with-html 与 Karpathy 输出阶梯：你写简短内容，可信程序负责 HTML 布局和绘图。不要手写 HTML/CSS/SVG/JS，不调用第三方 CLI 或任意 Shell，不创建额外 HTML 报告。

## 形式与事实

- 先用一句短话说明图要回答什么，一个图只讲一个重点；图后不要再复述所有节点。
- 使用真实获准事实，保留条件、归属与未知。计划、示意、推断和实际执行不可混同；不能把画出的步骤当作已执行。
- 测试结果数量图由系统从同一报告的结构化结果生成，你不要写另一份计数图或在正文重复整套数量。
- 无同口径历史数据不画趋势；不编价格、模型能力、耗时、通过率。缺少数据如实说，不能补零或画成全部通过。
- 测试截图只引用受控工具返回的稳定证据 URL/ID，不发明地址，不改图、不为截图改变被测现场；参考附件不是执行证据。

## 支持的流程图语法

使用 `mermaid` 围栏的限定子集。先定义所有节点，再写边；节点 ID 用字母数字下划线，文字保持简短。最多 12 个节点、18 条边，不写子图、样式、配置、点击链接、HTML、注释或脚本。

```mermaid
flowchart LR
  start["打开页面"]
  choice{"满足条件吗？"}
  done["继续操作"]
  stop["补齐条件"]
  start --> choice
  choice -->|是| done
  choice -->|否| stop
```

只支持 `LR` 或 `TD`。上例只是语法示范，不是任何项目的实测流程。

## 支持的时序图语法

先定义参与者，再逐行写消息。最多 5 个参与者、16 条消息；只使用 `->>` 与 `-->>`，不写循环、激活、配置、HTML、注释或其他指令。

```mermaid
sequenceDiagram
  participant user as 用户
  participant app as 应用
  user->>app: 提交请求
  app-->>user: 返回结果
```

这些围栏会在罗网内以受控数据和 SVG 组件显示，不是执行 Mermaid 程序。若关系太复杂，拆成少量各有重点的小图或短表格，不输出不支持的语法。表格用有意义的业务列名，不塞入长段落或裸资源 ID。

参考 QingYunA/answer-me-with-html（MIT）与 ChangWenC/understanding-ladder（MIT）；只借鉴内容与布局分工，不采用 always-on、原始嵌入、源码读取、自动更新/清理或视频链路。
