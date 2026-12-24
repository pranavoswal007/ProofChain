import fs from 'fs/promises';
import path from 'path';
import { openApiSpec } from '../config/openapi';

interface PostmanItem {
  name: string;
  request: {
    method: string;
    header: Array<{ key: string; value: string }>;
    url: string;
    body?: { mode: 'raw'; raw: string };
  };
}

function buildPostmanCollection() {
  const folders: Record<string, PostmanItem[]> = {
    'Auth & Organization': [],
    'Suppliers & Purchase Orders': [],
    'Shipments, Evidence & AI': [],
    Disputes: [],
    'Supplier Portal v2': [],
    'Verify, Demo & Internal Ops': [],
  };

  for (const [routePath, methodsObj] of Object.entries(openApiSpec.paths)) {
    const postmanPath = routePath.replace(/\{([^}]+)\}/g, '{{$1}}');
    for (const [method, rawDef] of Object.entries(
      methodsObj as Record<string, { summary?: string }>,
    )) {
      const upperMethod = method.toUpperCase();
      const header: Array<{ key: string; value: string }> = [
        { key: 'Content-Type', value: 'application/json' },
      ];
      if (routePath.startsWith('/supplier/dispute')) {
        header.push({ key: 'X-Supplier-CSRF', value: '{{supplierCsrf}}' });
        header.push({ key: 'X-Requested-With', value: 'ProofChainPortal' });
      } else if (routePath === '/internal/tick') {
        header.push({ key: 'X-Internal-Secret', value: '{{internalTickSecret}}' });
      } else if (
        ![
          '/health',
          '/auth/register',
          '/auth/login',
          '/auth/refresh',
          '/auth/logout',
          '/supplier/session',
        ].includes(routePath) &&
        !routePath.startsWith('/verify/')
      ) {
        header.push({ key: 'Authorization', value: 'Bearer {{token}}' });
      }

      const item: PostmanItem = {
        name: rawDef.summary ?? `${upperMethod} ${routePath}`,
        request: {
          method: upperMethod,
          header,
          url: `{{baseUrl}}${postmanPath}`,
          ...(['POST', 'PATCH', 'PUT'].includes(upperMethod)
            ? { body: { mode: 'raw', raw: '{}' } }
            : {}),
        },
      };

      if (routePath.startsWith('/auth') || routePath.startsWith('/organization')) {
        folders['Auth & Organization']!.push(item);
      } else if (routePath.startsWith('/suppliers') || routePath.startsWith('/purchase-orders')) {
        folders['Suppliers & Purchase Orders']!.push(item);
      } else if (
        routePath.startsWith('/shipments') ||
        routePath.startsWith('/evidence') ||
        routePath.startsWith('/ai')
      ) {
        folders['Shipments, Evidence & AI']!.push(item);
      } else if (routePath.startsWith('/disputes')) {
        folders.Disputes!.push(item);
      } else if (routePath.startsWith('/supplier/')) {
        folders['Supplier Portal v2']!.push(item);
      } else {
        folders['Verify, Demo & Internal Ops']!.push(item);
      }
    }
  }

  return {
    info: {
      name: openApiSpec.info.title,
      description: openApiSpec.info.description,
      version: openApiSpec.info.version,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    variable: [
      { key: 'baseUrl', value: 'http://localhost:4000/api/v1' },
      { key: 'token', value: '' },
      { key: 'supplierCsrf', value: '' },
      { key: 'internalTickSecret', value: '' },
      { key: 'id', value: '' },
      { key: 'shipmentId', value: '' },
      { key: 'tokenId', value: '' },
      { key: 'packId', value: '' },
    ],
    item: Object.entries(folders).map(([name, item]) => ({ name, item })),
  };
}

async function main() {
  const openApiOutPath = path.resolve(process.cwd(), '../docs/openapi.json');
  const postmanOutPath = path.resolve(process.cwd(), '../docs/proofchain.postman_collection.json');
  await fs.mkdir(path.dirname(openApiOutPath), { recursive: true });
  await fs.writeFile(openApiOutPath, `${JSON.stringify(openApiSpec, null, 2)}\n`, 'utf8');
  await fs.writeFile(
    postmanOutPath,
    `${JSON.stringify(buildPostmanCollection(), null, 2)}\n`,
    'utf8',
  );
  console.log(`[OpenAPI] Exported spec to ${openApiOutPath}`);
  console.log(`[Postman] Exported collection to ${postmanOutPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
