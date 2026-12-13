/**
 * 测试会话统一入口（宿主 0.3.0 适配批）。
 *
 * 0.2 线的 `Session.create(SessionId(id))` 在 0.3 退役：`Session` 变为 type-only 导出，
 * 具体类搬进 `@deepseek-ai/dsh-session-store` 且只剩 `fromData(data,…)`——构造必须过
 * `sessionData` provider。本 shim 是 84 个原造会话点的单点替代：自持一个挂了
 * `MemorySessionDataService` 的私有 Context，走 testkit `createUnpublishedSession`
 * （Memory 数据无写句柄 ⇒ append 保持同步；不进 Store、不发 `session/*` 事件，
 * 与原 `Session.create` 的「纯内存日志」语义等价）。
 *
 * provider 不留会话态、每次调用独立新日志 ⇒ 全文件共享一个惰性 ctx 是安全的；
 * 会话生命周期随进程，与旧形一致（Memory 无资源可漏）。
 */
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionMessageProjection } from '@deepseek-ai/dsh-session'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionStore } from '@deepseek-ai/dsh-session-store'

let memCtx: Promise<Context> | undefined

function memoryCtx(): Promise<Context> {
  memCtx ??= (async () => {
    const ctx = new Context()
    await ctx.plugin(MemorySessionDataService)
    // requestHeader()/requestContext()/toolHistory 三个状态单元由 SessionStore
    // 激活时注册到 sessionData（store index.js:1249-51）——不挂 Store 的会话
    // 这两个读面恒 undefined，§G 装配锁与 budget 路由解析都要真语义。
    await ctx.plugin(SessionStore)
    return ctx
  })()
  return memCtx
}

/** 与旧 `Session.create(id[, seed,,, projections])` 对应的内存会话；seq 0 起、可同步 append。 */
export async function mkSession(
  id: string,
  opts: { seed?: readonly SessionEvent[]; projections?: readonly SessionMessageProjection[] } = {},
): Promise<Session> {
  const ctx = await memoryCtx()
  return createUnpublishedSession(ctx, { id: SessionId(id), ...opts })
}
