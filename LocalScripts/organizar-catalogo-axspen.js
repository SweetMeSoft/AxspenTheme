/**
 * organizar-catalogo-axspen.js
 * ------------------------------------------------------------------
 * Script modular para auditar y organizar el catálogo completo de Axspen
 * en Shopify Admin GraphQL y enlaces rotos de colecciones en el tema.
 *
 * Por defecto corre en modo DRY-RUN (no modifica nada). Para aplicar cambios
 * reales, usa --apply junto con una o más flags de módulo (o --all).
 *
 * Módulos disponibles (se pueden ejecutar uno por uno o combinados):
 *   --options            Corrige opciones rotas (Ax-3013), renombra a Talla/Color y vincula shopify.size
 *   --titles             Limpia títulos (quita "Axspen" y "Dama", tildes, typos y códigos de ref.)
 *   --vendors            Unifica vendor a "Axspen"
 *   --types              Asigna productType y corrige categorías de taxonomía vacías/erróneas
 *   --tags               Elimina tags basura/duplicados e infiere tags normalizados (género, fit, tela, colección)
 *   --prices             Corrige precio erróneo (AX-2274 $800k) y limpia compareAtPrice <= price
 *   --skus               Genera SKUs faltantes y resuelve SKUs duplicados por variante
 *   --templates          Limpia templateSuffix obsoletos de productos no presentes en templates/
 *   --handles            Corrige handles con -copia o contradictorios (sin crear redirects: redirectNewHandle=false)
 *   --tallas-disponibles Crea definición si falta y sincroniza custom.tallas_disponibles
 *   --inventory          Resetea stock negativo (< 0) a 0 manteniendo productos ACTIVE como ACTIVE
 *   --collections        Crea colecciones faltantes, corrige reglas y estandariza manuales a Smart Collections
 *   --theme-links        Actualiza handles rotos en templates/index.json y templates/index.context.co.json
 *   --all                Ejecuta todos los módulos anteriores
 *
 * Utilidades:
 *   --apply              Aplica cambios reales (requiere al menos un módulo o --all)
 *   --limit=<N>          Limita a N elementos procesados por módulo
 *   --product=<id|handle> Filtra módulos de producto por ID numérico, GID o handle
 *   --out-md=<ruta>      Ruta del resumen de 1 página (default: resumen-organizacion-axspen.md)
 *   --self-test          Ejecuta pruebas unitarias internas con assert y sale
 *   --help               Muestra esta ayuda
 * ------------------------------------------------------------------
 */

const https = require('https');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

// ----------------------------------------------------------------------------
// Configuración y carga de .env
// ----------------------------------------------------------------------------

const SCRIPT_DIR = __dirname;
const THEME_ROOT = path.resolve(SCRIPT_DIR, '..');
const ENV_PATH = path.join(SCRIPT_DIR, '.env');
const DEFAULT_MD_PATH = path.join(SCRIPT_DIR, 'resumen-organizacion-axspen.md');
const DEFAULT_LOG_PATH = path.join(SCRIPT_DIR, 'cambios-organizacion-axspen.json');

function loadEnv() {
  if (!fs.existsSync(ENV_PATH)) return;
  fs.readFileSync(ENV_PATH, 'utf8')
    .split(/\r?\n/)
    .forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) return;
      const idx = trimmed.indexOf('=');
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (val) process.env[key] = val;
    });
}

loadEnv();

const rawStore = process.env.SHOPIFY_STORE || process.env.SHOP || '5mas2r-gt.myshopify.com';
const SHOP = rawStore.includes('.myshopify.com') ? rawStore : `${rawStore}.myshopify.com`;
const API_VERSION = process.env.SHOPIFY_API_VERSION || '2025-01';
let TOKEN = process.env.SHOPIFY_ADMIN_TOKEN || process.env.ACCESS_TOKEN || '';

const MODULE_DEFS = [
  { flag: '--options', key: 'options', label: 'Opciones y Tallas Linked' },
  { flag: '--titles', key: 'titles', label: 'Títulos de Producto' },
  { flag: '--vendors', key: 'vendors', label: 'Vendor ("Axspen")' },
  { flag: '--types', key: 'types', label: 'Product Type y Categoría' },
  { flag: '--tags', key: 'tags', label: 'Tags Normalizados' },
  { flag: '--prices', key: 'prices', label: 'Precios y Compare-At' },
  { flag: '--skus', key: 'skus', label: 'SKUs Únicos por Variante' },
  { flag: '--templates', key: 'templates', label: 'Templates de Producto' },
  { flag: '--handles', key: 'handles', label: 'Handles (sin redirects)' },
  { flag: '--tallas-disponibles', key: 'tallasDisponibles', label: 'Metafield tallas_disponibles' },
  { flag: '--inventory', key: 'inventory', label: 'Inventario Negativo -> 0' },
  { flag: '--collections', key: 'collections', label: 'Smart Collections' },
  { flag: '--theme-links', key: 'themeLinks', label: 'Links Rotos del Tema' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ----------------------------------------------------------------------------
// Cliente HTTP / Shopify Admin GraphQL 2025-01
// ----------------------------------------------------------------------------

function httpRequest(method, reqPath, body, contentType = 'application/json', skipAuth = false) {
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': contentType };
    if (!skipAuth && TOKEN) headers['X-Shopify-Access-Token'] = TOKEN;
    if (body) headers['Content-Length'] = Buffer.byteLength(body);

    const req = https.request(`https://${SHOP}${reqPath}`, { method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(data), text: data });
        } catch {
          resolve({ status: res.statusCode, json: null, text: data });
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function renewToken() {
  const clientId = process.env.SHOPIFY_CLIENT_ID;
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('Token inválido/expirado y faltan SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET en .env');
  }
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'client_credentials',
  }).toString();

  const res = await httpRequest('POST', '/admin/oauth/access_token', body, 'application/x-www-form-urlencoded', true);
  if (res.status !== 200 || !res.json || !res.json.access_token) {
    throw new Error(`Fallo al renovar token OAuth (${res.status}): ${res.text.slice(0, 200)}`);
  }
  TOKEN = res.json.access_token;
  process.env.SHOPIFY_ADMIN_TOKEN = TOKEN;
  try {
    if (fs.existsSync(ENV_PATH)) {
      let content = fs.readFileSync(ENV_PATH, 'utf8');
      ['SHOPIFY_ADMIN_TOKEN', 'ACCESS_TOKEN'].forEach((k) => {
        const rx = new RegExp(`^(${k}\\s*=\\s*).*$`, 'm');
        if (rx.test(content)) content = content.replace(rx, `$1"${TOKEN}"`);
      });
      fs.writeFileSync(ENV_PATH, content, 'utf8');
    }
  } catch {
    // No bloquea la ejecución si .env es de solo lectura
  }
}

async function shopifyGraphQL(query, variables = {}) {
  if (!TOKEN) await renewToken();
  let authRetried = false;

  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await httpRequest(
      'POST',
      `/admin/api/${API_VERSION}/graphql.json`,
      JSON.stringify({ query, variables })
    );

    if (res.status === 401 && !authRetried) {
      authRetried = true;
      await renewToken();
      continue;
    }

    if (res.json && res.json.errors) {
      const throttled = res.json.errors.some((e) => e.extensions && e.extensions.code === 'THROTTLED');
      if (throttled && attempt < 5) {
        await sleep(1200 * (attempt + 1));
        continue;
      }
      throw new Error(`GraphQL errors: ${JSON.stringify(res.json.errors)}`);
    }

    if (res.status === 200 && res.json && res.json.data) {
      const cost = res.json.extensions?.cost;
      if (cost && cost.throttleStatus) {
        const { currentlyAvailable, restoreRate } = cost.throttleStatus;
        const requested = cost.requestedQueryCost || 0;
        if (currentlyAvailable < requested + 80 && restoreRate > 0) {
          await sleep(Math.ceil(((requested + 80 - currentlyAvailable) / restoreRate) * 1000));
        }
      }
      return res.json.data;
    }

    if (res.status >= 500 && attempt < 5) {
      await sleep(1200 * (attempt + 1));
      continue;
    }
    throw new Error(`HTTP ${res.status}: ${(res.text || '').slice(0, 300)}`);
  }
  throw new Error('Se agotaron los reintentos en shopifyGraphQL');
}

async function fetchGrantedScopes() {
  if (!TOKEN) await renewToken();
  let res = await httpRequest('GET', '/admin/oauth/access_scopes.json');
  if (res.status === 401) {
    await renewToken();
    res = await httpRequest('GET', '/admin/oauth/access_scopes.json');
  }
  if (res.status !== 200 || !res.json || !Array.isArray(res.json.access_scopes)) {
    throw new Error(`No se pudieron leer los scopes OAuth (${res.status}): ${(res.text || '').slice(0, 200)}`);
  }
  return new Set(res.json.access_scopes.map((s) => s.handle));
}

// ----------------------------------------------------------------------------
// Carga de snapshot vivo de Shopify
// ----------------------------------------------------------------------------

async function fetchAllProducts() {
  const products = [];
  let cursor = null;
  const query = `
    query FetchProducts($cursor: String) {
      products(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            id
            legacyResourceId
            title
            handle
            status
            vendor
            productType
            tags
            totalInventory
            templateSuffix
            category { id name fullName }
            collections(first: 50) {
              edges { node { id title handle } }
            }
            options {
              id
              name
              values
              linkedMetafield { namespace key }
              optionValues { id name linkedMetafieldValue }
            }
            tallasMf: metafield(namespace: "custom", key: "tallas_disponibles") { value }
            tallajeImg: metafield(namespace: "custom", key: "imagen_de_tallaje") { value }
            variants(first: 100) {
              edges {
                node {
                  id
                  legacyResourceId
                  title
                  sku
                  price
                  compareAtPrice
                  inventoryQuantity
                  availableForSale
                  inventoryPolicy
                  selectedOptions { name value }
                  inventoryItem { id tracked }
                }
              }
            }
          }
        }
      }
    }
  `;

  while (true) {
    const data = await shopifyGraphQL(query, { cursor });
    for (const edge of data.products.edges) {
      const node = edge.node;
      node.collectionNodes = (node.collections?.edges || []).map((e) => e.node);
      node.variantNodes = (node.variants?.edges || []).map((e) => e.node);
      products.push(node);
    }
    if (!data.products.pageInfo.hasNextPage) break;
    cursor = data.products.pageInfo.endCursor;
    await sleep(80);
  }
  return products;
}

async function fetchAllCollections() {
  const collections = [];
  let cursor = null;
  const query = `
    query FetchCollections($cursor: String) {
      collections(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            id
            title
            handle
            sortOrder
            templateSuffix
            descriptionHtml
            image { url altText }
            productsCount { count }
            ruleSet {
              appliedDisjunctively
              rules { column relation condition }
            }
            resourcePublicationsV2(first: 15) {
              edges {
                node {
                  isPublished
                  publication { id name }
                }
              }
            }
          }
        }
      }
    }
  `;
  while (true) {
    const data = await shopifyGraphQL(query, { cursor });
    for (const edge of data.collections.edges) collections.push(edge.node);
    if (!data.collections.pageInfo.hasNextPage) break;
    cursor = data.collections.pageInfo.endCursor;
    await sleep(80);
  }
  return collections;
}

async function fetchCollectionMemberIds(collectionId) {
  const ids = [];
  let cursor = null;
  const query = `
    query ColProducts($id: ID!, $cursor: String) {
      collection(id: $id) {
        products(first: 250, after: $cursor) {
          pageInfo { hasNextPage endCursor }
          edges { node { id tags } }
        }
      }
    }
  `;
  while (true) {
    const data = await shopifyGraphQL(query, { id: collectionId, cursor });
    const conn = data.collection?.products;
    if (!conn) break;
    for (const e of conn.edges) ids.push(e.node);
    if (!conn.pageInfo.hasNextPage) break;
    cursor = conn.pageInfo.endCursor;
  }
  return ids;
}

async function fetchPublications() {
  const data = await shopifyGraphQL(`{ publications(first: 20) { edges { node { id name } } } }`);
  return (data.publications?.edges || []).map((e) => e.node);
}

// ----------------------------------------------------------------------------
// Funciones puras de transformación y clasificación
// ----------------------------------------------------------------------------

const SPANISH_LOWER_WORDS = new Set(['de', 'del', 'en', 'con', 'sin', 'y', 'e', 'a', 'para', 'por']);
const UPPER_KEEP_TOKENS = new Set(['YG', 'BTS', 'S', 'M', 'L', 'XL', 'XXL', 'S/M', 'L/XL', 'I', 'II', 'III']);

const ACCENT_TYPO_MAP = new Map([
  ['pantalon', 'Pantalón'],
  ['pantalòn', 'Pantalón'],
  ['pantalón', 'Pantalón'],
  ['algodon', 'Algodón'],
  ['algodòn', 'Algodón'],
  ['algodón', 'Algodón'],
  ['cinturon', 'Cinturón'],
  ['cinturón', 'Cinturón'],
  ['basico', 'Básico'],
  ['basicos', 'Básicos'],
  ['básico', 'Básico'],
  ['básicos', 'Básicos'],
  ['rigido', 'Rígido'],
  ['rígido', 'Rígido'],
  ['licrado', 'Licrado'],
  ['sueter', 'Suéter'],
  ['suèter', 'Suéter'],
  ['suéter', 'Suéter'],
  ['barriel', 'Barrel'],
  ['straple', 'Strapless'],
  ['bralet', 'Bralette'],
  ['buso', 'Buzo'],
  ['pano', 'Paño'],
  ['paño', 'Paño'],
  ['monos', 'Moños'],
  ['moños', 'Moños'],
]);

