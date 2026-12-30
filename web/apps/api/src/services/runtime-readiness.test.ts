import { describe, expect, it } from 'vitest'
import type { Env } from '../app'
import { getToolApprovalSecret, missingWorkerRuntimeSecrets } from './runtime-readiness'

describe('Worker runtime readiness', () => {
  it('uses a dedicated approval secret with sufficient entropy', () => {
    const secret = 'a'.repeat(64)
    expect(getToolApprovalSecret({ CHAT_TOOL_APPROVAL_SECRET: secret } as Env)).toBe(secret)
    expect(missingWorkerRuntimeSecrets({ CHAT_TOOL_APPROVAL_SECRET: secret } as Env)).toEqual([])
  })

  it('auto-generates an ephemeral approval secret in self-host mode', () => {
    const env = { SELFHOST_MODE: 'true' } as Env
    expect(getToolApprovalSecret(env).length).toBeGreaterThanOrEqual(32)
    expect(missingWorkerRuntimeSecrets(env)).toEqual([])
  })

  it('does not accept the Supabase service role as an approval secret in cloud mode', () => {
    const env = { SELFHOST_MODE: 'false', SUPABASE_SERVICE_ROLE_KEY: 'service-role-key' } as Env
    expect(() => getToolApprovalSecret(env)).toThrow('读盘室服务配置异常')
    expect(missingWorkerRuntimeSecrets(env)).toEqual(['CHAT_TOOL_APPROVAL_SECRET'])
  })

  it.each([undefined, '', 'too-short'])('rejects a missing or weak approval secret in cloud mode', (secret) => {
    expect(() => getToolApprovalSecret({ SELFHOST_MODE: 'false', CHAT_TOOL_APPROVAL_SECRET: secret } as Env)).toThrow(
      '读盘室服务配置异常',
    )
  })
})
