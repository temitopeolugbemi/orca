import { stripLeadingAgentTitleDecoration } from '../../../../shared/agent-status/title/agent-title-decoration'

const ORCA_MESSAGE_ID =
  /\bmsg_(?:[a-f0-9]{64}|[a-f0-9]{12}|item_[a-f0-9]{32}|(?:stop|rest|allow_reason|bgwake|chaterr|followup)_[a-f0-9]{24})\b/gi

export function botCliSessionName(title: string, fallback: string): string {
  const name = stripLeadingAgentTitleDecoration(title).trim()
  const withoutIds = name.replace(ORCA_MESSAGE_ID, '')
  if (withoutIds === name) {
    return name || fallback
  }
  const tidy = withoutIds
    .replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/^[\s,;:|/–—-]+|[\s,;:|/–—-]+$/g, '')
    .trim()
  return /^[\p{P}\s]*$/u.test(tidy) ? fallback : tidy
}