function isRefCodeToken(token) {
  return (
    /^[A-Z]{1,4}[-#]\d+[A-Z0-9]*$/.test(token) ||
    /^[A-Z]{1,4}\d{2,8}[A-Z]?$/.test(token) ||
    /^PAU\d+[A-Z]?$/.test(token) ||
    /^AX-[A-Z]{2,5}$/.test(token)
  );
}

function formatWordToken(token, idx) {
  if (!token) return '';
  if (/^\([^)]+\)$/.test(token)) return token;
  if (isRefCodeToken(token) || UPPER_KEEP_TOKENS.has(token.toUpperCase())) {
    return isRefCodeToken(token) ? token : token.toUpperCase();
  }
  const lower = token.toLowerCase();
  if (ACCENT_TYPO_MAP.has(lower)) {
    return ACCENT_TYPO_MAP.get(lower);
  }
  if (idx > 0 && SPANISH_LOWER_WORDS.has(lower)) {
    return lower;
  }
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function cleanProductTitle(product) {
  const raw = String(product.title || '');
  let s = raw.replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!s) return raw;

  // Preservar referencias tipo "Axspen-6" -> "AX-6" antes de eliminar la palabra "Axspen"
  s = s.replace(/\baxspen-(\d+[a-z]?)\b/gi, (_, num) => `AX-${num.toUpperCase()}`);
  s = s.replace(/\bde\s+dama\b/gi, ' ');
  s = s.replace(/\bdama\b/gi, ' ');
  s = s.replace(/\b(axspen|axpen|axpsen)\b/gi, ' ');
  s = s.replace(/\bde\s+hombre\b/gi, 'Hombre');
  s = s.replace(/\bjeans\b/gi, 'Jean');

  // Normalizar códigos de referencia
  s = s.replace(/\bax-h-(\d+)\b/gi, (_, n) => `H-${n}`);
  s = s.replace(/\b(ax|ox|h|bdy|bdz|bls|brt|gy|blz|chl|cami|sa|tb|bzm|sfg|pau)-\s*(\d+[a-z]?)\b/gi, (_, pfx, num) => `${pfx.toUpperCase()}-${num.toUpperCase()}`);
  s = s.replace(/\b(ax|ox|bdy|bdz|bls|brt)\s+(\d+[a-z]?)\b/gi, (_, pfx, num) => `${pfx.toUpperCase()}-${num.toUpperCase()}`);
  s = s.replace(/\b(bdz)#(\d+)\b/gi, (_, pfx, num) => `${pfx.toUpperCase()}#${num}`);
  s = s.replace(/\bax-([a-z]{2,5})\b/gi, (_, suf) => `AX-${suf.toUpperCase()}`);
  s = s.replace(/\b(pau|bzm|sfg|zpk|cc|yd|pa|bz|bl|gy|crt|ax|ox|bdz|bdy|bls|brt|blz|chl)(\d+[a-z]?)\b/gi, (_, pfx, num) => `${pfx.toUpperCase()}${num.toUpperCase()}`);
  s = s.replace(/\b(b|c|ch)(\d{2,8}[a-z]?)\b/gi, (_, pfx, num) => `${pfx.toUpperCase()}${num.toUpperCase()}`);

  s = s.replace(/\s{2,}/g, ' ').trim();
  const tokens = s.split(' ').filter(Boolean);
  let out = tokens.map((tok, idx) => formatWordToken(tok, idx)).join(' ');

  // Si al quitar "Axspen" queda empezando por "Cargo ..." en un jean, anteponer "Jean"
  const catName = product.category?.fullName || '';
  const hasJeanHint =
    /jeans/i.test(catName) ||
    (product.tags || []).some((t) => /jean/i.test(t)) ||
    (product.collectionNodes || []).some((c) => /jean|cargo-jeans/i.test(c.handle));
  if (/^Cargo\b/i.test(out) && hasJeanHint && !/^Pantal[oó]n\b/i.test(out)) {
    out = `Jean ${out}`;
  }

  return out.replace(/\s{2,}/g, ' ').trim() || raw.trim();
}

const TAXONOMY = {
  JEANS: 'gid://shopify/TaxonomyCategory/aa-1-12-4',
  TROUSERS: 'gid://shopify/TaxonomyCategory/aa-1-12-11',
  CARGO_PANTS: 'gid://shopify/TaxonomyCategory/aa-1-12-2',
  PALAZZO_PANTS: 'gid://shopify/TaxonomyCategory/aa-1-12-13',
  LEGGINGS: 'gid://shopify/TaxonomyCategory/aa-1-12-8',
  BODYSUITS: 'gid://shopify/TaxonomyCategory/aa-1-13-2',
  BLOUSES: 'gid://shopify/TaxonomyCategory/aa-1-13-1',
  SHIRTS: 'gid://shopify/TaxonomyCategory/aa-1-13-7',
  TSHIRTS: 'gid://shopify/TaxonomyCategory/aa-1-13-8',
  POLOS: 'gid://shopify/TaxonomyCategory/aa-1-13-6',
  TANK_TOPS: 'gid://shopify/TaxonomyCategory/aa-1-13-9',
  SWEATERS: 'gid://shopify/TaxonomyCategory/aa-1-13-12',
  HOODIES: 'gid://shopify/TaxonomyCategory/aa-1-13-13',
  CARDIGANS: 'gid://shopify/TaxonomyCategory/aa-1-13-3',
  SWEATSHIRTS: 'gid://shopify/TaxonomyCategory/aa-1-13-14',
  COATS_JACKETS: 'gid://shopify/TaxonomyCategory/aa-1-10-2',
  BOMBER_JACKETS: 'gid://shopify/TaxonomyCategory/aa-1-10-2-2',
  SPORT_JACKETS: 'gid://shopify/TaxonomyCategory/aa-1-10-2-11',
  VESTS: 'gid://shopify/TaxonomyCategory/aa-1-10-6',
  SKIRTS: 'gid://shopify/TaxonomyCategory/aa-1-15',
  BERMUDAS: 'gid://shopify/TaxonomyCategory/aa-1-14-1',
  DENIM_SHORTS: 'gid://shopify/TaxonomyCategory/aa-1-14-5',
  OUTFIT_SETS: 'gid://shopify/TaxonomyCategory/aa-1-11',
  ONE_PIECES: 'gid://shopify/TaxonomyCategory/aa-1-9',
  BRAS: 'gid://shopify/TaxonomyCategory/aa-1-6-3',
  CORSETS: 'gid://shopify/TaxonomyCategory/aa-1-6-15',
};

const GENERIC_OR_WRONG_CATEGORY_IDS = new Set([
  '',
  'gid://shopify/TaxonomyCategory/na',
  'gid://shopify/TaxonomyCategory/aa',
  'gid://shopify/TaxonomyCategory/aa-1',
  'gid://shopify/TaxonomyCategory/aa-1-12',
  'gid://shopify/TaxonomyCategory/aa-1-13',
  'gid://shopify/TaxonomyCategory/aa-1-6',
  'gid://shopify/TaxonomyCategory/aa-1-7-4-2',
  'gid://shopify/TaxonomyCategory/aa-1-7-4-4',
  'gid://shopify/TaxonomyCategory/aa-1-25-1-2',
  'gid://shopify/TaxonomyCategory/aa-1-25-4-17-2',
  'gid://shopify/TaxonomyCategory/bi-24-9',
  'gid://shopify/TaxonomyCategory/ae-2-2-10-1-15',
]);

function classifyProduct(product) {
  const title = cleanProductTitle(product);
  const rawTitle = String(product.title || '');
  const tagSetLower = new Set((product.tags || []).map((t) => t.trim().toLowerCase()));
  const colHandles = new Set((product.collectionNodes || []).map((c) => c.handle));
  const curCatId = product.category?.id || '';

  const isHombre =
    tagSetLower.has('hombre') ||
    tagSetLower.has('jean hombre') ||
    tagSetLower.has('jeans hombre') ||
    colHandles.has('hombre') ||
    colHandles.has('jeans-hombre') ||
    colHandles.has('buzos-hombre') ||
    colHandles.has('chaquetas-hombre') ||
    colHandles.has('pantalon-hombre') ||
    /\b(hombre|masculino|h-\d{2,4}|bzm[- ]?\d+|cami-\d+|sa-\d+)\b/i.test(rawTitle);
  const gender = isHombre ? 'Hombre' : 'Mujer';

  let productType = '';
  let categoryGid = '';

  if (/\boverol\b/i.test(title) || colHandles.has('overol')) {
    productType = 'Overoles';
    categoryGid = TAXONOMY.ONE_PIECES;
  } else if (/\b(conjunto|set)\b/i.test(title) || colHandles.has('conjuntos')) {
    productType = 'Conjuntos';
    categoryGid = TAXONOMY.OUTFIT_SETS;
  } else if (/\b(body|bdy)\b/i.test(title) || colHandles.has('body')) {
    productType = 'Bodys';
    categoryGid = TAXONOMY.BODYSUITS;
  } else if (/\bfalda\b/i.test(title) || colHandles.has('faldas')) {
    productType = 'Faldas';
    categoryGid = TAXONOMY.SKIRTS;
  } else if (/\b(short|shorts|bermuda)\b/i.test(title) || colHandles.has('shorts') || colHandles.has('bermuda-dama')) {
    productType = 'Shorts';
    categoryGid = /bermuda/i.test(title) || colHandles.has('bermuda-dama') ? TAXONOMY.BERMUDAS : TAXONOMY.DENIM_SHORTS;
  } else if (/\bchaleco\b/i.test(title) || colHandles.has('chalecos')) {
    productType = 'Chalecos';
    categoryGid = TAXONOMY.VESTS;
  } else if (/\b(blazer|traje)\b/i.test(title) || colHandles.has('trajes-blazer')) {
    productType = 'Blazers';
    categoryGid = TAXONOMY.SPORT_JACKETS;
  } else if (/\b(chaqueta|cazadora|bomber|poncho|gabardina)\b/i.test(title)) {
    productType = 'Chaquetas';
    if (curCatId === TAXONOMY.BOMBER_JACKETS || curCatId === 'gid://shopify/TaxonomyCategory/aa-1-25-4-17-2' || /bomber/i.test(title)) {
      categoryGid = TAXONOMY.BOMBER_JACKETS;
    } else if (curCatId.startsWith('gid://shopify/TaxonomyCategory/aa-1-10-2')) {
      categoryGid = curCatId;
    } else {
      categoryGid = TAXONOMY.COATS_JACKETS;
    }
  } else if (/\b(buzo|saco|sweater|su[eé]ter|hoodie|cardigan)\b/i.test(title) || colHandles.has('sacos-y-buzos') || colHandles.has('buzos-hombre')) {
    productType = 'Buzos y Sacos';
    if (/\bhoodie\b/i.test(title)) {
      categoryGid = TAXONOMY.HOODIES;
    } else if ([TAXONOMY.HOODIES, TAXONOMY.CARDIGANS, TAXONOMY.SWEATSHIRTS].includes(curCatId)) {
      categoryGid = curCatId;
    } else {
      categoryGid = TAXONOMY.SWEATERS;
    }
  } else if (/\b(top|bralette|strapless|corset)\b/i.test(title) || colHandles.has('tops-y-bralette')) {
    productType = 'Tops y Bralettes';
    if (/bralet/i.test(title)) categoryGid = TAXONOMY.BRAS;
    else if (/corset/i.test(title)) categoryGid = TAXONOMY.CORSETS;
    else categoryGid = TAXONOMY.TANK_TOPS;
  } else if (/\b(camiseta|polo)\b/i.test(title)) {
    productType = 'Camisetas';
    categoryGid = /\bpolo\b/i.test(title) ? TAXONOMY.POLOS : TAXONOMY.TSHIRTS;
  } else if (/\b(blusa|camisa)\b/i.test(title) || colHandles.has('blusas-y-camisas')) {
    productType = gender === 'Hombre' ? 'Camisas' : 'Blusas y Camisas';
    categoryGid = /\bcamisa\b/i.test(title) ? TAXONOMY.SHIRTS : TAXONOMY.BLOUSES;
  } else if (/\bleggin/i.test(title)) {
    productType = 'Pantalones';
    categoryGid = TAXONOMY.LEGGINGS;
  } else if (
    /\b(jean|wide\s*leg|mom\s*fit|skinny|flare|baggy|balloon|barrel)\b/i.test(title) &&
    !/\b(drill|pana|efecto piel|palazzo)\b/i.test(title)
  ) {
    productType = 'Jeans';
    categoryGid = TAXONOMY.JEANS;
  } else if (/\bpantal[oó]n\b/i.test(title) || /\b(drill|pana|efecto piel|palazzo)\b/i.test(title)) {
    productType = 'Pantalones';
    if (/cargo/i.test(title)) categoryGid = TAXONOMY.CARGO_PANTS;
    else if (/palazzo/i.test(title)) categoryGid = TAXONOMY.PALAZZO_PANTS;
    else categoryGid = TAXONOMY.TROUSERS;
  } else if (curCatId === TAXONOMY.JEANS || curCatId === 'gid://shopify/TaxonomyCategory/aa-1-7-4-4') {
    productType = 'Jeans';
    categoryGid = TAXONOMY.JEANS;
  } else if (/\bcargo\b/i.test(title)) {
    productType = 'Jeans';
    categoryGid = TAXONOMY.JEANS;
  } else {
    productType = 'Otros';
    categoryGid = curCatId || TAXONOMY.JEANS;
  }

  // Solo actualizar categoría si está vacía, sin categorizar, en rama incorrecta o genérica
  const needsCategoryUpdate =
    !curCatId ||
    GENERIC_OR_WRONG_CATEGORY_IDS.has(curCatId) ||
    (productType === 'Jeans' && curCatId !== TAXONOMY.JEANS) ||
    (productType === 'Bodys' && curCatId !== TAXONOMY.BODYSUITS);

  return {
    title,
    gender,
    productType,
    categoryGid,
    needsCategoryUpdate: needsCategoryUpdate && Boolean(categoryGid) && curCatId !== categoryGid,
  };
}

const JUNK_TAGS_LOWER = new Set([
  'woo_import_4',
  'nada-hidden',
  'jeans últimas unidades $50.000',
  'moda',
  'tendencia femenina',
  'sabor',
  'hot sale',
]);

const TAG_RENAME_MAP = new Map([
  ['nueva coleccion', 'Nueva Colección'],
  ['jean hombre', 'Jeans Hombre'],
  ['wide leg', 'Wide Leg Jeans'],
  ['jean apliques', 'Jean Apliques'],
  ['baggy', 'Baggy'],
  ['jean basicos', 'Jeans Básicos'],
  ['trajes/blazer', 'Trajes y Blazer'],
  ['rebajas', 'Rebajas'],
  ['overol', 'Overol'],
  ['blusas y camisas', 'Blusas y Camisas'],
  ['chaquetas mujer', 'Chaquetas Mujer'],
  ['buzos hombre', 'Buzos Hombre'],
  ['bermuda dama', 'Bermuda'],
]);

function computeNormalizedTags(product, classification) {
  const cls = classification || classifyProduct(product);
  const title = cls.title;
  const colHandles = new Set((product.collectionNodes || []).map((c) => c.handle));
  const rawTags = product.tags || [];

  const resultMap = new Map(); // lower -> canonical
  const addTag = (tag) => {
    if (!tag) return;
    const trimmed = tag.trim();
    if (!trimmed) return;
    const low = trimmed.toLowerCase();
    if (!resultMap.has(low)) resultMap.set(low, trimmed);
  };

  for (const raw of rawTags) {
    const t = raw.trim();
    const low = t.toLowerCase();
    if (!t || JUNK_TAGS_LOWER.has(low)) continue;
    if (/^nueva\s+colecci.*n$/i.test(t)) {
      addTag('Nueva Colección');
      continue;
    }
    if (low === 'brillos') {
      addTag(cls.productType === 'Jeans' ? 'Jean Apliques' : 'Brillos');
      continue;
    }
    if (low === 'cargo') {
      addTag(cls.productType === 'Jeans' || colHandles.has('cargo-jeans') ? 'Cargo Jeans' : 'Cargo');
      continue;
    }
    if (low === 'mujer' || low === 'hombre') continue; // se asigna el género canónico debajo
    if (TAG_RENAME_MAP.has(low)) {
      addTag(TAG_RENAME_MAP.get(low));
    } else {
      addTag(t);
    }
  }

  // Género y categoría base
  addTag(cls.gender);
  if (cls.productType === 'Jeans') {
    addTag(cls.gender === 'Hombre' ? 'Jeans Hombre' : 'Jeans Mujer');
  }

  // Siluetas / Fits
  if (/wide\s*leg/i.test(title) || resultMap.has('wide leg jeans')) addTag('Wide Leg Jeans');
  if (/\bskinny\b/i.test(title) || colHandles.has('skinny-jeans')) addTag('Skinny Jeans');
  if (/\bmom\b/i.test(title) || colHandles.has('mom-fit')) addTag('Mom Fit');
  if (/\b(flare|campana)\b/i.test(title) || colHandles.has('flare')) addTag('Flare');
  if (/\bbaggy\b/i.test(title) || colHandles.has('jean-mujer-baggy')) addTag('Baggy');
  if (/\bcargo\b/i.test(title) || colHandles.has('cargo-jeans')) addTag('Cargo Jeans');
  if (/\bstraight\b/i.test(title) || colHandles.has('jean-straight-fit')) addTag('Straight Fit');
  if (/\b(balloon|barrel)\b/i.test(title) || colHandles.has('jean-balloon-1') || colHandles.has('jean-balloon')) addTag('Jean Balloon');
  if (/push\s*up/i.test(title)) addTag('Push Up');

  // Tela
  if (/\br[ií]gido\b/i.test(title)) addTag('Rígido');
  if (/\blicrado\b/i.test(title)) addTag('Licrado');

  // Tags de colecciones (garantiza que ninguna Smart Collection pierda miembros actuales)
  if (colHandles.has('jeans-basicos') || (cls.productType === 'Jeans' && /\bb[aá]sico\b/i.test(title))) {
    addTag('Jeans Básicos');
  }
  if (colHandles.has('sabor-a-casa') || (cls.productType === 'Jeans' && /\bpremium\b/i.test(title))) {
    addTag('Jeans Premium');
  }
  if (
    colHandles.has('jean-apliques') ||
    (cls.productType === 'Jeans' && /(brillo|aplique|pedrer|perla|strass|tache)/i.test(title))
  ) {
    addTag('Jean Apliques');
  }

  if (cls.productType === 'Bodys' || colHandles.has('body')) addTag('Body');
  if ((cls.gender === 'Mujer' && cls.productType === 'Buzos y Sacos') || colHandles.has('sacos-y-buzos')) addTag('Sacos y Buzos');
  if ((cls.gender === 'Hombre' && cls.productType === 'Buzos y Sacos') || colHandles.has('buzos-hombre')) addTag('Buzos Hombre');
  if ((cls.gender === 'Mujer' && cls.productType === 'Chaquetas') || colHandles.has('chaquetas-mujer')) addTag('Chaquetas Mujer');
  if ((cls.productType === 'Chaquetas' && /\bdenim\b/i.test(title)) || colHandles.has('chaquetas-denim')) addTag('Chaquetas Denim');
  if ((cls.gender === 'Hombre' && cls.productType === 'Chaquetas') || colHandles.has('chaquetas-hombre')) addTag('Chaquetas Hombre');
  if ((cls.gender === 'Mujer' && cls.productType === 'Blusas y Camisas') || colHandles.has('blusas-y-camisas')) addTag('Blusas y Camisas');
  if (cls.productType === 'Camisetas' || (cls.gender === 'Hombre' && cls.productType === 'Camisas') || colHandles.has('camisas-y-camisetas')) {
    addTag('Camisas y Camisetas');
  }
  if (cls.productType === 'Tops y Bralettes' || colHandles.has('tops-y-bralette')) addTag('Tops y Bralette');
  if (cls.productType === 'Chalecos' || colHandles.has('chalecos')) addTag('Chalecos');
  if (cls.productType === 'Faldas' || colHandles.has('faldas')) addTag('Faldas');
  if ((cls.gender === 'Mujer' && cls.productType === 'Pantalones') || colHandles.has('pantalones-y-leggins')) addTag('Pantalones y Leggins');
  if ((cls.gender === 'Hombre' && cls.productType === 'Pantalones') || colHandles.has('pantalon-hombre')) addTag('Pantalón Hombre');
  if (cls.productType === 'Conjuntos' || colHandles.has('conjuntos')) addTag('Conjuntos');
  if (cls.productType === 'Blazers' || colHandles.has('trajes-blazer')) addTag('Trajes y Blazer');
  if (cls.productType === 'Overoles' || colHandles.has('overol')) addTag('Overol');
  if (cls.productType === 'Shorts' || colHandles.has('shorts') || colHandles.has('bermuda-dama')) {
    addTag('Shorts');
    if (colHandles.has('bermuda-dama') || /\bbermuda\b/i.test(title)) addTag('Bermuda');
  }
  if (colHandles.has('ultimas-unidades')) addTag('Últimas Unidades');
  if (colHandles.has('rebajas')) addTag('Rebajas');
  if (colHandles.has('black-axspen')) addTag('Black Axspen');
  if (colHandles.has('total-look')) addTag('Total Look');

  const nextTags = [...resultMap.values()];
  const prevSorted = [...new Set(rawTags.map((t) => t.trim()).filter(Boolean))].sort().join('|');
  const nextSorted = [...nextTags].sort().join('|');
  return { tags: nextTags, changed: prevSorted !== nextSorted };
}

function slugifyHandle(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

function extractRefDigits(str) {
  const m = String(str || '').match(/\b(?:axspen|ax|h|ox|bdy|bdz|bls|brt|blz|b)-?(\d{1,5})\b/i);
  return m ? m[1] : null;
}

function isDuplicateNumericHandleSuffix(handleLow) {
  // Solo sufijos cortos (-1, -2, -3) que NO forman parte de un código de referencia (ej. cartier-02, sa-10, ax-6)
  if (!/-[1-9]$/.test(handleLow)) return false;
  return !/-(?:axspen|ax|h|ox|b|c|sa|tb|pau|conjun|conj|cartier|bzm|cami|chl|blz|bdz|bdy|bls|brt)-[1-9]$/.test(handleLow);
}

function planProductHandleUpdate(product, usedHandles) {
  const current = String(product.handle || '').trim();
  const cleanTitle = cleanProductTitle(product);
  const titleLow = cleanTitle.toLowerCase();
  const handleLow = current.toLowerCase();

  const hasCopy = /(?:^|-)copia(?:-\d+)?$|(?:^|-)copy(?:-\d+)?$|-copia-/i.test(handleLow);
  const titleRef = extractRefDigits(cleanTitle);
  const handleRef = extractRefDigits(current);
  const refMismatch = Boolean(titleRef && handleRef && titleRef !== handleRef);
  const fabricMismatch =
    (titleLow.includes('licrado') && handleLow.includes('rigido')) ||
    ((titleLow.includes('rígido') || titleLow.includes('rigido')) && handleLow.includes('licrado'));
  const wrongGarmentSlug =
    /\bset\b/i.test(cleanTitle) && /cazadora/i.test(handleLow);
  const endsWithNumericDup = isDuplicateNumericHandleSuffix(handleLow);

  const baseSlug = slugifyHandle(cleanTitle);
  if (!baseSlug) return null;

  if (!hasCopy && !refMismatch && !fabricMismatch && !wrongGarmentSlug) {
    if (endsWithNumericDup && !usedHandles.has(baseSlug)) {
      usedHandles.delete(current);
      usedHandles.add(baseSlug);
      return { from: current, to: baseSlug, reason: 'clean-numeric-suffix' };
    }
    return null;
  }

  let candidate = baseSlug;
  if (candidate === current) return null;
  if (usedHandles.has(candidate)) {
    let n = 2;
    while (usedHandles.has(`${baseSlug}-${n}`)) n++;
    candidate = `${baseSlug}-${n}`;
  }
  if (candidate === current) return null;

  usedHandles.delete(current);
  usedHandles.add(candidate);
  const reasons = [
    hasCopy && 'copia',
    refMismatch && `ref(${handleRef}->${titleRef})`,
    fabricMismatch && 'tela',
    wrongGarmentSlug && 'prenda',
  ]
    .filter(Boolean)
    .join('+');
  return { from: current, to: candidate, reason: reasons };
}

function extractSkuBase(product) {
  const title = cleanProductTitle(product);
  const m = title.match(/\b([A-Z]{1,4}-\d{1,6}[A-Z]?|[A-Z]{1,4}\d{2,8}[A-Z]?|AX-[A-Z]{2,5})\b/);
  if (m) return m[1];
  return `AXP-${String(product.legacyResourceId || product.id).slice(-5)}`;
}

function slugSkuPart(val) {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, 8);
}

function planProductVariantUpdates(products, { fixPrices, fixSkus }) {
  const skuFreq = new Map();
  const usedSkus = new Set();

  for (const p of products) {
    for (const v of p.variantNodes) {
      const s = (v.sku || '').trim();
      if (!s) continue;
      const up = s.toUpperCase();
      skuFreq.set(up, (skuFreq.get(up) || 0) + 1);
      usedSkus.add(up);
    }
  }

  const priceChanges = [];
  const skuChanges = [];
  const byProductId = new Map();

  const ensureEntry = (p, v) => {
    if (!byProductId.has(p.id)) byProductId.set(p.id, { product: p, variants: new Map() });
    const pMap = byProductId.get(p.id).variants;
    if (!pMap.has(v.id)) pMap.set(v.id, { id: v.id });
    return pMap.get(v.id);
  };

  for (const p of products) {
    const baseSku = extractSkuBase(p);
    for (const v of p.variantNodes) {
      if (fixPrices) {
        const priceNum = Number(v.price);
        const caNum = v.compareAtPrice !== null && v.compareAtPrice !== '' ? Number(v.compareAtPrice) : null;
        const isAx2274Typo = /AX-?2274/i.test(p.title) && priceNum === 800000;

        if (isAx2274Typo) {
          const inp = ensureEntry(p, v);
          inp.price = '100000.00';
          inp.compareAtPrice = null;
          priceChanges.push({
            productId: p.id,
            title: p.title,
            variantId: v.id,
            variantTitle: v.title,
            fromPrice: v.price,
            toPrice: '100000.00',
            fromCompareAt: v.compareAtPrice,
            toCompareAt: null,
          });
        } else if (caNum !== null && caNum <= priceNum) {
          const inp = ensureEntry(p, v);
          inp.compareAtPrice = null;
          priceChanges.push({
            productId: p.id,
            title: p.title,
            variantId: v.id,
            variantTitle: v.title,
            fromPrice: v.price,
            toPrice: v.price,
            fromCompareAt: v.compareAtPrice,
            toCompareAt: null,
          });
        }
      }

      if (fixSkus) {
        const curSku = (v.sku || '').trim();
        const isMissing = !curSku;
        const isDuplicate = curSku && (skuFreq.get(curSku.toUpperCase()) || 0) > 1;
        if (isMissing || isDuplicate) {
          const optParts = (v.selectedOptions || [])
            .filter((o) => o.value && o.value !== 'Default Title' && !(o.name === '14' && o.value === '100000'))
            .map((o) => slugSkuPart(o.value))
            .filter(Boolean);
          const candidateBase = optParts.length ? `${baseSku}-${optParts.join('-')}` : baseSku;
          let candidate = candidateBase;
          let suffix = 2;
          while (usedSkus.has(candidate.toUpperCase())) {
            candidate = `${candidateBase}-${suffix++}`;
          }
          usedSkus.add(candidate.toUpperCase());
          const inp = ensureEntry(p, v);
          inp.inventoryItem = { sku: candidate };
          skuChanges.push({
            productId: p.id,
            title: p.title,
            variantId: v.id,
            variantTitle: v.title,
            fromSku: curSku || '(vacío)',
            toSku: candidate,
            reason: isMissing ? 'vacío' : 'duplicado',
          });
        }
      }
    }
  }

  return { priceChanges, skuChanges, byProductId };
}

function getValidProductTemplateSuffixes() {
  const tplDir = path.join(THEME_ROOT, 'templates');
  const valid = new Set();
  if (!fs.existsSync(tplDir)) return valid;
  for (const file of fs.readdirSync(tplDir)) {
    const m = file.match(/^product\.([^.]+)\.json$/);
    if (!m) continue;
    const suf = m[1];
    if (['gem-backup-default', 'gp-template-bk-default', 'context'].includes(suf)) continue;
    valid.add(suf);
  }
  return valid;
}

function computeAvailableTallas(product) {
  const opt = (product.options || []).find((o) => /^(selecciona la talla|talla|tallas|unica)$/i.test(o.name));
  if (!opt) return null;
  const inStock = new Set();
  for (const v of product.variantNodes) {
    if (!v.availableForSale) continue;
    const sel = (v.selectedOptions || []).find((o) => o.name === opt.name);
    if (sel && sel.value) inStock.add(sel.value.trim());
  }
  return opt.values.map((x) => x.trim()).filter((v) => inStock.has(v));
}

// ----------------------------------------------------------------------------
// Especificación de Smart Collections y Enlaces del Tema
// ----------------------------------------------------------------------------

const NEW_SMART_COLLECTIONS = [
  {
    handle: 'wide-leg',
    title: 'Wide Leg Jeans',
    sortOrder: 'BEST_SELLING',
    ruleSet: {
      appliedDisjunctively: false,
      rules: [
        { column: 'TAG', relation: 'EQUALS', condition: 'Wide Leg Jeans' },
        { column: 'TAG', relation: 'EQUALS', condition: 'Mujer' },
      ],
    },
  },
  {
    handle: 'jeans-mujer',
    title: 'Jeans Mujer',
    sortOrder: 'BEST_SELLING',
    ruleSet: {
      appliedDisjunctively: false,
      rules: [{ column: 'TAG', relation: 'EQUALS', condition: 'Jeans Mujer' }],
    },
  },
  {
    handle: 'jeans',
    title: 'Jeans',
    sortOrder: 'BEST_SELLING',
    ruleSet: {
      appliedDisjunctively: false,
      rules: [{ column: 'PRODUCT_CATEGORY_ID', relation: 'EQUALS', condition: TAXONOMY.JEANS }],
    },
  },
  {
    handle: 'nueva-coleccion',
    title: 'Nueva Colección',
    sortOrder: 'CREATED_DESC',
    ruleSet: {
      appliedDisjunctively: false,
      rules: [{ column: 'TAG', relation: 'EQUALS', condition: 'Nueva Colección' }],
    },
  },
];

const SMART_RULE_UPDATES = {
  'jean-mujer-baggy': {
    title: 'Baggy Jeans',
    ruleSet: {
      appliedDisjunctively: false,
      rules: [
        { column: 'TAG', relation: 'EQUALS', condition: 'Baggy' },
        { column: 'TAG', relation: 'EQUALS', condition: 'Mujer' },
      ],
    },
  },
  'jean-straight-fit': {
    title: 'Jean Straight Fit',
    ruleSet: {
      appliedDisjunctively: true,
      rules: [
        { column: 'TAG', relation: 'EQUALS', condition: 'Straight Fit' },
        { column: 'TITLE', relation: 'CONTAINS', condition: 'Straight' },
      ],
    },
  },
};

const MANUAL_TO_SMART_SPECS = {
  'jeans-basicos': { title: 'Jeans Básicos', tag: 'Jeans Básicos' },
  'sabor-a-casa': { title: 'JEANS PREMIUM', tag: 'Jeans Premium' },
  'jeans-hombre': { title: 'Jeans Hombre', tag: 'Jeans Hombre' },
  'sacos-y-buzos': { title: 'Sacos y Buzos', tag: 'Sacos y Buzos' },
  'chaquetas-mujer': { title: 'Chaquetas Mujer', tag: 'Chaquetas Mujer' },
  'chaquetas-denim': { title: 'Chaquetas Denim', tag: 'Chaquetas Denim' },
  'chaquetas-hombre': { title: 'Chaquetas Hombre', tag: 'Chaquetas Hombre' },
  'buzos-hombre': { title: 'Buzos Hombre', tag: 'Buzos Hombre' },
  'tops-y-bralette': { title: 'Tops y Bralette', tag: 'Tops y Bralette' },
  'camisas-y-camisetas': { title: 'Camisas y Camisetas', tag: 'Camisas y Camisetas' },
  'pantalones-y-leggins': { title: 'Pantalones y Leggins', tag: 'Pantalones y Leggins' },
  'pantalon-hombre': { title: 'Pantalón Hombre', tag: 'Pantalón Hombre' },
  conjuntos: { title: 'Conjuntos', tag: 'Conjuntos' },
  'trajes-blazer': { title: 'Trajes y Blazer', tag: 'Trajes y Blazer' },
  'ultimas-unidades': { title: 'ULTIMAS UNIDADES', tag: 'Últimas Unidades' },
  rebajas: { title: 'REBAJAS', tag: 'Rebajas' },
  'black-axspen': { title: 'Black Axspen', tag: 'Black Axspen' },
  'bermuda-dama': { title: 'Bermudas', tag: 'Bermuda' },
  'total-look': { title: 'TOTAL LOOK', tag: 'Total Look' },
};

const COLLECTION_HANDLE_FIXES = {
  'jean-day-130k-copia': 'jean-day-150k',
  'jean-balloon-1': 'jean-balloon',
};

const THEME_LINK_PATCHES = [
  {
    file: path.join(THEME_ROOT, 'templates', 'index.json'),
    replacements: [
      ['shopify://collections/blusas', 'shopify://collections/blusas-y-camisas'],
      ['shopify://collections/buzos-mujer', 'shopify://collections/sacos-y-buzos'],
      ['shopify://collections/blazers', 'shopify://collections/trajes-blazer'],
    ],
  },
  {
    file: path.join(THEME_ROOT, 'templates', 'index.context.co.json'),
    replacements: [
      ['shopify://collections/nueva-coleccion-1', 'shopify://collections/nueva-coleccion'],
    ],
  },
];

// ----------------------------------------------------------------------------
// Ejecutores de módulos
// ----------------------------------------------------------------------------

function makeStat(flag, label) {
  return {
    flag,
    label,
    status: 'NoChanges',
    plannedCount: 0,
    successCount: 0,
    failedCount: 0,
    skippedCount: 0,
    sample: '',
    errors: [],
    diffs: [],
  };
}

function finalizeStat(stat, apply) {
  if (stat.status === 'Failed') return stat;
  if (!apply) {
    stat.status = stat.plannedCount > 0 ? 'Pending (Dry-Run)' : 'NoChanges';
    return stat;
  }
  if (stat.plannedCount === 0 && stat.failedCount === 0) {
    stat.status = 'NoChanges';
  } else if (stat.failedCount === 0) {
    stat.status = 'Completed';
  } else if (stat.successCount > 0) {
    stat.status = 'PartiallyCompleted';
  } else {
    stat.status = 'Failed';
  }
  return stat;
}

async function runOptionsModule({ products, allProducts, apply, limit }) {
  const stat = makeStat('--options', 'Opciones y Tallas Linked');

  // Mapa de referencia de valores linkeados a shopify.size usando todo el catálogo
  let linkedMetafieldRef = null;
  const sizeValueMap = new Map();
  for (const p of allProducts) {
    const opt = (p.options || []).find((o) => o.name === 'Talla' && o.linkedMetafield);
    if (!opt) continue;
    if (!linkedMetafieldRef) linkedMetafieldRef = opt.linkedMetafield;
    for (const v of opt.optionValues || []) {
      if (v.linkedMetafieldValue && !sizeValueMap.has(v.name.trim())) {
        sizeValueMap.set(v.name.trim(), v.linkedMetafieldValue);
      }
    }
  }

  const tasks = [];
  for (const p of products) {
    const opts = p.options || [];
    const hasSizeOpt = opts.some((o) => /^(selecciona la talla|talla|tallas|unica)$/i.test(o.name));

    // 1. Eliminar opción corrupta (ej. Ax-3013: "14" = "100000")
    if (opts.length > 1 && hasSizeOpt) {
      for (const o of opts) {
        if (o.values.length === 1 && (o.name === '14' || o.values[0] === '100000')) {
          tasks.push({ kind: 'deleteOption', product: p, option: o });
        }
      }
    }

    // 2. Renombrar opciones no estándar y/o vincular Talla a shopify.size
    for (const o of opts) {
      if (o.name === 'Prenda y talla') {
        stat.skippedCount++;
        continue;
      }
      const isSize = /^(selecciona la talla|talla|tallas|unica)$/i.test(o.name);
      const isColor = /^(colores disponibles|color|colores)$/i.test(o.name);

      if (isColor && o.name !== 'Color') {
        tasks.push({ kind: 'updateOption', product: p, option: o, targetName: 'Color', valuesToUpdate: [] });
        continue;
      }

      if (isSize) {
        const needsRename = o.name !== 'Talla';
        const needsLink = !o.linkedMetafield && Boolean(linkedMetafieldRef);
        let canLink = false;
        const valuesToUpdate = [];

        if (needsLink) {
          const missing = [];
          for (const ov of o.optionValues || []) {
            const key = ov.name.trim();
            const gid = sizeValueMap.get(key) || sizeValueMap.get(key.toUpperCase());
            if (gid) valuesToUpdate.push({ id: ov.id, linkedMetafieldValue: gid });
            else missing.push(ov.name);
          }
          if (missing.length === 0 && valuesToUpdate.length > 0) {
            canLink = true;
          } else {
            stat.skippedCount++;
            // Si no se puede linkear por valores como "s/m", al menos normalizar mayúsculas
            for (const ov of o.optionValues || []) {
              if (/^(s\/m|l\/xl)$/i.test(ov.name.trim()) && ov.name.trim() !== ov.name.trim().toUpperCase()) {
                valuesToUpdate.push({ id: ov.id, name: ov.name.trim().toUpperCase() });
              }
            }
          }
        }

        if (needsRename || canLink || valuesToUpdate.length > 0) {
          tasks.push({
            kind: 'updateOption',
            product: p,
            option: o,
            targetName: needsRename ? 'Talla' : undefined,
            linkedMetafield: canLink ? linkedMetafieldRef : undefined,
            valuesToUpdate: canLink || !needsLink ? valuesToUpdate : valuesToUpdate.filter((u) => u.name),
          });
        }
      }
    }
  }

  const sliced = tasks.slice(0, limit);
  stat.plannedCount = sliced.length;
  if (sliced.length) {
    const first = sliced[0];
    stat.sample =
      first.kind === 'deleteOption'
        ? `Eliminar opción "${first.option.name}" en ${first.product.handle}`
        : `"${first.option.name}" -> "${first.targetName || first.option.name}" (${first.product.handle})`;
  }
  stat.diffs = sliced.map((t) => ({
    productId: t.product.id,
    handle: t.product.handle,
    kind: t.kind,
    option: t.option.name,
    to: t.targetName || (t.linkedMetafield ? 'linked:shopify.size' : 'delete'),
  }));

  if (!apply) return finalizeStat(stat, false);

  for (const t of sliced) {
    try {
      if (t.kind === 'deleteOption') {
        const d = await shopifyGraphQL(
          `mutation($pid: ID!, $opts: [ID!]!) {
            productOptionsDelete(productId: $pid, options: $opts, strategy: NON_DESTRUCTIVE) {
              userErrors { field message code }
            }
          }`,
          { pid: t.product.id, opts: [t.option.id] }
        );
        const ue = d.productOptionsDelete?.userErrors || [];
        if (ue.length) {
          stat.failedCount++;
          stat.errors.push({ productId: t.product.id, handle: t.product.handle, error: ue });
        } else {
          stat.successCount++;
        }
      } else {
        const optInput = { id: t.option.id };
        if (t.targetName) optInput.name = t.targetName;
        if (t.linkedMetafield) optInput.linkedMetafield = t.linkedMetafield;
        const vars = { productId: t.product.id, option: optInput };
        if (t.valuesToUpdate && t.valuesToUpdate.length) vars.optionValuesToUpdate = t.valuesToUpdate;

        const d = await shopifyGraphQL(
          `mutation($productId: ID!, $option: OptionUpdateInput!, $optionValuesToUpdate: [OptionValueUpdateInput!]) {
            productOptionUpdate(productId: $productId, option: $option, optionValuesToUpdate: $optionValuesToUpdate) {
              userErrors { field message code }
            }
          }`,
          vars
        );
        const ue = d.productOptionUpdate?.userErrors || [];
        if (ue.length) {
          stat.failedCount++;
          stat.errors.push({ productId: t.product.id, handle: t.product.handle, error: ue });
        } else {
          stat.successCount++;
        }
      }
      await sleep(120);
    } catch (err) {
      stat.failedCount++;
      stat.errors.push({ productId: t.product.id, handle: t.product.handle, error: err.message });
    }
  }
  return finalizeStat(stat, true);
}

async function runBatchedProductUpdates({ products, allProducts, enabled, apply, limit }) {
  const stats = {};
  if (enabled.titles) stats.titles = makeStat('--titles', 'Títulos de Producto');
  if (enabled.vendors) stats.vendors = makeStat('--vendors', 'Vendor ("Axspen")');
  if (enabled.types) stats.types = makeStat('--types', 'Product Type y Categoría');
  if (enabled.tags) stats.tags = makeStat('--tags', 'Tags Normalizados');
  if (enabled.templates) stats.templates = makeStat('--templates', 'Templates de Producto');
  if (enabled.handles) stats.handles = makeStat('--handles', 'Handles (sin redirects)');

  const validSuffixes = enabled.templates ? getValidProductTemplateSuffixes() : new Set();
  const usedHandles = new Set(allProducts.map((p) => String(p.handle || '').trim()).filter(Boolean));
  const batchedInputs = [];

  for (const p of products) {
    const input = { id: p.id };
    let changed = false;
    const cls = enabled.types || enabled.tags ? classifyProduct(p) : null;

    if (enabled.titles) {
      const nextTitle = cleanProductTitle(p);
      if (nextTitle !== p.title && stats.titles.plannedCount < limit) {
        input.title = nextTitle;
        changed = true;
        stats.titles.plannedCount++;
        if (!stats.titles.sample) stats.titles.sample = `"${p.title}" -> "${nextTitle}"`;
        stats.titles.diffs.push({ id: p.id, from: p.title, to: nextTitle });
      }
    }

    if (enabled.vendors) {
      if (p.vendor !== 'Axspen' && stats.vendors.plannedCount < limit) {
        input.vendor = 'Axspen';
        changed = true;
        stats.vendors.plannedCount++;
        if (!stats.vendors.sample) stats.vendors.sample = `"${p.vendor}" -> "Axspen"`;
        stats.vendors.diffs.push({ id: p.id, title: p.title, from: p.vendor, to: 'Axspen' });
      }
    }

    if (enabled.types) {
      const needsType = p.productType !== cls.productType;
      if ((needsType || cls.needsCategoryUpdate) && stats.types.plannedCount < limit) {
        if (needsType) input.productType = cls.productType;
        if (cls.needsCategoryUpdate) input.category = cls.categoryGid;
        changed = true;
        stats.types.plannedCount++;
        if (!stats.types.sample) {
          stats.types.sample = `${p.title}: type "${p.productType || '(vacío)'}" -> "${cls.productType}"`;
        }
        stats.types.diffs.push({
          id: p.id,
          title: p.title,
          fromType: p.productType || '',
          toType: cls.productType,
          fromCategory: p.category?.fullName || '',
          toCategory: cls.needsCategoryUpdate ? cls.categoryGid : '(sin cambio)',
        });
      }
    }

    if (enabled.tags) {
      const { tags: nextTags, changed: tagsChanged } = computeNormalizedTags(p, cls);
      if (tagsChanged && stats.tags.plannedCount < limit) {
        input.tags = nextTags;
        changed = true;
        stats.tags.plannedCount++;
        if (!stats.tags.sample) stats.tags.sample = `${p.handle}: ${p.tags.length} -> ${nextTags.length} tags`;
        stats.tags.diffs.push({ id: p.id, handle: p.handle, from: p.tags, to: nextTags });
      }
    }

    if (enabled.templates) {
      const suf = String(p.templateSuffix || '').trim();
      if (suf && !validSuffixes.has(suf) && stats.templates.plannedCount < limit) {
        input.templateSuffix = '';
        changed = true;
        stats.templates.plannedCount++;
        if (!stats.templates.sample) stats.templates.sample = `"${suf}" -> "" (${p.handle})`;
        stats.templates.diffs.push({ id: p.id, handle: p.handle, from: suf, to: '' });
      }
    }

    if (enabled.handles) {
      const hDiff = planProductHandleUpdate(p, usedHandles);
      if (hDiff && stats.handles.plannedCount < limit) {
        input.handle = hDiff.to;
        input.redirectNewHandle = false;
        changed = true;
        stats.handles.plannedCount++;
        if (!stats.handles.sample) stats.handles.sample = `${hDiff.from} -> ${hDiff.to} (${hDiff.reason})`;
        stats.handles.diffs.push({ id: p.id, ...hDiff, redirectNewHandle: false });
      }
    }

    if (changed) batchedInputs.push({ product: p, input });
  }

  if (!apply) {
    Object.values(stats).forEach((s) => finalizeStat(s, false));
    return stats;
  }

  const mutation = `
    mutation UpdateProd($product: ProductUpdateInput!) {
      productUpdate(product: $product) {
        product { id handle title }
        userErrors { field message }
      }
    }
  `;

  for (const { product, input } of batchedInputs) {
    const affectedModules = [];
    if (input.title !== undefined) affectedModules.push(stats.titles);
    if (input.vendor !== undefined) affectedModules.push(stats.vendors);
    if (input.productType !== undefined || input.category !== undefined) affectedModules.push(stats.types);
    if (input.tags !== undefined) affectedModules.push(stats.tags);
    if (input.templateSuffix !== undefined) affectedModules.push(stats.templates);
    if (input.handle !== undefined) affectedModules.push(stats.handles);

    try {
      const d = await shopifyGraphQL(mutation, { product: input });
      const ue = d.productUpdate?.userErrors || [];
      if (ue.length) {
        for (const st of affectedModules) {
          st.failedCount++;
          st.errors.push({ id: product.id, handle: product.handle, error: ue });
        }
      } else {
        for (const st of affectedModules) st.successCount++;
      }
      await sleep(100);
    } catch (err) {
      for (const st of affectedModules) {
        st.failedCount++;
        st.errors.push({ id: product.id, handle: product.handle, error: err.message });
      }
    }
  }

  Object.values(stats).forEach((s) => finalizeStat(s, true));
  return stats;
}

async function runVariantModule({ products, allProducts, fixPrices, fixSkus, apply, limit }) {
  const priceStat = fixPrices ? makeStat('--prices', 'Precios y Compare-At') : null;
  const skuStat = fixSkus ? makeStat('--skus', 'SKUs Únicos por Variante') : null;

  // Escaneo global para garantizar unicidad de SKU incluso cuando se filtra por --product
  const plan = planProductVariantUpdates(allProducts, { fixPrices, fixSkus });
  const targetIds = new Set(products.map((p) => p.id));

  const prodUpdates = [];
  for (const [pid, entry] of plan.byProductId.entries()) {
    if (!targetIds.has(pid)) continue;
    const vars = [...entry.variants.values()];
    const hasPrice = vars.some((v) => v.price !== undefined || v.compareAtPrice !== undefined);
    const hasSku = vars.some((v) => v.inventoryItem !== undefined);
    if (hasPrice && priceStat && priceStat.plannedCount >= limit && !hasSku) continue;
    if (hasSku && skuStat && skuStat.plannedCount >= limit && !hasPrice) continue;
    prodUpdates.push({ product: entry.product, variants: vars });
  }

  if (priceStat) {
    const filtered = plan.priceChanges.filter((c) => targetIds.has(c.productId)).slice(0, limit);
    priceStat.plannedCount = filtered.length;
    priceStat.diffs = filtered;
    if (filtered.length) {
      const f = filtered[0];
      priceStat.sample = `${f.title} [${f.variantTitle}]: ${f.fromPrice} -> ${f.toPrice} (CA->null)`;
    }
  }
  if (skuStat) {
    const filtered = plan.skuChanges.filter((c) => targetIds.has(c.productId)).slice(0, limit);
    skuStat.plannedCount = filtered.length;
    skuStat.diffs = filtered;
    if (filtered.length) {
      const f = filtered[0];
      skuStat.sample = `${f.title} [${f.variantTitle}]: ${f.fromSku} -> ${f.toSku}`;
    }
  }

  if (!apply) {
    if (priceStat) finalizeStat(priceStat, false);
    if (skuStat) finalizeStat(skuStat, false);
    return { priceStat, skuStat };
  }

  const allowedPriceIds = new Set((priceStat?.diffs || []).map((d) => d.variantId));
  const allowedSkuIds = new Set((skuStat?.diffs || []).map((d) => d.variantId));

  const mutation = `
    mutation VariantsBulk($pid: ID!, $vars: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $pid, variants: $vars) {
        userErrors { field message }
      }
    }
  `;

  for (const { product, variants } of prodUpdates) {
    const payload = [];
    let pCnt = 0;
    let sCnt = 0;
    for (const v of variants) {
      const item = { id: v.id };
      let use = false;
      if (allowedPriceIds.has(v.id)) {
        if (v.price !== undefined) item.price = v.price;
        if (v.compareAtPrice !== undefined) item.compareAtPrice = v.compareAtPrice;
        use = true;
        pCnt++;
      }
      if (allowedSkuIds.has(v.id) && v.inventoryItem) {
        item.inventoryItem = v.inventoryItem;
        use = true;
        sCnt++;
      }
      if (use) payload.push(item);
    }
    if (!payload.length) continue;

    try {
      const d = await shopifyGraphQL(mutation, { pid: product.id, vars: payload });
      const ue = d.productVariantsBulkUpdate?.userErrors || [];
      if (ue.length) {
        if (priceStat && pCnt) {
          priceStat.failedCount += pCnt;
          priceStat.errors.push({ id: product.id, handle: product.handle, error: ue });
        }
        if (skuStat && sCnt) {
          skuStat.failedCount += sCnt;
          skuStat.errors.push({ id: product.id, handle: product.handle, error: ue });
        }
      } else {
        if (priceStat && pCnt) priceStat.successCount += pCnt;
        if (skuStat && sCnt) skuStat.successCount += sCnt;
      }
      await sleep(100);
    } catch (err) {
      if (priceStat && pCnt) {
        priceStat.failedCount += pCnt;
        priceStat.errors.push({ id: product.id, handle: product.handle, error: err.message });
      }
      if (skuStat && sCnt) {
        skuStat.failedCount += sCnt;
        skuStat.errors.push({ id: product.id, handle: product.handle, error: err.message });
      }
    }
  }

  if (priceStat) finalizeStat(priceStat, true);
  if (skuStat) finalizeStat(skuStat, true);
  return { priceStat, skuStat };
}

async function runTallasDisponiblesModule({ products, apply, limit }) {
  const stat = makeStat('--tallas-disponibles', 'Metafield tallas_disponibles');
  const pending = [];

  for (const p of products) {
    const tallas = computeAvailableTallas(p);
    if (tallas === null) {
      stat.skippedCount++;
      continue;
    }
    const curRaw = p.tallasMf?.value ? JSON.stringify(JSON.parse(p.tallasMf.value)) : null;
    const nextRaw = JSON.stringify(tallas);
    if (curRaw === nextRaw || (tallas.length === 0 && curRaw === null)) continue;
    pending.push({ product: p, from: curRaw || '(vacío)', to: nextRaw });
  }

  const sliced = pending.slice(0, limit);
  stat.plannedCount = sliced.length;
  if (sliced.length) stat.sample = `${sliced[0].product.handle}: ${sliced[0].from} -> ${sliced[0].to}`;
  stat.diffs = sliced.map((x) => ({ id: x.product.id, handle: x.product.handle, from: x.from, to: x.to }));

  if (!apply) return finalizeStat(stat, false);

  try {
    const defRes = await shopifyGraphQL(
      `mutation($def: MetafieldDefinitionInput!) {
        metafieldDefinitionCreate(definition: $def) {
          createdDefinition { id }
          userErrors { code field message }
        }
      }`,
      {
        def: {
          name: 'Tallas disponibles',
          namespace: 'custom',
          key: 'tallas_disponibles',
          description: 'Tallas con existencia (availableForSale).',
          type: 'list.single_line_text_field',
          ownerType: 'PRODUCT',
          access: { admin: 'MERCHANT_READ_WRITE', storefront: 'PUBLIC_READ' },
        },
      }
    );
    const defErrs = (defRes.metafieldDefinitionCreate?.userErrors || []).filter((e) => e.code !== 'TAKEN');
    if (defErrs.length) {
      stat.errors.push({ step: 'metafieldDefinitionCreate', error: defErrs });
    }
  } catch (err) {
    stat.errors.push({ step: 'metafieldDefinitionCreate', error: err.message });
  }

  const chunkSize = 25;
  for (let i = 0; i < sliced.length; i += chunkSize) {
    const chunk = sliced.slice(i, i + chunkSize);
    try {
      const d = await shopifyGraphQL(
        `mutation($mf: [MetafieldsSetInput!]!) {
          metafieldsSet(metafields: $mf) { userErrors { field message } }
        }`,
        {
          mf: chunk.map((x) => ({
            ownerId: x.product.id,
            namespace: 'custom',
            key: 'tallas_disponibles',
            type: 'list.single_line_text_field',
            value: x.to,
          })),
        }
      );
      const ue = d.metafieldsSet?.userErrors || [];
      if (ue.length) {
        stat.failedCount += chunk.length;
        stat.errors.push({ batch: i, error: ue });
      } else {
        stat.successCount += chunk.length;
      }
      await sleep(120);
    } catch (err) {
      stat.failedCount += chunk.length;
      stat.errors.push({ batch: i, error: err.message });
    }
  }
  return finalizeStat(stat, true);
}

async function runInventoryModule({ products, apply, limit }) {
  const stat = makeStat('--inventory', 'Inventario Negativo -> 0');
  const negVariants = [];

  for (const p of products) {
    for (const v of p.variantNodes) {
      if ((v.inventoryQuantity ?? 0) < 0) {
        negVariants.push({ product: p, variant: v });
      }
    }
  }

  const sliced = negVariants.slice(0, limit);
  stat.plannedCount = sliced.length;
  stat.diffs = sliced.map((x) => ({
    productId: x.product.id,
    title: x.product.title,
    variantId: x.variant.id,
    variantTitle: x.variant.title,
    fromStock: x.variant.inventoryQuantity,
    toStock: 0,
  }));

  let scopes;
  try {
    scopes = await fetchGrantedScopes();
  } catch (err) {
    stat.errors.push({ error: err.message });
    if (apply) {
      stat.status = 'Failed';
      stat.failedCount = sliced.length;
    }
    return finalizeStat(stat, apply);
  }

  const required = ['read_inventory', 'write_inventory', 'read_locations'];
  const missingScopes = required.filter((s) => !scopes.has(s));

  if (sliced.length) {
    stat.sample = `${sliced[0].product.title} [${sliced[0].variant.title}]: ${sliced[0].variant.inventoryQuantity} -> 0` +
      (missingScopes.length ? ' (faltan scopes)' : '');
  }

  if (!apply) {
    if (missingScopes.length && sliced.length) {
      stat.errors.push({
        type: 'MISSING_SCOPES',
        missingScopes,
        message: `Faltan permisos OAuth en la app para aplicar --inventory: ${missingScopes.join(', ')}.`,
      });
    }
    return finalizeStat(stat, false);
  }

  if (missingScopes.length > 0) {
    stat.status = 'Failed';
    stat.failedCount = sliced.length;
    stat.errors.push({
      type: 'MISSING_SCOPES',
      missingScopes,
      message: `Faltan permisos en Shopify Admin API: ${missingScopes.join(', ')}. Actívalos en Configuración > Apps y canales de venta > Desarrollar apps y reintenta --inventory --apply.`,
    });
    return stat;
  }

  if (!sliced.length) return finalizeStat(stat, true);

  // Consultar inventoryLevels por producto único para obtener locationId real
  const uniqueProductIds = [...new Set(sliced.map((x) => x.product.id))];
  const targetVariantIds = new Set(sliced.map((x) => x.variant.id));
  const adjustments = [];

  for (const pid of uniqueProductIds) {
    try {
      const d = await shopifyGraphQL(
        `query($id: ID!) {
          product(id: $id) {
            variants(first: 100) {
              edges {
                node {
                  id
                  inventoryItem {
                    id
                    inventoryLevels(first: 10) {
                      edges {
                        node {
                          location { id }
                          quantities(names: ["available"]) { quantity }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }`,
        { id: pid }
      );
      for (const ve of d.product?.variants?.edges || []) {
        const vn = ve.node;
        if (!targetVariantIds.has(vn.id)) continue;
        for (const le of vn.inventoryItem?.inventoryLevels?.edges || []) {
          const avail = le.node.quantities?.[0]?.quantity ?? 0;
          if (avail < 0) {
            adjustments.push({
              inventoryItemId: vn.inventoryItem.id,
              locationId: le.node.location.id,
              quantity: 0,
            });
          }
        }
      }
    } catch (err) {
      stat.failedCount++;
      stat.errors.push({ productId: pid, error: err.message });
    }
  }

  for (let i = 0; i < adjustments.length; i += 100) {
    const chunk = adjustments.slice(i, i + 100);
    try {
      const d = await shopifyGraphQL(
        `mutation($input: InventorySetQuantitiesInput!) {
          inventorySetQuantities(input: $input) {
            userErrors { field message code }
          }
        }`,
        {
          input: {
            reason: 'correction',
            name: 'available',
            ignoreCompareQuantity: true,
            quantities: chunk,
          },
        }
      );
      const ue = d.inventorySetQuantities?.userErrors || [];
      if (ue.length) {
        stat.failedCount += chunk.length;
        stat.errors.push({ batch: i, error: ue });
      } else {
        stat.successCount += chunk.length;
      }
    } catch (err) {
      stat.failedCount += chunk.length;
      stat.errors.push({ batch: i, error: err.message });
    }
  }

  return finalizeStat(stat, true);
}

function rulesMatch(actualRuleSet, desiredRuleSet) {
  if (!actualRuleSet) return false;
  if (Boolean(actualRuleSet.appliedDisjunctively) !== Boolean(desiredRuleSet.appliedDisjunctively)) return false;
  const aRules = (actualRuleSet.rules || []).map((r) => `${r.column}|${r.relation}|${r.condition}`).sort();
  const bRules = (desiredRuleSet.rules || []).map((r) => `${r.column}|${r.relation}|${r.condition}`).sort();
  return aRules.length === bRules.length && aRules.every((v, idx) => v === bRules[idx]);
}

async function publishResourceToAll(resourceId, publicationIds) {
  if (!publicationIds.length) return [];
  const d = await shopifyGraphQL(
    `mutation($id: ID!, $input: [PublicationInput!]!) {
      publishablePublish(id: $id, input: $input) {
        userErrors { field message }
      }
    }`,
    { id: resourceId, input: publicationIds.map((publicationId) => ({ publicationId })) }
  );
  return d.publishablePublish?.userErrors || [];
}

async function runCollectionsModule({ collections, products, fixHandles, apply, limit }) {
  const colStat = makeStat('--collections', 'Smart Collections');
  const handleStat = fixHandles ? makeStat('--handles', 'Handles (sin redirects)') : null;

  const byHandle = new Map(collections.map((c) => [c.handle, c]));
  const operations = [];

  // 1. Faltantes por crear
  for (const spec of NEW_SMART_COLLECTIONS) {
    if (!byHandle.has(spec.handle)) {
      operations.push({ kind: 'createSmart', spec });
    }
  }

  // 2. Reglas de Smart Collections a ajustar
  for (const [handle, upd] of Object.entries(SMART_RULE_UPDATES)) {
    const existing = byHandle.get(handle);
    if (existing && (!rulesMatch(existing.ruleSet, upd.ruleSet) || existing.title !== upd.title)) {
      operations.push({ kind: 'updateSmart', collection: existing, upd });
    }
  }

  // 3. Colecciones manuales -> Smart Collections
  for (const [handle, spec] of Object.entries(MANUAL_TO_SMART_SPECS)) {
    const existing = byHandle.get(handle);
    if (existing && !existing.ruleSet) {
      operations.push({ kind: 'convertManual', collection: existing, spec });
    }
  }

  // 4. Handles de colecciones contradictorios (sin redirect)
  if (fixHandles) {
    for (const [oldHandle, newHandle] of Object.entries(COLLECTION_HANDLE_FIXES)) {
      const existing = byHandle.get(oldHandle);
      if (existing && !byHandle.has(newHandle)) {
        operations.push({ kind: 'fixCollectionHandle', collection: existing, newHandle });
      }
    }
  }

  const colOps = operations.filter((o) => o.kind !== 'fixCollectionHandle').slice(0, limit);
  const hOps = operations.filter((o) => o.kind === 'fixCollectionHandle').slice(0, limit);

  colStat.plannedCount = colOps.length;
  if (colOps.length) {
    const o = colOps[0];
    colStat.sample =
      o.kind === 'createSmart'
        ? `Crear "${o.spec.handle}"`
        : o.kind === 'updateSmart'
          ? `Ajustar reglas "${o.collection.handle}"`
          : `Manual -> Smart "${o.collection.handle}" (TAG="${o.spec.tag}")`;
  }
  colStat.diffs = colOps.map((o) => ({
    kind: o.kind,
    handle: o.spec?.handle || o.collection?.handle,
    targetTag: o.spec?.tag || undefined,
  }));

  if (handleStat) {
    handleStat.plannedCount = hOps.length;
    if (hOps.length) handleStat.sample = `Colección ${hOps[0].collection.handle} -> ${hOps[0].newHandle}`;
    handleStat.diffs = hOps.map((o) => ({
      kind: 'collectionHandle',
      from: o.collection.handle,
      to: o.newHandle,
      redirectNewHandle: false,
    }));
  }

  if (!apply) {
    finalizeStat(colStat, false);
    if (handleStat) finalizeStat(handleStat, false);
    return { colStat, handleStat };
  }

  const allPublications = await fetchPublications();
  const allPubIds = allPublications.map((p) => p.id);

  // Ejecutar creación / actualización / conversión de colecciones
  for (const op of colOps) {
    try {
      if (op.kind === 'createSmart') {
        const d = await shopifyGraphQL(
          `mutation($input: CollectionInput!) {
            collectionCreate(input: $input) {
              collection { id handle }
              userErrors { field message }
            }
          }`,
          {
            input: {
              title: op.spec.title,
              handle: op.spec.handle,
              sortOrder: op.spec.sortOrder,
              ruleSet: op.spec.ruleSet,
            },
          }
        );
        const ue = d.collectionCreate?.userErrors || [];
        const newId = d.collectionCreate?.collection?.id;
        if (ue.length || !newId) {
          colStat.failedCount++;
          colStat.errors.push({ handle: op.spec.handle, error: ue });
        } else {
          const pubErrs = await publishResourceToAll(newId, allPubIds);
          if (pubErrs.length) colStat.errors.push({ handle: op.spec.handle, publishErrors: pubErrs });
          colStat.successCount++;
        }
      } else if (op.kind === 'updateSmart') {
        const d = await shopifyGraphQL(
          `mutation($input: CollectionInput!) {
            collectionUpdate(input: $input) {
              collection { id handle }
              userErrors { field message }
            }
          }`,
          {
            input: {
              id: op.collection.id,
              title: op.upd.title,
              ruleSet: op.upd.ruleSet,
            },
          }
        );
        const ue = d.collectionUpdate?.userErrors || [];
        if (ue.length) {
          colStat.failedCount++;
          colStat.errors.push({ handle: op.collection.handle, error: ue });
        } else {
          colStat.successCount++;
        }
      } else if (op.kind === 'convertManual') {
        const col = op.collection;
        // 1. Asegurar que TODOS los miembros actuales tengan el tag destino antes de borrar la manual
        let members = products
          .filter((p) => p.collectionNodes.some((c) => c.id === col.id))
          .map((p) => ({ id: p.id, tags: p.tags || [] }));
        if ((col.productsCount?.count || 0) !== members.length) {
          members = await fetchCollectionMemberIds(col.id);
        }

        let tagPrepFailed = false;
        for (const m of members) {
          const hasTag = (m.tags || []).some((t) => t.trim().toLowerCase() === op.spec.tag.toLowerCase());
          if (hasTag) continue;
          const tr = await shopifyGraphQL(
            `mutation($id: ID!, $tags: [String!]!) {
              tagsAdd(id: $id, tags: $tags) { userErrors { field message } }
            }`,
            { id: m.id, tags: [op.spec.tag] }
          );
          const tue = tr.tagsAdd?.userErrors || [];
          if (tue.length) {
            tagPrepFailed = true;
            colStat.errors.push({ handle: col.handle, productId: m.id, error: tue });
          }
        }
        if (tagPrepFailed) {
          colStat.failedCount++;
          continue;
        }

        // 2. Respaldar metadatos y publicaciones antes de recrear como Smart Collection
        const pubIds = (col.resourcePublicationsV2?.edges || [])
          .filter((e) => e.node.isPublished)
          .map((e) => e.node.publication.id);

        const delRes = await shopifyGraphQL(
          `mutation($input: CollectionDeleteInput!) {
            collectionDelete(input: $input) {
              deletedCollectionId
              userErrors { field message }
            }
          }`,
          { input: { id: col.id } }
        );
        const delErr = delRes.collectionDelete?.userErrors || [];
        if (delErr.length) {
          colStat.failedCount++;
          colStat.errors.push({ handle: col.handle, step: 'delete', error: delErr });
          continue;
        }

        const createInput = {
          title: op.spec.title,
          handle: col.handle,
          sortOrder: col.sortOrder || 'CREATED_DESC',
          ruleSet: {
            appliedDisjunctively: false,
            rules: [{ column: 'TAG', relation: 'EQUALS', condition: op.spec.tag }],
          },
        };
        if (col.descriptionHtml && col.descriptionHtml.trim()) createInput.descriptionHtml = col.descriptionHtml;
        if (col.templateSuffix && col.templateSuffix.trim()) createInput.templateSuffix = col.templateSuffix;
        if (col.image && col.image.url) {
          createInput.image = { src: col.image.url, altText: col.image.altText || op.spec.title };
        }

        const crRes = await shopifyGraphQL(
          `mutation($input: CollectionInput!) {
            collectionCreate(input: $input) {
              collection { id handle }
              userErrors { field message }
            }
          }`,
          { input: createInput }
        );
        const crErr = crRes.collectionCreate?.userErrors || [];
        const createdId = crRes.collectionCreate?.collection?.id;
        if (crErr.length || !createdId) {
          colStat.failedCount++;
          colStat.errors.push({
            handle: col.handle,
            step: 'recreate',
            backup: { ...createInput, memberIds: members.map((m) => m.id) },
            error: crErr,
          });
        } else {
          const pubErrs = await publishResourceToAll(createdId, pubIds.length ? pubIds : allPubIds);
          if (pubErrs.length) colStat.errors.push({ handle: col.handle, publishErrors: pubErrs });
          colStat.successCount++;
        }
      }
      await sleep(150);
    } catch (err) {
      colStat.failedCount++;
      colStat.errors.push({ handle: op.spec?.handle || op.collection?.handle, error: err.message });
    }
  }

  if (handleStat) {
    for (const op of hOps) {
      try {
        const d = await shopifyGraphQL(
          `mutation($input: CollectionInput!) {
            collectionUpdate(input: $input) {
              collection { id handle }
              userErrors { field message }
            }
          }`,
          { input: { id: op.collection.id, handle: op.newHandle, redirectNewHandle: false } }
        );
        const ue = d.collectionUpdate?.userErrors || [];
        if (ue.length) {
          handleStat.failedCount++;
          handleStat.errors.push({ handle: op.collection.handle, error: ue });
        } else {
          handleStat.successCount++;
        }
      } catch (err) {
        handleStat.failedCount++;
        handleStat.errors.push({ handle: op.collection.handle, error: err.message });
      }
    }
    finalizeStat(handleStat, true);
  }

  finalizeStat(colStat, true);
  return { colStat, handleStat };
}

function runThemeLinksModule({ apply, limit }) {
  const stat = makeStat('--theme-links', 'Links Rotos del Tema');
  const filePatches = [];

  for (const target of THEME_LINK_PATCHES) {
    if (!fs.existsSync(target.file)) {
      stat.errors.push({ file: target.file, error: 'Archivo no encontrado' });
      continue;
    }
    const original = fs.readFileSync(target.file, 'utf8');
    let next = original;
    const appliedSubs = [];

    for (const [from, to] of target.replacements) {
      if (stat.plannedCount >= limit) break;
      const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(`"${escaped}"`, 'g');
      const matches = next.match(rx);
      if (matches && matches.length) {
        next = next.replace(rx, `"${to}"`);
        stat.plannedCount += matches.length;
        appliedSubs.push({ from, to, count: matches.length });
      }
    }
    if (appliedSubs.length) {
      filePatches.push({ file: target.file, next, appliedSubs });
    }
  }

  stat.diffs = filePatches.map((fp) => ({
    file: path.relative(THEME_ROOT, fp.file),
    changes: fp.appliedSubs,
  }));
  if (stat.diffs.length) {
    const first = stat.diffs[0].changes[0];
    stat.sample = `${first.from} -> ${first.to}`;
  }

  if (!apply) return finalizeStat(stat, false);

  for (const fp of filePatches) {
    try {
      fs.writeFileSync(fp.file, fp.next, 'utf8');
      const cnt = fp.appliedSubs.reduce((s, c) => s + c.count, 0);
      stat.successCount += cnt;
    } catch (err) {
      const cnt = fp.appliedSubs.reduce((s, c) => s + c.count, 0);
      stat.failedCount += cnt;
      stat.errors.push({ file: fp.file, error: err.message });
    }
  }
  return finalizeStat(stat, true);
}

// ----------------------------------------------------------------------------
// Generación de resumen Markdown (1 página) y log JSON
// ----------------------------------------------------------------------------

function buildAlerts(allProducts, collections) {
  const byRef = new Map();
  let draftWithStock = 0;
  let missingTallaje = 0;

  for (const p of allProducts) {
    if (p.status === 'DRAFT' && (p.totalInventory ?? 0) > 0) draftWithStock++;
    if (!(p.tallajeImg && p.tallajeImg.value)) missingTallaje++;
    if (p.status !== 'ACTIVE') continue;
    const m = cleanProductTitle(p).match(/\b(AX-\d{3,5}|ZPK\d+|B\d{4}|BDZ\d+)\b/);
    if (!m) continue;
    const ref = m[1];
    if (!byRef.has(ref)) byRef.set(ref, []);
    byRef.get(ref).push(p);
  }

  const exactDups = [];
  for (const [ref, arr] of byRef.entries()) {
    if (arr.length < 2) continue;
    const titles = new Set(arr.map((x) => cleanProductTitle(x).toLowerCase()));
    if (titles.size === 1) exactDups.push(`${ref} (x${arr.length})`);
  }

  const emptyCols = collections
    .filter((c) => (c.productsCount?.count || 0) === 0 && !c.ruleSet)
    .map((c) => c.handle);

  return {
    exactDups: exactDups.slice(0, 6),
    draftWithStock,
    missingTallaje,
    emptyCols,
  };
}

function loadPreviousLog() {
  if (!fs.existsSync(DEFAULT_LOG_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(DEFAULT_LOG_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function mergeModuleStates(prevLog, currentStats, { apply, nowIso, flagsUsed }) {
  const prevByFlag = new Map((prevLog?.modules || []).map((m) => [m.flag, m]));
  const curByFlag = new Map(currentStats.map((m) => [m.flag, m]));
  const merged = [];

  for (const def of MODULE_DEFS) {
    const prev = prevByFlag.get(def.flag);
    const cur = curByFlag.get(def.flag);

    if (cur) {
      const prevApplied = prev?.lastAppliedCount || (prev?.status === 'Completed' ? prev?.successCount || 0 : 0);
      if (apply) {
        const totalApplied = prevApplied + cur.successCount;
        const entry = {
          ...cur,
          lastAppliedCount: totalApplied,
          lastAppliedAt: cur.successCount > 0 ? nowIso : prev?.lastAppliedAt || null,
        };
        if (cur.plannedCount === 0 && cur.failedCount === 0 && totalApplied > 0) {
          entry.status = 'Completed';
          if (!entry.sample && prev?.sample) entry.sample = prev.sample;
        }
        merged.push(entry);
      } else {
        const entry = {
          ...cur,
          lastAppliedCount: prevApplied,
          lastAppliedAt: prev?.lastAppliedAt || null,
        };
        if (cur.plannedCount === 0 && prevApplied > 0) {
          entry.status = 'Completed';
          if (!entry.sample && prev?.sample) entry.sample = prev.sample;
        }
        merged.push(entry);
      }
    } else if (prev) {
      merged.push(prev);
    }
  }

  const history = Array.isArray(prevLog?.appliedHistory) ? [...prevLog.appliedHistory] : [];
  if (apply) {
    const parts = currentStats.map((m) => `${m.flag}:${m.successCount}/${m.plannedCount}(err=${m.failedCount})`);
    history.push({ timestamp: nowIso, flags: flagsUsed, summary: parts.join(', ') });
  }

  return { mergedModules: merged, appliedHistory: history.slice(-15) };
}

function writeSummaryMarkdown(outPath, { mode, flagsUsed, totals, currentStats, mergedModules, appliedHistory, alerts }) {
  const activeFailed = currentStats.reduce((s, m) => s + m.failedCount, 0);
  const activeSuccess = currentStats.reduce((s, m) => s + m.successCount, 0);
  const activePlanned = currentStats.reduce((s, m) => s + m.plannedCount, 0);
  const overallStatus =
    mode === 'DRY-RUN'
      ? activePlanned > 0
        ? 'Pending (Dry-Run)'
        : 'NoChanges'
      : activeFailed === 0
        ? activeSuccess > 0
          ? 'Completed'
          : 'NoChanges'
        : activeSuccess > 0
          ? 'PartiallyCompleted'
          : 'Failed';

  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const lines = [
    `# Resumen Organización Catálogo Axspen`,
    ``,
    `- **Tienda:** \`${SHOP}\` | **Fecha:** ${now} | **Última corrida:** \`${mode}\` (\`${flagsUsed.join(' ')}\`) -> \`${overallStatus}\``,
    `- **Catálogo:** ${totals.products} productos · ${totals.variants} variantes · ${totals.collections} colecciones`,
    ``,
    `| Módulo | Flag | Estado | Pendientes | Aplicados | Fallidos | Omitidos | Ejemplo / Detalle |`,
    `|---|---|---|---:|---:|---:|---:|---|`,
  ];

  for (const m of mergedModules) {
    const applied = m.lastAppliedCount || m.successCount || 0;
    const pending = m.status === 'Completed' ? 0 : Math.max(0, (m.plannedCount || 0) - (m.successCount || 0));
    const sample = (m.sample || '—').replace(/\|/g, '/').slice(0, 68);
    lines.push(
      `| ${m.label} | \`${m.flag}\` | ${m.status} | ${pending} | ${applied} | ${m.failedCount} | ${m.skippedCount} | ${sample} |`
    );
  }

  const allErrs = mergedModules.flatMap((m) => (m.errors || []).map((e) => `[${m.flag}] ${e.message || e.error || JSON.stringify(e).slice(0, 100)}`));
  const histText = appliedHistory.length
    ? appliedHistory.slice(-5).map((h) => `${h.timestamp.slice(0, 16).replace('T', ' ')} (${h.summary})`).join(' | ')
    : 'Aún sin cambios aplicados.';
  lines.push(``);
  lines.push(`**Bloqueos / Errores:** ${allErrs.length ? allErrs.slice(0, 4).join(' · ') : 'Ninguno.'}`);
  lines.push(`**Historial Aplicado:** ${histText}`);
  lines.push(
    `**Revisión Manual:** Duplicados ACTIVE (${alerts.exactDups.length ? alerts.exactDups.join(', ') : '0'}) · DRAFT con stock>0 (${alerts.draftWithStock}) · Sin imagen_de_tallaje (${alerts.missingTallaje}) · Colecciones vacías intactas (${alerts.emptyCols.join(', ') || '0'})`
  );
  lines.push(
    `**Uso por pasos:** \`node organizar-catalogo-axspen.js --titles --apply\` · \`--tags --apply\` · \`--collections --apply\` · \`--theme-links --apply\` · \`--all --apply\``
  );

  fs.writeFileSync(outPath, lines.join('\n') + '\n', 'utf8');
}

// ----------------------------------------------------------------------------
// Pruebas unitarias integradas (--self-test)
// ----------------------------------------------------------------------------

function runSelfTest() {
  assert.strictEqual(cleanProductTitle({ title: 'Jean masculino Axspen-6' }), 'Jean Masculino AX-6');
  assert.strictEqual(cleanProductTitle({ title: 'Jeans de dama MOM FIT 2597' }), 'Jean Mom Fit 2597');
  assert.strictEqual(cleanProductTitle({ title: 'Jean Wide Leg Premium ax-3148 Licrado' }), 'Jean Wide Leg Premium AX-3148 Licrado');
  assert.strictEqual(cleanProductTitle({ title: 'Axspen cargo yg', category: { fullName: 'Jeans' } }), 'Jean Cargo YG');
  assert.strictEqual(cleanProductTitle({ title: 'Pantalòn Drill Flare Negro Ax-3060 LIcrado' }), 'Pantalón Drill Flare Negro AX-3060 Licrado');
  assert.strictEqual(cleanProductTitle({ title: 'Jean Axpen Hombre H-135 Gris' }), 'Jean Hombre H-135 Gris');
  assert.strictEqual(cleanProductTitle({ title: 'Straple Dama B-1758' }), 'Strapless B-1758');
  assert.strictEqual(cleanProductTitle({ title: 'Jeans axspen Barriel 2785' }), 'Jean Barrel 2785');
  assert.strictEqual(cleanProductTitle({ title: 'Cazadora Efecto Piel PAU2' }), 'Cazadora Efecto Piel PAU2');
  assert.strictEqual(cleanProductTitle({ title: 'Sueter Tejido Axspen BDZ#36' }), 'Suéter Tejido BDZ#36');

  // Tags: deduplicación, limpieza e inferencia (incl. utf8 roto, hot sale, bermuda dama, brillos)
  const tagRes = computeNormalizedTags({
    title: 'Jean Wide Leg Basico Ax-3174 Licrado',
    tags: ['woo_import_4', 'nada-hidden', 'nueva coleccion', 'Nueva Colecci\uFFFDn', 'wide leg', 'HOT SALE', 'brillos', 'Jeans últimas unidades $50.000'],
    collectionNodes: [{ handle: 'sabor-a-casa' }],
    category: { id: TAXONOMY.JEANS, fullName: 'Apparel & Accessories > Clothing > Pants > Jeans' },
  });
  assert.ok(tagRes.changed);
  assert.ok(!tagRes.tags.includes('woo_import_4'));
  assert.ok(!tagRes.tags.includes('nada-hidden'));
  assert.ok(!tagRes.tags.includes('HOT SALE'));
  assert.ok(!tagRes.tags.includes('brillos'));
  assert.ok(!tagRes.tags.includes('Nueva Colecci\uFFFDn'));
  assert.ok(tagRes.tags.includes('Nueva Colección'));
  assert.ok(tagRes.tags.includes('Wide Leg Jeans'));
  assert.ok(tagRes.tags.includes('Jeans Mujer'));
  assert.ok(tagRes.tags.includes('Mujer'));
  assert.ok(tagRes.tags.includes('Licrado'));
  assert.ok(tagRes.tags.includes('Jeans Básicos'));
  assert.ok(tagRes.tags.includes('Jeans Premium'));
  assert.ok(tagRes.tags.includes('Jean Apliques'));

  const bermudaTags = computeNormalizedTags({
    title: 'Bermuda Denim',
    tags: ['Bermuda Dama'],
    collectionNodes: [{ handle: 'bermuda-dama' }],
    category: { id: TAXONOMY.BERMUDAS, fullName: 'Bermudas' },
  });
  assert.ok(!bermudaTags.tags.includes('Bermuda Dama'));
  assert.ok(bermudaTags.tags.includes('Bermuda'));

  // Handles: detección de contradicciones sin crear redirect, sin tocar handles sanos
  const used = new Set(['jean-wide-leg-ax-3148-rigido', 'jean-axspen-wide-leg-ax-2879-negro-copia', 'jean-axspen-skinny-ax-2532']);
  const h1 = planProductHandleUpdate(
    { title: 'Jean Wide Leg Premium ax-3148 Licrado', handle: 'jean-wide-leg-ax-3148-rigido' },
    used
  );
  assert.strictEqual(h1.to, 'jean-wide-leg-premium-ax-3148-licrado');
  assert.ok(h1.reason.includes('tela'));
  assert.strictEqual(
    planProductHandleUpdate({ title: 'Jean Axspen Skinny Ax-2532', handle: 'jean-axspen-skinny-ax-2532' }, used),
    null
  );
  const hDup = planProductHandleUpdate(
    { title: 'Jean masculino Axspen-6', handle: 'jean-masculino-axspen-8' },
    new Set(['jean-masculino-axspen-8'])
  );
  assert.strictEqual(hDup.to, 'jean-masculino-ax-6');
  assert.ok(hDup.reason.includes('ref(8->6)'));

  // SKUs únicos + limpieza compareAtPrice <= price + AX-2274 $800k
  const varPlan = planProductVariantUpdates(
    [
      {
        id: 'p1',
        legacyResourceId: '1001',
        title: 'Jean Axspen Skinny AX-2274',
        variantNodes: [
          { id: 'v1', title: '6', sku: 'ax-2274', price: '800000.00', compareAtPrice: '100000.00', selectedOptions: [{ name: 'Talla', value: '6' }] },
          { id: 'v2', title: '8', sku: 'ax-2274', price: '100000.00', compareAtPrice: '100000.00', selectedOptions: [{ name: 'Talla', value: '8' }] },
        ],
      },
    ],
    { fixPrices: true, fixSkus: true }
  );
  assert.strictEqual(varPlan.priceChanges.length, 2);
  assert.strictEqual(varPlan.priceChanges[0].toPrice, '100000.00');
  assert.strictEqual(varPlan.priceChanges[1].toCompareAt, null);
  assert.strictEqual(varPlan.skuChanges.length, 2);
  assert.notStrictEqual(varPlan.skuChanges[0].toSku, varPlan.skuChanges[1].toSku);

  console.log('SELF-TEST OK: todas las aserciones pasaron.');
}

// ----------------------------------------------------------------------------
// CLI y orquestación principal
// ----------------------------------------------------------------------------

function printHelp() {
  console.log(`
Uso:
  node organizar-catalogo-axspen.js [modulos...] [--apply] [--limit=N] [--product=id|handle]

Modulos:
  ${MODULE_DEFS.map((m) => `${m.flag.padEnd(22)} ${m.label}`).join('\n  ')}
  ${'--all'.padEnd(22)} Todos los modulos

Utilidades:
  --apply                Aplica cambios reales (requiere al menos un modulo o --all)
  --limit=<N>            Maximo de elementos por modulo
  --product=<id|handle>  Filtra productos por ID numerico, GID o handle
  --out-md=<ruta>        Ruta del resumen Markdown (1 pagina)
  --self-test            Ejecuta pruebas unitarias y sale
  --help                 Muestra esta ayuda
`);
}

function parseCli(argv) {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) return { help: true };
  if (args.includes('--self-test')) return { selfTest: true };

  const apply = args.includes('--apply');
  const allFlag = args.includes('--all');
  const limArg = args.find((a) => a.startsWith('--limit='));
  const limit = limArg ? Math.max(1, parseInt(limArg.split('=')[1], 10) || Infinity) : Infinity;
  const prodArg = args.find((a) => a.startsWith('--product='));
  const productFilter = prodArg ? prodArg.slice('--product='.length).trim() : '';
  const mdArg = args.find((a) => a.startsWith('--out-md='));
  const outMdPath = mdArg ? path.resolve(process.cwd(), mdArg.slice('--out-md='.length)) : DEFAULT_MD_PATH;

  const explicitModules = MODULE_DEFS.filter((m) => args.includes(m.flag));

  if (apply && !allFlag && explicitModules.length === 0) {
    console.error('ERROR: --apply requiere especificar al menos un módulo (ej. --titles) o --all.');
    printHelp();
    process.exit(1);
  }

  const runAll = allFlag || (!apply && explicitModules.length === 0);
  const enabled = {};
  for (const m of MODULE_DEFS) {
    enabled[m.key] = runAll || explicitModules.some((e) => e.key === m.key);
  }

  const flagsUsed = [];
  if (runAll) flagsUsed.push('--all');
  else flagsUsed.push(...explicitModules.map((m) => m.flag));
  if (apply) flagsUsed.push('--apply');
  if (limit < Infinity) flagsUsed.push(`--limit=${limit}`);
  if (productFilter) flagsUsed.push(`--product=${productFilter}`);

  return { apply, limit, productFilter, outMdPath, enabled, flagsUsed };
}

async function main() {
  const cli = parseCli(process.argv);
  if (cli.help) {
    printHelp();
    return;
  }
  if (cli.selfTest) {
    runSelfTest();
    return;
  }

  const { enabled, apply, limit, productFilter, outMdPath, flagsUsed } = cli;
  const needProducts =
    enabled.options ||
    enabled.titles ||
    enabled.vendors ||
    enabled.types ||
    enabled.tags ||
    enabled.prices ||
    enabled.skus ||
    enabled.templates ||
    enabled.handles ||
    enabled.tallasDisponibles ||
    enabled.inventory ||
    enabled.collections;

  const needCollections = enabled.collections || enabled.tags || enabled.handles;

  console.log(`Conectando con ${SHOP} (${apply ? 'APPLY' : 'DRY-RUN'})...`);
  const allProducts = needProducts ? await fetchAllProducts() : [];
  const collections = needCollections ? await fetchAllCollections() : [];

  const products = productFilter
    ? allProducts.filter(
        (p) =>
          p.handle === productFilter ||
          String(p.legacyResourceId) === productFilter ||
          p.id === productFilter
      )
    : allProducts;

  if (productFilter && products.length === 0) {
    throw new Error(`No se encontró ningún producto que coincida con --product=${productFilter}`);
  }

  const totalVariants = allProducts.reduce((s, p) => s + p.variantNodes.length, 0);
  console.log(`Snapshot: ${allProducts.length} productos, ${totalVariants} variantes, ${collections.length} colecciones.`);

  const moduleStats = [];

  if (enabled.options) {
    moduleStats.push(await runOptionsModule({ products, allProducts, apply, limit }));
  }

  const hasProductMeta =
    enabled.titles || enabled.vendors || enabled.types || enabled.tags || enabled.templates || enabled.handles;
  if (hasProductMeta) {
    const prodStats = await runBatchedProductUpdates({ products, allProducts, enabled, apply, limit });
    for (const key of ['titles', 'vendors', 'types', 'tags', 'templates']) {
      if (prodStats[key]) moduleStats.push(prodStats[key]);
    }
    if (prodStats.handles) {
      // Si también está --collections, combinar diff de handles de colección debajo
      moduleStats.push(prodStats.handles);
    }
  }

  if (enabled.prices || enabled.skus) {
    const { priceStat, skuStat } = await runVariantModule({
      products,
      allProducts,
      fixPrices: enabled.prices,
      fixSkus: enabled.skus,
      apply,
      limit,
    });
    if (priceStat) moduleStats.push(priceStat);
    if (skuStat) moduleStats.push(skuStat);
  }

  if (enabled.tallasDisponibles) {
    moduleStats.push(await runTallasDisponiblesModule({ products, apply, limit }));
  }

  if (enabled.inventory) {
    moduleStats.push(await runInventoryModule({ products, apply, limit }));
  }

  if (enabled.collections) {
    const { colStat, handleStat } = await runCollectionsModule({
      collections,
      products: allProducts,
      fixHandles: enabled.handles,
      apply,
      limit,
    });
    moduleStats.push(colStat);
    if (handleStat && handleStat.plannedCount > 0) {
      const existingHandlesStat = moduleStats.find((m) => m.flag === '--handles');
      if (existingHandlesStat) {
        existingHandlesStat.plannedCount += handleStat.plannedCount;
        existingHandlesStat.successCount += handleStat.successCount;
        existingHandlesStat.failedCount += handleStat.failedCount;
        existingHandlesStat.errors.push(...handleStat.errors);
        existingHandlesStat.diffs.push(...handleStat.diffs);
        finalizeStat(existingHandlesStat, apply);
      } else {
        moduleStats.push(handleStat);
      }
    }
  }

  if (enabled.themeLinks) {
    moduleStats.push(runThemeLinksModule({ apply, limit }));
  }

  const prevLog = loadPreviousLog();
  const alerts = needProducts ? buildAlerts(allProducts, collections) : prevLog?.alerts || { exactDups: [], draftWithStock: 0, missingTallaje: 0, emptyCols: [] };
  const totals = {
    products: needProducts ? allProducts.length : prevLog?.totals?.products || 0,
    variants: needProducts ? totalVariants : prevLog?.totals?.variants || 0,
    collections: needCollections ? collections.length : prevLog?.totals?.collections || 0,
  };
  const nowIso = new Date().toISOString();
  const { mergedModules, appliedHistory } = mergeModuleStates(prevLog, moduleStats, {
    apply,
    nowIso,
    flagsUsed,
  });

  writeSummaryMarkdown(outMdPath, {
    mode: apply ? 'APPLY' : 'DRY-RUN',
    flagsUsed,
    totals,
    currentStats: moduleStats,
    mergedModules,
    appliedHistory,
    alerts,
  });

  fs.writeFileSync(
    DEFAULT_LOG_PATH,
    JSON.stringify(
      {
        shop: SHOP,
        timestamp: nowIso,
        mode: apply ? 'APPLY' : 'DRY-RUN',
        flagsUsed,
        totals,
        alerts,
        appliedHistory,
        modules: mergedModules,
      },
      null,
      2
    ),
    'utf8'
  );

  console.log('\n=== RESULTADOS ===');
  for (const m of moduleStats) {
    console.log(
      `${m.flag.padEnd(20)} | ${m.status.padEnd(18)} | detectados=${m.plannedCount} | ok=${m.successCount} | fail=${m.failedCount} | skip=${m.skippedCount}`
    );
  }
  console.log(`\nResumen MD (1 pág): ${outMdPath}`);
  console.log(`Detalle JSON:       ${DEFAULT_LOG_PATH}`);

  if (apply && moduleStats.some((m) => m.failedCount > 0 || m.status === 'Failed')) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Error fatal:', err.message);
  process.exit(1);
});
