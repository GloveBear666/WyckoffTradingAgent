import type { Env } from '../app'
import { isSelfHostMode } from './selfhost-store'

const MIN_APPROVAL_SECRET_LENGTH = 32
const CHAT_CONFIGURATION_ERROR = '读盘室服务配置异常，请稍后重试。'
let ephemeralSelfHostSecret = ''

function getEphemeralSelfHostSecret(): string {
  if (!ephemeralSelfHostSecret) {
    ephemeralSelfHostSecret = `${crypto.randomUUID()}-${crypto.randomUUID()}`
  }
  return ephemeralSelfHostSecret
}

export function getToolApprovalSecret(env: Env): string {
  const secret = env.CHAT_TOOL_APPROVAL_SECRET
  if (secret && secret.trim().length >= MIN_APPROVAL_SECRET_LENGTH) {
    return secret
  }
  if (isSelfHostMode(env)) {
    return getEphemeralSelfHostSecret()
  }
  throw new Error(CHAT_CONFIGURATION_ERROR)
}

export function missingWorkerRuntimeSecrets(env: Env): string[] {
  try {
    getToolApprovalSecret(env)
    return []
  } catch {
    return ['CHAT_TOOL_APPROVAL_SECRET']
  }
}
