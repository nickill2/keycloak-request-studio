// Optional local preview only. Production serves dist/ directly through NGINX.
import http from "node:http";
import { readFile } from "node:fs/promises";
const contentTypes = {
  html: "text/html",
  js: "text/javascript",
  css: "text/css",
  yaml: "text/plain",
};
http
  .createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, "http://localhost").pathname;
      const file = pathname === "/" ? "index.html" : pathname.slice(1);
      if (
        !["index.html", "app.js", "config.yaml", "style.css"].includes(file)
      ) {
        response.writeHead(404).end();
        return;
      }
      response.setHeader("Content-Type", contentTypes[file.split(".").at(-1)]);
      response.setHeader("Cache-Control", "no-store");
      response.end(await readFile(new URL("./dist/" + file, import.meta.url)));
    } catch {
      response.writeHead(500).end("Unable to load file");
    }
  })
  .listen(4173, "127.0.0.1", () => console.log("Local: http://127.0.0.1:4173"));
