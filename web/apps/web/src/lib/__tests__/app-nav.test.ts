import { describe, expect, it } from 'vitest'
import { SPA_HTML_ENTRIES } from '../spa-html-entries'
import { APP_NAV_GROUPS } from '../app-nav'

describe('APP_NAV_GROUPS', () => {
  it('places shadow account, tracking and attribution under data with no paywall group', () => {
    const data = APP_NAV_GROUPS.find((group) => group.titleKey === 'nav.group.data')
    expect(data?.items.map((item) => item.to)).toEqual(['/history', '/export', '/shadow', '/tracking', '/attribution'])
    const core = APP_NAV_GROUPS.find((group) => group.titleKey === 'nav.group.core')
    expect(core?.items.map((item) => item.to)).toEqual(['/chat', '/analysis', '/fib', '/battle', '/portfolio'])
    expect(APP_NAV_GROUPS.some((group) => String(group.titleKey).includes('membership'))).toBe(false)
  })

  it('emits chat.html so production health can curl --fail /chat', () => {
    expect(SPA_HTML_ENTRIES).toContain('chat')
    expect(SPA_HTML_ENTRIES).toContain('shadow')
    expect(SPA_HTML_ENTRIES).toContain('fib')
  })
})
