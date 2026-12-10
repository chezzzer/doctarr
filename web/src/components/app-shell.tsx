import { useQuery } from "@tanstack/react-query"
import {
  ClockCounterClockwiseIcon,
  DotsThreeIcon,
  FileDashedIcon,
  GearSixIcon,
  MoonIcon,
  PulseIcon,
  SunIcon,
  TrashIcon,
  WarningCircleIcon,
  type Icon,
} from "@phosphor-icons/react"
import { useSyncExternalStore } from "react"
import { NavLink, Outlet, useLocation, useNavigate } from "react-router"
import { RunningJob } from "@/components/running-job"
import { useTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/ui/sidebar"
import { issuesQuery, queueQuery, statusQuery } from "@/lib/queries"
import { cn } from "@/lib/utils"
import { isLive, onLive } from "@/lib/ws"

// On a phone the first four sit in the bar at the bottom of the screen and the rest are under More.
const pages: { to: string; title: string; icon: Icon }[] = [
  { to: "/", title: "Overview", icon: PulseIcon },
  { to: "/issues", title: "Issues", icon: WarningCircleIcon },
  { to: "/untracked", title: "Untracked", icon: FileDashedIcon },
  { to: "/activity", title: "Activity", icon: ClockCounterClockwiseIcon },
  { to: "/recyclebin", title: "Recycling Bin", icon: TrashIcon },
  { to: "/settings", title: "Settings", icon: GearSixIcon },
]
const inBar = 4

const isAt = (pathname: string, to: string) => (to === "/" ? pathname === "/" : pathname.startsWith(to))

function useCounts(): Record<string, number | undefined> {
  const { data: issues } = useQuery(issuesQuery)
  const { data: queue } = useQuery(queueQuery)
  return {
    "/issues": issues?.filter((issue) => issue.status === "open").length,
    "/activity": queue?.length,
  }
}

function useDark() {
  const { theme, setTheme } = useTheme()
  const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches)
  return { dark, toggle: () => setTheme(dark ? "light" : "dark") }
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      <svg viewBox="0 0 32 32" aria-hidden className="size-6 shrink-0">
        <rect width="32" height="32" rx="8" className="fill-primary" />
        <path d="M5 17h5l2.5-7 4.5 13 3-9 1.5 3H27" fill="none" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="stroke-primary-foreground" />
      </svg>
      <span className="text-sm font-semibold tracking-tight">Doctarr</span>
    </span>
  )
}

function Navigation() {
  const { pathname } = useLocation()
  const counts = useCounts()

  return (
    <SidebarMenu className="gap-0.5">
      {pages.map((page) => (
        <SidebarMenuItem key={page.to}>
          <SidebarMenuButton
            isActive={isAt(pathname, page.to)}
            render={<NavLink to={page.to} />}
            className="h-8 px-3 text-muted-foreground data-active:text-foreground"
          >
            <span>{page.title}</span>
          </SidebarMenuButton>
          {!!counts[page.to] && (
            <SidebarMenuBadge className="right-2 font-normal text-muted-foreground">
              {counts[page.to]!.toLocaleString()}
            </SidebarMenuBadge>
          )}
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  )
}

function Footer() {
  const live = useSyncExternalStore(onLive, isLive)
  const { data: status } = useQuery(statusQuery)
  const { dark, toggle } = useDark()

  return (
    <div className="flex items-center justify-between gap-2 pl-3 text-xs text-muted-foreground">
      <span role="status">{live ? status?.version : "Reconnecting"}</span>
      <Button variant="ghost" size="icon" onClick={toggle} aria-label={dark ? "Use the light theme" : "Use the dark theme"}>
        {dark ? <SunIcon /> : <MoonIcon />}
      </Button>
    </div>
  )
}

const tab = "relative flex h-14 flex-col items-center justify-center gap-1 text-[0.6875rem] leading-none text-muted-foreground outline-none focus-visible:bg-muted aria-[current=page]:text-foreground data-popup-open:text-foreground"

function Tab({ icon: Glyph, title, active, count }: { icon: Icon; title: string; active: boolean; count?: number }) {
  return (
    <>
      <span className="relative">
        <Glyph className="size-5" weight={active ? "fill" : "regular"} />
        {!!count && (
          <span className="absolute -top-1.5 left-3.5 min-w-4 rounded-full bg-secondary px-1 py-0.5 text-center text-[0.625rem] leading-none font-medium text-secondary-foreground tabular-nums ring-2 ring-background">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </span>
      {title}
    </>
  )
}

// The phone's navigation: a bar at the bottom of the screen, within reach of a thumb.
function BottomBar() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const counts = useCounts()
  const { dark, toggle } = useDark()
  const rest = pages.slice(inBar)
  const inRest = rest.some((page) => isAt(pathname, page.to))

  return (
    <nav aria-label="Pages" className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t bg-background px-[env(safe-area-inset-left)] pb-[env(safe-area-inset-bottom)] md:hidden">
      {pages.slice(0, inBar).map((page) => {
        const active = isAt(pathname, page.to)
        return (
          <NavLink key={page.to} to={page.to} end={page.to === "/"} className={tab}>
            <Tab icon={page.icon} title={page.title} active={active} count={counts[page.to]} />
          </NavLink>
        )
      })}
      <DropdownMenu>
        <DropdownMenuTrigger className={cn(tab, inRest && "text-foreground")}>
          <Tab icon={DotsThreeIcon} title="More" active={inRest} />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" sideOffset={8} className="w-52">
          {rest.map((page) => (
            <DropdownMenuItem key={page.to} className="min-h-11 gap-3 px-3 text-sm [&_svg]:size-4" onClick={() => navigate(page.to)}>
              <page.icon />
              {page.title}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem className="min-h-11 gap-3 px-3 text-sm [&_svg]:size-4" onClick={toggle}>
            {dark ? <SunIcon /> : <MoonIcon />}
            {dark ? "Light theme" : "Dark theme"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  )
}

export function AppShell() {
  return (
    <SidebarProvider style={{ "--sidebar-width": "13.5rem" } as React.CSSProperties}>
      <Sidebar>
        <SidebarHeader className="px-5 pt-5 pb-3">
          <Wordmark />
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <Navigation />
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <Footer />
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className="min-w-0 pb-(--bottom-bar)">
        <header className="flex h-12 shrink-0 items-center border-b px-4 md:hidden">
          <Wordmark />
        </header>
        <main className="flex-1 px-4 py-6 sm:px-8 md:px-10 md:py-10">
          <div className="mx-auto w-full max-w-6xl">
            <Outlet />
          </div>
        </main>
        <RunningJob />
      </SidebarInset>
      <BottomBar />
    </SidebarProvider>
  )
}
