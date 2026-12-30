import { Outlet, Link, useLocation, useNavigate } from 'react-router'
import { useCallback, useState } from 'react'
import { LogOut, Moon, Sun, Languages, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { APP_NAV_GROUPS } from '@/lib/app-nav'
import { isSelfHostWeb, supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import { MarketBar } from '@/components/market-bar'
import { usePreferences, type Locale } from '@/lib/preferences'
import { useSupabaseAuth } from '@/lib/auth-session'

const SELFHOST_HIDDEN_ROUTES = new Set(['/shadow', '/tracking', '/attribution'])
const navGroups = isSelfHostWeb
  ? APP_NAV_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter((item) => !SELFHOST_HIDDEN_ROUTES.has(item.to)),
    }))
  : APP_NAV_GROUPS
const APP_SIDEBAR_STORAGE_KEY = 'wyckoff:app-sidebar-collapsed-v1'

function PreferenceControls({ collapsed = false }: { collapsed?: boolean }) {
  const controls = usePreferenceControlState()
  return collapsed ? <CollapsedPreferenceControls {...controls} /> : <ExpandedPreferenceControls {...controls} />
}

function usePreferenceControlState() {
  const { locale, setLocale, theme, toggleTheme, t } = usePreferences()
  const nextLocale: Locale = locale === 'zh-CN' ? 'en-US' : 'zh-CN'
  const ThemeIcon = theme === 'dark' ? Sun : Moon
  return { locale, nextLocale, setLocale, theme, toggleTheme, t, ThemeIcon }
}

type PreferenceControlState = ReturnType<typeof usePreferenceControlState>

function CollapsedPreferenceControls(props: PreferenceControlState) {
  return (
    <div className="mb-3 grid gap-2 px-1">
      <button
        type="button"
        onClick={props.toggleTheme}
        title={props.theme === 'dark' ? props.t('prefs.light') : props.t('prefs.dark')}
        aria-label={props.t('prefs.theme')}
        className="flex h-9 w-full items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <props.ThemeIcon size={15} />
      </button>
      <button
        type="button"
        onClick={() => props.setLocale(props.nextLocale)}
        title={props.locale === 'zh-CN' ? props.t('prefs.switchToEnglish') : props.t('prefs.switchToChinese')}
        aria-label={props.t('prefs.language')}
        className="flex h-9 w-full items-center justify-center rounded-lg border border-border text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        {props.locale === 'zh-CN' ? 'EN' : '中'}
      </button>
    </div>
  )
}

function ExpandedPreferenceControls(props: PreferenceControlState) {
  return (
    <div className="mb-3 flex gap-2 px-3">
      <button
        type="button"
        onClick={props.toggleTheme}
        title={props.theme === 'dark' ? props.t('prefs.light') : props.t('prefs.dark')}
        aria-label={props.t('prefs.theme')}
        className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <props.ThemeIcon size={14} />
        {props.theme === 'dark' ? props.t('prefs.light') : props.t('prefs.dark')}
      </button>
      <button
        type="button"
        onClick={() => props.setLocale(props.nextLocale)}
        title={props.locale === 'zh-CN' ? props.t('prefs.switchToEnglish') : props.t('prefs.switchToChinese')}
        aria-label={props.t('prefs.language')}
        className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <Languages size={14} />
        {props.locale === 'zh-CN' ? 'EN' : '中文'}
      </button>
    </div>
  )
}

interface SidebarFooterProps {
  collapsed: boolean
  email: string
  signedIn: boolean
  onAccountAction: () => void
}

function SidebarFooter(props: SidebarFooterProps) {
  return props.collapsed
    ? <CollapsedSidebarFooter signedIn={props.signedIn} onAccountAction={props.onAccountAction} />
    : <ExpandedSidebarFooter email={props.email} signedIn={props.signedIn} onAccountAction={props.onAccountAction} />
}

function CollapsedSidebarFooter({ signedIn, onAccountAction }: { signedIn: boolean; onAccountAction: () => void }) {
  const { t } = usePreferences()
  const accountLabel = signedIn ? t('action.logout') : t('login.submit')
  return (
    <div className="border-t border-border p-2">
      <PreferenceControls collapsed />
      {!isSelfHostWeb && (
        <button
          onClick={onAccountAction}
          title={accountLabel}
          aria-label={accountLabel}
          className="flex h-9 w-full items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <LogOut size={16} />
        </button>
      )}
    </div>
  )
}

function ExpandedSidebarFooter({ email, signedIn, onAccountAction }: { email: string; signedIn: boolean; onAccountAction: () => void }) {
  const { t } = usePreferences()
  const accountLabel = signedIn ? t('action.logout') : t('login.submit')
  return (
    <div className="border-t border-border p-3">
      <PreferenceControls />
      {email && <div className="mb-2 truncate px-3 text-[11px] text-muted-foreground">{email}</div>}
      {!isSelfHostWeb && (
        <button
          onClick={onAccountAction}
          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <LogOut size={15} />
          {accountLabel}
        </button>
      )}
    </div>
  )
}

