import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";
import indexModule from "./dist/index.js";

const setupWorker = indexModule.setupWorker ?? indexModule.default?.setupWorker;
if (typeof setupWorker !== "function") {
  throw new Error("Failed to locate setupWorker export in dist/index.js");
}

setupWorker(env);

export default httpServerHandler({ port: 3000 });
