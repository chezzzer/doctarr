import { useQuery } from "@tanstack/react-query"
import { MoonIcon, SunIcon } from "@phosphor-icons/react"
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
  { to: "/", title: "Overview" },
  { to: "/issues", title: "Issues" },
  { to: "/untracked", title: "Untracked" },
  { to: "/activity", title: "Activity" },
  { to: "/recyclebin", title: "Recycling Bin" },
  { to: "/settings", title: "Settings" },
]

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
  const { setOpenMobile } = useSidebar()
  const { data: issues } = useQuery(issuesQuery)
  const { data: queue } = useQuery(queueQuery)
  const counts: Record<string, number | undefined> = {
    "/issues": issues?.filter((issue) => issue.status === "open").length,
    "/activity": queue?.length,
  }

  return (
    <SidebarMenu className="gap-0.5">
      {pages.map((page) => (
        <SidebarMenuItem key={page.to}>
          <SidebarMenuButton
            isActive={page.to === "/" ? pathname === "/" : pathname.startsWith(page.to)}
            render={<NavLink to={page.to} onClick={() => setOpenMobile(false)} />}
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
  const { theme, setTheme } = useTheme()
  const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches)

  return (
    <div className="flex items-center justify-between gap-2 pl-3 text-xs text-muted-foreground">
      <span role="status">{live ? status?.version : "Reconnecting"}</span>
      <Button variant="ghost" size="icon" onClick={() => setTheme(dark ? "light" : "dark")} aria-label={dark ? "Use the light theme" : "Use the dark theme"}>
        {dark ? <SunIcon /> : <MoonIcon />}
      </Button>
    </div>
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
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-3 border-b bg-background px-4 md:hidden">
          <SidebarTrigger className="-ml-1" />
          <Wordmark />
        </header>
        <main className="flex-1 px-4 py-6 sm:px-8 md:px-10 md:py-10">
          <div className="mx-auto w-full max-w-6xl">
            <Outlet />
          </div>
        </main>
        <RunningJob />
      </SidebarInset>
    </SidebarProvider>
  )
}