export function AppLayout() {
  useSupabaseAuth()
  const location = useLocation()
  const user = useAuthStore((s) => s.user)
  const handleLogout = useLogoutHandler()
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readBooleanStorage(APP_SIDEBAR_STORAGE_KEY, false))
  const hideMarketBar = location.pathname === '/chat'
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((value) => {
      const next = !value
      writeBooleanStorage(APP_SIDEBAR_STORAGE_KEY, next)
      return next
    })
  }, [])

  return (
    <div className="flex h-dvh overflow-hidden">
      <AppSidebar
        collapsed={sidebarCollapsed}
        email={user?.email || ''}
        signedIn={Boolean(user)}
        location={location}
        onAccountAction={handleLogout}
        onToggle={toggleSidebar}
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {!hideMarketBar && <MarketBar />}
        <main className="min-h-0 flex-1 overflow-auto bg-background">
          <Outlet />
        </main>
      </div>
    </div>
  )
}

function AppSidebar({
  collapsed,
  email,
  signedIn,
  location,
  onAccountAction,
  onToggle,
}: {
  collapsed: boolean
  email: string
  signedIn: boolean
  location: ReturnType<typeof useLocation>
  onAccountAction: () => void
  onToggle: () => void
}) {
  return (
    <aside className={`flex h-full shrink-0 flex-col overflow-hidden border-r border-border bg-sidebar transition-[width] duration-200 ${collapsed ? 'w-16' : 'w-56'}`}>
      <SidebarHeader collapsed={collapsed} onToggle={onToggle} />
      <SidebarNavigation collapsed={collapsed} location={location} />
      <SidebarFooter collapsed={collapsed} email={email} signedIn={signedIn} onAccountAction={onAccountAction} />
    </aside>
  )
}

function SidebarHeader({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const { t } = usePreferences()
  if (collapsed) {
    return (
      <div className="flex shrink-0 flex-col items-center gap-2 px-2 py-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-sm font-bold text-primary">W</div>
        <button type="button" onClick={onToggle} title="展开导航" aria-label="展开导航" className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground">
          <PanelLeftOpen size={16} />
        </button>
      </div>
    )
  }
  return (
    <div className="flex shrink-0 items-start justify-between gap-3 px-5 py-5">
      <div className="min-w-0">
        <h2 className="bg-gradient-to-r from-primary to-cyan-500 bg-clip-text text-xl font-bold tracking-tight text-transparent">
          Wyckoff
        </h2>
        <p className="mt-0.5 text-[11px] text-muted-foreground">{t('app.subtitle')}</p>
      </div>
      <button type="button" onClick={onToggle} title="收起导航" aria-label="收起导航" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground">
        <PanelLeftClose size={16} />
      </button>
    </div>
  )
}

function SidebarNavigation({ collapsed, location }: { collapsed: boolean; location: ReturnType<typeof useLocation> }) {
  const { t } = usePreferences()
  return (
    <nav className={`min-h-0 flex-1 overflow-y-auto pb-3 ${collapsed ? 'px-2 space-y-0.5' : 'px-3 space-y-3'}`}>
      {navGroups.map((group) => (
        <div key={group.titleKey} className={collapsed ? 'space-y-0.5' : 'space-y-1'}>
          {!collapsed && <div className="px-3 pt-3 pb-1 text-[9px] font-extrabold text-muted-foreground/60 uppercase tracking-widest select-none">{t(group.titleKey)}</div>}
          {group.items.map((item) => <SidebarNavLink key={item.to} item={item} collapsed={collapsed} location={location} />)}
        </div>
      ))}
    </nav>
  )
}

function SidebarNavLink({
  item,
  collapsed,
  location,
}: {
  item: (typeof navGroups)[number]['items'][number]
  collapsed: boolean
  location: ReturnType<typeof useLocation>
}) {
  const { t } = usePreferences()
  const { to, icon: Icon, labelKey } = item
  const active = _navActive(location.pathname, location.hash, to)
  return (
    <Link
      to={to}
      title={collapsed ? t(labelKey) : undefined}
      aria-label={collapsed ? t(labelKey) : undefined}
      className={`flex items-center py-2.5 text-sm transition-all border-l-2 ${collapsed ? 'justify-center rounded-lg px-2 border-transparent' : 'gap-3 px-3 pl-3.5'} ${active ? 'bg-primary/10 font-bold text-primary border-primary rounded-r-lg shadow-sm' : 'text-muted-foreground hover:bg-muted hover:text-foreground font-medium border-transparent rounded-lg'}`}
    >
      <Icon size={17} className="shrink-0" />
      {!collapsed && t(labelKey)}
    </Link>
  )
}

function readBooleanStorage(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback
  try {
    const value = window.localStorage.getItem(key)
    if (value === 'true') return true
    if (value === 'false') return false
  } catch {
    return fallback
  }
  return fallback
}

function writeBooleanStorage(key: string, value: boolean) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(key, value ? 'true' : 'false')
  } catch {
    // localStorage may be unavailable; the sidebar still works for this session.
  }
}

function _navActive(pathname: string, hash: string, to: string) {
  const [targetPath, targetHash = ''] = to.split('#')
  if (targetHash) {
    return pathname === targetPath && hash === `#${targetHash}`
  }
  return pathname === targetPath && !hash
}

function useLogoutHandler() {
  const navigate = useNavigate()
  return async () => {
    if (!isSelfHostWeb) await supabase.auth.signOut()
    navigate('/login', { replace: true })
  }
}
