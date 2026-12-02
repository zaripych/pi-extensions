import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

export type RegisterFlagOptions = Parameters<ExtensionAPI['registerFlag']>[1]

export type RegisteredFlag = { name: string; options: RegisterFlagOptions }

export type SentMessage = {
  message: unknown
  options: { deliverAs?: 'steer' | 'followUp' | 'nextTurn' } | undefined
}
