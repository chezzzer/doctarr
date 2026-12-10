import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { BrowserRouter } from "react-router"
import App from "@/App"
import { ThemeProvider } from "@/components/theme-provider"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { base } from "@/lib/api"
import "./index.css"

// The WebSocket keeps the cache current, so queries rarely need to refetch on their own.
const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: 1 } } })

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <TooltipProvider>
          <BrowserRouter basename={base || "/"}>
            <App />
          </BrowserRouter>
          <Toaster position="bottom-right" mobileOffset={{ bottom: "calc(var(--bottom-bar) + 12px)" }} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
)
