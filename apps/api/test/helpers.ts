import { createServer, type Server } from 'node:http';
import type { FastifyInstance } from 'fastify';

export function extractCookies(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const arr = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return arr
    .map((raw) => raw.split(';')[0]?.trim())
    .filter((pair): pair is string => Boolean(pair))
    .join('; ');
}

export async function loginAs(
  app: FastifyInstance,
  email: string,
  password = 'RescueDev123!',
): Promise<{ cookies: string; body: Record<string, unknown> }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password },
  });
  if (res.statusCode !== 200) {
    throw new Error(`Login failed for ${email}: ${res.statusCode} ${res.body}`);
  }
  return {
    cookies: extractCookies(res.headers['set-cookie']),
    body: res.json() as Record<string, unknown>,
  };
}

export interface MockS3Server {
  endpoint: string;
  objects: Map<string, { body: Buffer; contentType: string }>;
  close: () => Promise<void>;
}

export async function startMockS3Server(): Promise<MockS3Server> {
  const objects = new Map<string, { body: Buffer; contentType: string }>();

  const server: Server = createServer((req, res) => {
    const key = (req.url ?? '/').split('?')[0] ?? '/';

    if (req.method === 'PUT') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const contentType = req.headers['content-type'] ?? 'application/octet-stream';
        objects.set(key, { body, contentType });
        res.writeHead(200);
        res.end();
      });
      return;
    }

    if (req.method === 'HEAD') {
      const obj = objects.get(key);
      if (!obj) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'content-length': String(obj.body.length),
        'content-type': obj.contentType,
      });
      res.end();
      return;
    }

    if (req.method === 'GET') {
      const obj = objects.get(key);
      if (!obj) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'content-length': String(obj.body.length),
        'content-type': obj.contentType,
      });
      res.end(obj.body);
      return;
    }

    if (req.method === 'DELETE') {
      objects.delete(key);
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(405);
    res.end();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock S3 server');
  }

  return {
    endpoint: `http://127.0.0.1:${addr.port}`,
    objects,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
