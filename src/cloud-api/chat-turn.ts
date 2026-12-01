import { AsyncLocalStorage } from "node:async_hooks";

export const chatTurn = new AsyncLocalStorage<AbortSignal>();
