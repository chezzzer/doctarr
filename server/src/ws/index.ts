import type { FastifyInstance, FastifyRequest } from "fastify"
import type { ServerEvent } from "../api/types.ts"
import type { Bus } from "../events/index.ts"

// One socket per dashboard tab. Every event on the bus is sent to all of them as it happens.
export function registerWs(app: FastifyInstance, bus: Bus, allowed: (request: FastifyRequest) => Promise<boolean>, version: string) {
  app.get("/ws", { websocket: true }, async (socket, request) => {
    if (!(await allowed(request))) return socket.close(4401, "Unauthorized")
    const send = (event: ServerEvent) => socket.readyState === 1 && socket.send(JSON.stringify(event))
    const unsubscribe = bus.subscribe(send)
    const heartbeat = setInterval(() => socket.readyState === 1 && socket.ping(), 30_000)
    socket.on("close", () => {
      unsubscribe()
      clearInterval(heartbeat)
    })
    send({ type: "hello", data: { version } })
  })
}
