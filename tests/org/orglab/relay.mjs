// The model address of one lab Hermes: tests/tools/lab-hermes-api.sh runs this as its HERMES_STUB (node <this> --port N).
// It passes every call to the scripted model (model.py) and says which worker is asking. Who and where is read from
// $HOME/worker.json, because that script starts its stub with an empty environment and the lab's own HOME.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const { worker, upstreamPort } = JSON.parse(readFileSync(path.join(homedir(), 'worker.json'), 'utf8'));
if (!port || !worker || !upstreamPort) throw new Error('relay: --port and worker.json {worker, upstreamPort} are needed');

http.createServer((req, res) => {
  const out = http.request({
    host: '127.0.0.1', port: upstreamPort, method: req.method, path: req.url,
    headers: { ...req.headers, 'x-lab-worker': worker },
  }, (answer) => {
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
  });
  out.on('error', (error) => {
    if (res.headersSent) return res.destroy(error);
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `scripted model not reachable: ${error.message}` } }));
  });
  res.on('close', () => out.destroy());
  req.pipe(out);
}).listen(port, '127.0.0.1');
