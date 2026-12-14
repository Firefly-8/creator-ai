# AI 全栈岗位技能补齐路线

> 配套文档：\`docs/rag-llm-practice-plan.md\`（RAG 专章）
> 本文解决另一个问题：**AI 全栈岗位要求的其它核心技能（Python 后端、LangChain/LangGraph、Agent、MCP、容器化）怎么在这个项目上真练到。**
> 依据：2026 年 9–12 月 8 份真实「AI 全栈 / AI 智能体开发」JD 归纳。最后核对：2026-12-14

---

## 0. 必须先承认的矛盾

这个项目是 **Nuxt 3 + TypeScript + Cloudflare Workers**。它跑不了 Python。
Cloudflare 上的 Python 支持受运行时限制（不能随意 \`pip install\` 任意包），
**不适合作为"练 Python 后端"的载体**。

所以问题不是「怎么把 Python 塞进 Workers」，而是：

> **在一个 TypeScript 真实产品旁边，怎么让 Python 承担它真正该承担的那部分活。**

这个答案在真实公司里是现成的：**Node 做 BFF 和前端，Python 做 AI 服务。**
你要练的就是那条边界怎么划、怎么通信、怎么降级。

---

## 1. 先看岗位到底要什么（8 份 JD 的交集）

出现频次从高到低：

| 要求 | 出现 | 这个项目现状 |
|---|---|---|
| Python + FastAPI（Flask/Django 亦可） | 8/8 | ❌ 只有 6 个工具脚本，无 web 服务 |
| LangChain / LangGraph / LlamaIndex / AutoGen / Dify 至少一套 | 8/8 | ❌ 裸 \`fetch\` 调 API |
| RAG 全流程（清洗、切片、Embedding、召回、重排） | 8/8 | ❌ 无 |
| 向量数据库（Milvus / Chroma / Qdrant / FAISS / pgvector） | 7/8 | ⚠️ 只有 D1 |
| Function Calling / 工具调用 / Agent 记忆 / 多轮 | 7/8 | ❌ 无 |
| 前端 Vue3/React + TypeScript | 6/8 | ✅ **有，真实产品** |
| MySQL/PostgreSQL + Redis | 6/8 | ⚠️ D1（SQLite 语义）+ KV |
| Docker / K8s / CI/CD | 6/8 | ❌ CF 托管，无容器经验 |
| Prompt Engineering | 5/8 | ✅ **有，且有实测沉淀** |
| **MCP** | 2/8（2026 年新增项） | ❌ 无 |
| LoRA / QLoRA 微调（加分） | 2/8 | ❌ 无 |
| 真实业务落地、能从 POC 到上线 | 6/8 | ✅ **最大优势** |

**这个对照表说明了什么：**

- 你的**前端、Prompt 工程、真实业务落地**是现成优势，而且是很多候选人最缺的
- 缺的是一整块：**Python 后端 + Agent 框架 + 向量库 + 容器化**
- 这些缺口**全部在"新增"，不需要"重写"** —— 这是本项目能安全扩结构的前提

还有一句话得单独拎出来，两个 JD 里原话：

> 「具备完整 Agent、大模型应用落地实战项目经验，**拒绝课程 Demo、简单 API 调用练手项目**。」

**这条恰好是这个项目最强的牌。** 它有真实付费用户、真实线上事故、真实额度扣减、
真实 PayPal 结账。绝大多数练手项目过不了这条。所以方向应该是
**在真实系统上加 AI 能力**，而不是另起一个干净的 AI demo 仓库 —— 那是降级。

---

## 2. 三层落地架构（Python 放哪）

### L1 · 离线 Python 管线（先做，零风险）

**不碰生产，当天就能开始。**

项目里已经有 6 个 Python 脚本 / 826 行（\`build-fonts.py\`、\`cf-set-secrets.py\`、
\`seed-blog.py\`、\`gen-showcase.py\`、\`cf-bindings.py\`、\`test-i2i-consistency.py\`），
**但没有 \`requirements.txt\` / \`pyproject.toml\`** —— 依赖是全局装的，不可复现。

这一步练到：

- **Python 工程化**：\`pyproject.toml\` + uv/poetry、类型标注、ruff、pytest
- **数据管道**：从 D1 导出语料 → 清洗 → 去 PII → 写回
- **RAG 索引侧**：chunking、embedding 批量调用、索引落 pgvector
- **评测脚本**：批量跑、出指标、进 CI

**目录**：

\`\`\`
ai/
├─ pyproject.toml          # uv 管理，python >= 3.12
├─ .env.example
├─ src/creator_ai/
│  ├─ core/config.py       # pydantic-settings 读环境变量
│  ├─ ingest/
│  │  ├─ export.py         # 从 D1 导出 generated_images.meta_json.card
│  │  ├─ clean.py          # 去重、去 PII、长度过滤
│  │  └─ chunk.py          # docs/*.md 按标题切
│  ├─ embed/provider.py    # bge-m3 / qwen3-embedding（HTTP 调 CF 或本地）
│  └─ eval/datasets.py
├─ scripts/
│  └─ cli.py               # typer: ingest / embed / eval
└─ tests/
\`\`\`

**为什么先做这层**：它把「Python 项目长什么样」这件事先立起来。
现在这 6 个脚本是散装 .py，收编成有依赖管理、有测试、有 CLI 的包，
是任何一个 Python 岗位最基础的基本功。

### L2 · FastAPI 旁路服务（核心，练真正的 Python 后端）

**这是 JD 里要求最高、也最值得练的部分。**

\`\`\`
ai/
├─ src/creator_ai/api/
│  ├─ main.py               # FastAPI app + lifespan
│  ├─ deps.py               # Depends 注入 db / http client / settings
│  └─ routes/
│     ├─ embed.py           # POST /embed
│     ├─ search.py          # POST /search（检索 + rerank）
│     └─ chat.py            # POST /chat（LangGraph 编排）
├─ Dockerfile
└─ docker-compose.yml       # api + postgres(pgvector) + redis
\`\`\`

**关键设计：双轨可回退。** 旁路服务挂了，产品必须还能用：

\`\`\`
Nuxt /api/image/message
    ├─ AI_SERVICE_URL 配置了 → 调 Python /chat（检索增强）
    └─ 失败 / 超时 / 未配置 → 回退到现在这段硬编码 prompt（永远可用）
\`\`\`

这不是"为了安全写的降级"，这是**练分布式系统的基本常识**：
任何跨服务调用都要假设对方会挂。真实公司里 AI 服务的可用性通常低于主站。

**这一步练到的能力**（逐条对应 JD）：

| 练什么 | 具体做法 |
|---|---|
| FastAPI 工程 | 路由分层、\`Depends\` 依赖注入、Pydantic v2 请求/响应模型 |
| 流式输出 | \`StreamingResponse\` + SSE，前端逐字渲染 |
| 错误处理 | 统一异常处理、超时、重试、幂等 key |
| 数据库 | SQLAlchemy 2.0 async + Alembic 迁移 + **pgvector** 索引 |
| 缓存 | Redis 缓存 embedding 和检索结果，统计命中率 |
| 可观测 | 结构化日志 + Langfuse/LangSmith tracing |
| 容器化 | Dockerfile 多阶段构建 + docker-compose 一条命令起全栈 |
| 测试 | pytest + httpx.AsyncClient + 检索质量回归 |

**为什么是 PostgreSQL + pgvector 而不是继续用 D1**：
JD 里 pgvector 是高频项，而这是**唯一能自然引入 PG 的地方**。
把 D1 的部分 schema 镜像到 PG（\`generated_images\` 的语料子集），
顺便练「SQLite → PostgreSQL 的迁移差异」—— 这是真实工程问题，不是练习题。
Redis 同理：本地开发时替代 KV。

### L3 · MCP Server（差异化，2026 年的新门槛）

JD 里已经出现 MCP。用 Python 写一个 MCP server 暴露这个项目的工具：

\`\`\`
tools:
  - get_user_quota(user_email)      → 查剩余额度
  - list_recent_cards(limit)        → 查最近成品
  - get_pricing()                   → 当前定价与套餐
  - search_gallery(query)           → 语义搜图库
\`\`\`

用官方 Python SDK（\`mcp\` 包，\`FastMCP\`），跑在 stdio 或 SSE 上。

**价值在哪**：这不是为了练而练 —— 做完之后你能在 Claude Desktop / Cursor 里
直接问「这个用户为什么不能生成了」，它自己去查额度表。**工具是真的能用的**，
而这一点正是 JD 里「拒绝简单 API 调用」要的东西。

同时它练到：工具描述设计（模型怎么决定调用哪个）、参数 schema 校验、
权限边界（只读 vs 可写）、错误返回怎么让模型看懂。

---

## 3. LangChain / LangGraph / LlamaIndex 到底怎么用

**先说一句实话**：这个项目的场景粒度很小，**大部分地方不需要框架**。
硬套 LangChain 反而会写出一堆「为了用而用」的 chain —— JD 里骂的正是这个。

那三套框架各自该用在哪，才不是浪费：

### LangGraph —— 有 3 处真的合适

LangGraph 的价值在**有状态、有分支、需要中断和恢复**的流程。这个项目里恰好有三处：

**① 帮助问答（对应 RAG 文档的 F2）**

\`\`\`
retrieve → grade_relevance ─┬─ 相关 → generate → check_citation ─┬─ 有引用 → answer
                            │                                    └─ 无引用 → rewrite_query → retrieve
                            └─ 不相关 → refuse（明确说"文档里没有"）
\`\`\`

这是**带条件边的图**，用 if-else 硬写会迅速变成意大利面。这是 LangGraph 的正解场景。

**② 改卡 Agent（对应 RAG 文档的 F7）**

多轮对话 + 每一步要人确认 + 可回滚 → \`interrupt\` + checkpointer 天然对应
编辑器已有的 Undo/Redo。

**③ Ops Copilot 查数据**

\`\`\`
parse_intent → draft_query → validate(白名单) ─┬─ 通过 → execute → explain
                                              └─ 拒绝 → 回退到预定义指标
\`\`\`

**这三处的共同点**：都有明确的"失败要有不同出路"的分支。没分支的线性流程，
别上 LangGraph。

### LlamaIndex —— 用在文档索引侧

\`docs/*.md\` 的加载、按标题切分、节点元数据、\`VectorStoreIndex\`
这一套它比 LangChain 成熟。适合 L1 的 \`ingest/\` 层。

### LangChain —— 只取组件，不搭整条链

值得用的：\`DocumentLoader\`、\`TextSplitter\`、\`Embeddings\` 接口、\`Retriever\` 抽象、
\`RAGAS\` 评测集成。

不值得用的：用 \`ChatOpenAI\` 包一层 \`chat/completions\` 就宣称"用了 LangChain"。
那不是经验，那是负担。

**判断标准（写进你的笔记）**：
> 框架帮你做了你本来会做错的事（状态管理、分支、重试、流式、trace），就用。
> 框架只是把三行代码变成三层抽象，就别用。

---

## 4. JD 有、但这个项目天然缺的，怎么补

| 缺什么 | 补法 | 成本 |
|---|---|---|
| PostgreSQL + pgvector | docker-compose 起 PG，镜像部分 schema | 低 |
| Redis | docker-compose 起，做缓存/限流/会话 | 低 |
| Docker | 为 \`ai/\` 写多阶段 Dockerfile，compose 串起全栈 | 低 |
| CI/CD | GitHub Actions：Python pytest + TS vitest + 构建 | 低 |
| LLM 可观测 | Langfuse 自托管（compose 里加一个服务） | 中 |
| 微调（LoRA） | 用 Qwen 小模型跑一次 LoRA，只为理解流程 | 中 |
| K8s | **这个项目练不到**。本地 minikube 跑一遍基础部署即可 | 高/收益低 |

**关于 K8s**：诚实说，在一个 Serverless 项目上练 K8s 是伪需求。
面试被问到时，"我用 Docker Compose 做了多服务编排，K8s 我理解概念但没生产经验"
比"我为了简历搭了个集群然后删了"更可信。

**关于微调**：这个项目**不该微调**。它的场景用 prompt + 检索就能解决，
微调是小样本解决不了才上的手段。但 JD 是加分项，所以：用 Qwen 0.6B 在
几十条数据上跑一次 LoRA，目的是**能讲清什么时候该微调、什么时候不该**。

---

## 5. 和 RAG 文档怎么合流

两份文档不是两条线，是同一个系统的两侧：

\`\`\`
         L1 离线管线          L2 FastAPI 服务        现有 Nuxt 产品
         ─────────────       ─────────────────      ──────────────
语料 ──→ 导出/清洗/chunk ──→ embed ──→ pgvector
                                        │
用户请求 ──────────────────────────→ /search /chat ──→ 回退到现有逻辑
                                        │
评测 ──→ 指标 ──→ CI ───────────────────┘
\`\`\`

**合并后的执行顺序**（前面是 RAG 文档的编号）：

| 阶段 | 做什么 | 练到 | 工作量 |
|---|---|---|---|
| 0 | Python 项目立起来（L1 骨架 + 收编 6 个脚本） | Python 工程化 | 1–2 天 |
| 1 | RAG 文档的 P0 地基（prompt 版本化 / llm_calls / eval） | TS 侧观测与评测 | 1–2 天 |
| 2 | L1 语料管道 + pgvector 索引 | 数据管道 + 向量库 | 2–3 天 |
| 3 | L2 FastAPI \`/search\` + 双轨回退 | Python 后端 + 分布式容错 | 2–3 天 |
| 4 | **F1 祝词 RAG**（走 L2，回退走现有） | RAG 端到端 | 2 天 |
| 5 | **F2 帮助问答 + LangGraph** | 条件分支图、拒答、引用 | 3–4 天 |
| 6 | Docker Compose 全栈 + GitHub Actions | 容器化 + CI/CD | 2 天 |
| 7 | L3 MCP Server | MCP、工具设计 | 2 天 |
| 8 | Langfuse 接入 | LLM 可观测 | 1 天 |
| 9 | F7 改卡 Agent（LangGraph interrupt） | 有状态 Agent | 1 周+ |

**做完 0–6，JD 里的硬性要求基本都能在面试里讲出自己的实现细节了。**
7–9 是拉开差距的部分。

---

## 6. 简历上怎么讲这个项目（这步很多人漏了）

JD 里那句「拒绝课程 Demo」说明面试官会追问实现细节。准备好被问这些：

**能答得很硬的（因为你真做过）：**
- "为什么免费额度用 \`LIFETIME_SENTINEL\` 而不是按天算？" → 因为有用户可以靠换天反复白嫖
- "为什么额度计数放 D1 不放 KV？" → KV 挂掉时设计是降级放行，等于没限额
- "AI 服务挂了怎么办？" → 双轨回退，主链路不依赖它
- "怎么证明检索有用？" → 有固定 eval 集，指标进 CI

**需要补的（L2/L3 做完就有了）：**
- Python 服务怎么和 TS 主站通信、怎么做超时与幂等
- pgvector 的索引选择、召回率怎么调
- LangGraph 的状态怎么持久化、中断怎么恢复

**最值钱的一句话**（把它变成事实）：
> 我做的不是一个 AI demo，是一个有真实付费用户的产品，
> 我在它上面加了 RAG、Agent 和 Python 服务层，并且每一步都有回滚路径。

---

## 7. 一句话总结

你的短板不是「不会用框架」，是**缺一块真实的 Python 服务层**。
补法不是另起一个 AI 项目，而是在这个已经跑起来的系统旁边，
用 Python 承担语料、检索、编排这三件事，让主站只负责调用和降级。

**先做 L1（1–2 天，零风险），再决定要不要上 L2。**
