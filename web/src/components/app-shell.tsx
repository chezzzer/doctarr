import { useQuery } from "@tanstack/react-query"
import { ClockCounterClockwiseIcon, GearSixIcon, HeartbeatIcon, MoonIcon, SquaresFourIcon, SunIcon, WarningDiamondIcon } from "@phosphor-icons/react"
import { useSyncExternalStore } from "react"
import { NavLink, Outlet, useLocation } from "react-router"
import { RunningJob } from "@/components/running-job"
import { useTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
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
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar"
import { issuesQuery, queueQuery, statusQuery } from "@/lib/queries"
import { cn } from "@/lib/utils"
import { isLive, onLive } from "@/lib/ws"

const pages = [
  { to: "/", title: "Overview", icon: SquaresFourIcon },
  { to: "/issues", title: "Issues", icon: WarningDiamondIcon },
  { to: "/activity", title: "Activity", icon: ClockCounterClockwiseIcon },
  { to: "/settings", title: "Settings", icon: GearSixIcon },
]

function Navigation() {
  const { pathname } = useLocation()
  const { setOpenMobile } = useSidebar()
  const { data: issues } = useQuery(issuesQuery)
  const { data: queue } = useQuery(queueQuery)
  const badges: Record<string, number | undefined> = {
    "/issues": issues?.filter((issue) => issue.status === "open").length,
    "/activity": queue?.length,
  }

  return (
    <SidebarMenu>
      {pages.map((page) => (
        <SidebarMenuItem key={page.to}>
          <SidebarMenuButton
            isActive={page.to === "/" ? pathname === "/" : pathname.startsWith(page.to)}
            render={<NavLink to={page.to} onClick={() => setOpenMobile(false)} />}
          >
            <page.icon />
            <span>{page.title}</span>
          </SidebarMenuButton>
          {!!badges[page.to] && <SidebarMenuBadge>{badges[page.to]!.toLocaleString()}</SidebarMenuBadge>}
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  )
}

function Connection() {
  const live = useSyncExternalStore(onLive, isLive)
  const { data: status } = useQuery(statusQuery)
  return (
    <div className="flex items-center justify-between px-2 py-1 text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <span className={cn("size-1.5 rounded-full", live ? "bg-success" : "bg-warning")} />
        {live ? "Live" : "Reconnecting"}
      </span>
      <span>{status?.version}</span>
    </div>
  )
}

function ThemeToggle() {
  const { theme, setTheme } = useTheme()
  const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches)
  return (
    <Button variant="ghost" size="icon" onClick={() => setTheme(dark ? "light" : "dark")} aria-label={dark ? "Use the light theme" : "Use the dark theme"}>
      {dark ? <SunIcon /> : <MoonIcon />}
    </Button>
  )
}

export function AppShell() {
  const { pathname } = useLocation()
  const title = pages.find((page) => (page.to === "/" ? pathname === "/" : pathname.startsWith(page.to)))?.title

  return (
    <SidebarProvider>
      <Sidebar>
        <SidebarHeader>
          <div className="flex items-center gap-2 px-2 py-1.5">
            <span className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <HeartbeatIcon weight="bold" className="size-4" />
            </span>
            <span className="text-sm font-semibold tracking-tight">Doctarr</span>
          </div>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <Navigation />
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <Connection />
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur">
          <SidebarTrigger className="-ml-1" />
          <h1 className="flex-1 text-sm font-medium">{title}</h1>
          <ThemeToggle />
        </header>
        <main className="flex-1 p-4 md:p-6">
          <Outlet />
        </main>
        <RunningJob />
      </SidebarInset>
    </SidebarProvider>
  )
}
