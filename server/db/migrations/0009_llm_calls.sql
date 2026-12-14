-- LLM 调用观测（token / 延迟 / prompt 版本）
--
-- 为什么单独建表，不动 generations：
--   1) generations 只记 "完成了什么"（prompt 原文 + model + credits），
--      **没有 token、没有延迟** —— 所以回答不了「模型最近变慢了吗」
--      「失败率多少」「这次改 prompt 有变好吗」。
--   2) 文本类调用（祝词 / prompt 优化 / 批量拆解）根本不产生一张图，
--      在 generations 里根本没有一席之地。
--   3) generations 的 prompt 是**用户输入**，不是**我们自己写的系统 prompt**，
--      而后者才需要版本化对比。
--
-- 为什么不复用 ops_generation_failures：
--   它只在失败时写一行，用它算成功率必须和成功次数做减法，
--   而成功次数压根没被记录。观测必须成功与失败都落库。
--
-- created_ts 用 epoch 毫秒整数（同 ops_* 表的理由）：ISO 字符串跟 SQLite
-- datetime() 比较会字典序错乱（'T' > ' '），按天聚合会算歪。

CREATE TABLE IF NOT EXISTS llm_calls (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'anonymous',
  endpoint TEXT NOT NULL,            -- image/message | image/optimize | image/generate-batch
  prompt_id TEXT,                    -- 我们自己的 prompt 标识，如 card-message
  prompt_version TEXT,               -- 语义化版本，改 prompt 时必须递增
  model TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 1,     -- 1 成功 / 0 失败
  error_code INTEGER,                -- MiniMax base_resp.status_code 或 HTTP 状态
  cached INTEGER NOT NULL DEFAULT 0, -- 命中缓存的调用（不烧额度）也要记，用来算命中率
  created_at TEXT NOT NULL,
  created_ts INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS llm_calls_ts_idx ON llm_calls(created_ts);
CREATE INDEX IF NOT EXISTS llm_calls_endpoint_ts_idx ON llm_calls(endpoint, created_ts);
CREATE INDEX IF NOT EXISTS llm_calls_prompt_idx ON llm_calls(prompt_id, prompt_version, created_ts);
