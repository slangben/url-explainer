// A stand-in for GoatCounter's count API, for the e2e suite. `next start`
// sends server-side Hits here (GOATCOUNTER_URL, see playwright.config.ts).
//
//   POST   /api/v0/count   records the request; 202, or an error set below
//   GET    /requests       every recorded request: { headers, body }
//   DELETE /requests       forgets them, and stops answering errors
//   PUT    /failing        makes the count API answer 500 from now on
//   PUT    /not-found/<n>  makes it answer 404 to the next n requests
import http from "node:http";

const port = Number(process.argv[2] ?? 3210);
let requests = [];
let failing = false;
let notFound = 0;

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const route = `${req.method} ${req.url}`;
      if (route === "POST /api/v0/count") {
        requests.push({ headers: req.headers, body: JSON.parse(body) });
        res.writeHead(failing ? 500 : notFound-- > 0 ? 404 : 202).end();
      } else if (route === "GET /requests") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(requests));
      } else if (route === "DELETE /requests") {
        requests = [];
        failing = false;
        notFound = 0;
        res.writeHead(204).end();
      } else if (route === "PUT /failing") {
        failing = true;
        res.writeHead(204).end();
      } else if (route.startsWith("PUT /not-found/")) {
        notFound = Number(route.split("/").at(-1));
        res.writeHead(204).end();
      } else {
        res.writeHead(404).end();
      }
    });
  })
  .listen(port, "127.0.0.1");
