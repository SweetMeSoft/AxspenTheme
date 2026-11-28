/**
 * exportar-productos-variantes.js
 * ------------------------------------------------------------------
 * Exporta TODOS los productos y sus variantes desde Shopify Admin GraphQL
 * a un archivo Excel (.xlsx) nativo con dos hojas:
 *   1. "Variantes"         -> 1 fila por variante (ID Producto, ID Variante,
 *                             GIDs, Título, Variante/Talla, Opciones, SKU,
 *                             Barcode, Precio, Precio Comparación, Stock,
 *                             Disponible, Estado, Tipo, Categoría, Colecciones,
 *                             Tags, Handle, URL, Imagen, etc.)
 *   2. "Resumen Productos" -> 1 fila por producto con totales y lista de IDs.
 *
 * Uso:
 *   node exportar-productos-variantes.js
 *   node exportar-productos-variantes.js --out=productos-axspen.xlsx
 *   node exportar-productos-variantes.js --status=ACTIVE
 *
 * No requiere instalar paquetes adicionales (genera .xlsx OpenXML nativo).
 * ------------------------------------------------------------------
 */

const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Cargar variables desde .env
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  fs.readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .forEach((line) => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const idx = trimmed.indexOf('=');
        const key = trimmed.slice(0, idx).trim();
        const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (val) process.env[key] = val;
      }
    });
}

const rawStore = process.env.SHOPIFY_STORE || process.env.SHOP || '5mas2r-gt.myshopify.com';
const SHOP = rawStore.includes('.myshopify.com') ? rawStore : `${rawStore}.myshopify.com`;
const API_VERSION = process.env.SHOPIFY_API_VERSION || '2025-01';
let TOKEN = process.env.SHOPIFY_ADMIN_TOKEN || process.env.ACCESS_TOKEN || '';

const outArg = process.argv.find((a) => a.startsWith('--out='));
const statusArg = process.argv.find((a) => a.startsWith('--status='));
const STATUS_FILTER = statusArg ? statusArg.split('=')[1].trim().toUpperCase() : '';
const OUTPUT_FILE = outArg
  ? path.resolve(process.cwd(), outArg.split('=')[1])
  : path.join(__dirname, 'productos-variantes-axspen.xlsx');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpRequest(method, reqPath, body, contentType = 'application/json', skipAuth = false) {
  return new Promise((resolve, reject) => {
    const headers = { 'Content-Type': contentType };
    if (!skipAuth && TOKEN) headers['X-Shopify-Access-Token'] = TOKEN;
    if (body) headers['Content-Length'] = Buffer.byteLength(body);

    const req = https.request(
      `https://${SHOP}${reqPath}`,
      { method, headers },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(data), text: data });
          } catch {
            resolve({ status: res.statusCode, json: null, text: data });
          }
        });
      }
    );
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
  console.log(`Renovando token OAuth para ${SHOP}...`);
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'client_credentials',
  }).toString();

  const res = await httpRequest('POST', '/admin/oauth/access_token', body, 'application/x-www-form-urlencoded', true);
  if (res.status === 200 && res.json && res.json.access_token) {
    TOKEN = res.json.access_token;
    try {
      if (fs.existsSync(envPath)) {
        let envContent = fs.readFileSync(envPath, 'utf8');
        ['SHOPIFY_ADMIN_TOKEN', 'ACCESS_TOKEN'].forEach((k) => {
          const rx = new RegExp(`^(${k}\\s*=\\s*).*$`, 'm');
          if (rx.test(envContent)) envContent = envContent.replace(rx, `$1"${TOKEN}"`);
        });
        fs.writeFileSync(envPath, envContent, 'utf8');
      }
    } catch (err) {
      console.warn('No se pudo actualizar .env con el nuevo token:', err.message);
    }
    return;
  }
  throw new Error(`Fallo al renovar token (${res.status}): ${res.text}`);
}

async function shopifyGraphQL(query, variables = {}) {
  if (!TOKEN) await renewToken();

  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await httpRequest(
      'POST',
      `/admin/api/${API_VERSION}/graphql.json`,
      JSON.stringify({ query, variables })
    );

    if (res.status === 401) {
      await renewToken();
      continue;
    }

    if (res.json && res.json.errors) {
      const throttled = res.json.errors.some((e) => e.extensions && e.extensions.code === 'THROTTLED');
      if (throttled && attempt < 5) {
        await sleep(1500 * (attempt + 1));
        continue;
      }
      throw new Error(`GraphQL Errors: ${JSON.stringify(res.json.errors)}`);
    }

    if (res.status === 200 && res.json && res.json.data) {
      return res.json.data;
    }

    if (attempt < 5) {
      await sleep(1500 * (attempt + 1));
      continue;
    }
    throw new Error(`HTTP ${res.status}: ${res.text.slice(0, 300)}`);
  }
}

function gidToNumericId(gid) {
  if (!gid) return '';
  const parts = String(gid).split('/');
  return parts[parts.length - 1] || '';
}

async function fetchAllProducts() {
  const products = [];
  let cursor = null;
  let page = 0;
  const queryFilter = STATUS_FILTER ? `status:${STATUS_FILTER}` : null;

  while (true) {
    page++;
    const data = await shopifyGraphQL(
      `
      query ($cursor: String, $query: String) {
        products(first: 100, after: $cursor, query: $query) {
          pageInfo {
            hasNextPage
            endCursor
          }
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
              createdAt
              updatedAt
              onlineStoreUrl
              category {
                id
                name
                fullName
              }
              featuredMedia {
                preview {
                  image {
                    url
                  }
                }
              }
              collections(first: 25) {
                edges {
                  node {
                    title
                    handle
                  }
                }
              }
              variants(first: 100) {
                edges {
                  node {
                    id
                    legacyResourceId
                    title
                    sku
                    barcode
                    price
                    compareAtPrice
                    inventoryQuantity
                    availableForSale
                    inventoryPolicy
                    selectedOptions {
                      name
                      value
                    }
                    image {
                      url
                    }
                    inventoryItem {
                      id
                      tracked
                    }
                  }
                }
              }
            }
          }
        }
      }
      `,
      { cursor, query: queryFilter }
    );

    const conn = data.products;
    for (const edge of conn.edges) {
      products.push(edge.node);
    }

    console.log(`Página ${page}: acumulados ${products.length} productos...`);
    if (!conn.pageInfo.hasNextPage) break;
    cursor = conn.pageInfo.endCursor;
    await sleep(120);
  }

  return products;
}

// ============================================================================
// Generador nativo de archivos Excel (.xlsx) OpenXML sin dependencias externas
// ============================================================================

function escapeXml(str) {
  return String(str ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetter(index) {
  let n = index + 1;
  let str = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    str = String.fromCharCode(65 + rem) + str;
    n = Math.floor((n - 1) / 26);
  }
  return str;
}

function buildWorksheetXml(columns, rows) {
  const lastCol = colIndexToLetter(columns.length - 1);
  const totalRows = rows.length + 1;

  const colsXml = columns
    .map((c, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${c.width || 18}" customWidth="1"/>`)
    .join('');

  const xmlParts = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    `<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`,
    `<cols>${colsXml}</cols>`,
    '<sheetData>',
  ];

  // Fila 1: Encabezados (style s="1")
  const headerCells = columns
    .map((col, cIdx) => {
      const ref = `${colIndexToLetter(cIdx)}1`;
      return `<c r="${ref}" s="1" t="inlineStr"><is><t>${escapeXml(col.header)}</t></is></c>`;
    })
    .join('');
  xmlParts.push(`<row r="1" ht="22" customHeight="1">${headerCells}</row>`);

  // Filas de datos
  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const rowNum = rIdx + 2;
    const rowObj = rows[rIdx];
    const cells = [];

    for (let cIdx = 0; cIdx < columns.length; cIdx++) {
      const col = columns[cIdx];
      const val = rowObj[col.key];
      if (val === null || val === undefined || val === '') continue;

      const ref = `${colIndexToLetter(cIdx)}${rowNum}`;
      if (col.type === 'number' && !Number.isNaN(Number(val))) {
        cells.push(`<c r="${ref}" s="2"><v>${Number(val)}</v></c>`);
      } else {
        cells.push(`<c r="${ref}" s="2" t="inlineStr"><is><t xml:space="preserve">${escapeXml(val)}</t></is></c>`);
      }
    }

    xmlParts.push(`<row r="${rowNum}">${cells.join('')}</row>`);
  }

  xmlParts.push('</sheetData>');
  xmlParts.push(`<autoFilter ref="A1:${lastCol}${totalRows}"/>`);
  xmlParts.push('</worksheet>');
  return xmlParts.join('');
}

// Tabla CRC32 para contenedor ZIP estándar
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBuffer(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const rawBuf = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf8');
    const compressedBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // Deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    localParts.push(localHeader, compressedBuf);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + compressedBuf.length;
  }

  const centralBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuffer, eocd]);
}

function writeWorkbookXlsx(filePath, sheets) {
  const contentTypesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    ...sheets.map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    ),
    '</Types>',
  ].join('');

  const rootRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '</Relationships>',
  ].join('');

  const workbookXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '<sheets>',
    ...sheets.map(
      (s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    ),
    '</sheets>',
    '</workbook>',
  ].join('');

  const workbookRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ...sheets.map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    ),
    `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    '</Relationships>',
  ].join('');

  const stylesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<fonts count="2">',
    '<font><sz val="10"/><color rgb="FF1F2937"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10.5"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>',
    '</fonts>',
    '<fills count="3">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FF232020"/><bgColor indexed="64"/></patternFill></fill>',
    '</fills>',
    '<borders count="2">',
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    '<border><left style="thin"><color rgb="FFE5E7EB"/></left><right style="thin"><color rgb="FFE5E7EB"/></right><top style="thin"><color rgb="FFE5E7EB"/></top><bottom style="thin"><color rgb="FFE5E7EB"/></bottom><diagonal/></border>',
    '</borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="3">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    '</cellXfs>',
    '</styleSheet>',
  ].join('');

  const zipFiles = [
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: stylesXml },
    ...sheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: buildWorksheetXml(s.columns, s.rows),
    })),
  ];

  fs.writeFileSync(filePath, createZipBuffer(zipFiles));
}

// ============================================================================
// Ejecución principal
// ============================================================================

async function main() {
  console.log(`Consultando productos y variantes en ${SHOP}...`);
  const products = await fetchAllProducts();

  const variantRows = [];
  const productSummaryRows = [];

  for (const p of products) {
    const productNumericId = p.legacyResourceId || gidToNumericId(p.id);
    const categoryName = p.category ? p.category.fullName || p.category.name : '';
    const featuredImg =
      p.featuredMedia && p.featuredMedia.preview && p.featuredMedia.preview.image
        ? p.featuredMedia.preview.image.url
        : '';
    const collectionsList = (p.collections?.edges || []).map((e) => e.node.title).join(', ');
    const tagsList = (p.tags || []).join(', ');
    const baseProductUrl = p.onlineStoreUrl || `https://${SHOP}/products/${p.handle}`;

    const variants = (p.variants?.edges || []).map((e) => e.node);
    const prices = variants.map((v) => Number(v.price)).filter((n) => !Number.isNaN(n));
    const minPrice = prices.length ? Math.min(...prices) : 0;
    const maxPrice = prices.length ? Math.max(...prices) : 0;
    const variantNumericIds = variants.map((v) => v.legacyResourceId || gidToNumericId(v.id));

    productSummaryRows.push({
      productId: String(productNumericId),
      productGid: p.id,
      title: p.title,
      handle: p.handle,
      status: p.status,
      productType: p.productType || '',
      category: categoryName,
      vendor: p.vendor || '',
      variantCount: variants.length,
      totalInventory: p.totalInventory ?? 0,
      minPrice,
      maxPrice,
      variantTitles: variants.map((v) => v.title).join(', '),
      variantIds: variantNumericIds.join(', '),
      collections: collectionsList,
      tags: tagsList,
      url: baseProductUrl,
      imageUrl: featuredImg,
      createdAt: p.createdAt ? p.createdAt.slice(0, 10) : '',
      updatedAt: p.updatedAt ? p.updatedAt.slice(0, 10) : '',
    });

    for (const v of variants) {
      const variantNumericId = v.legacyResourceId || gidToNumericId(v.id);
      const invItemId = v.inventoryItem ? gidToNumericId(v.inventoryItem.id) : '';
      const opts = v.selectedOptions || [];
      const opt1 = opts[0] ? `${opts[0].name}: ${opts[0].value}` : '';
      const opt2 = opts[1] ? `${opts[1].name}: ${opts[1].value}` : '';
      const opt3 = opts[2] ? `${opts[2].name}: ${opts[2].value}` : '';

      variantRows.push({
        productId: String(productNumericId),
        variantId: String(variantNumericId),
        productGid: p.id,
        variantGid: v.id,
        productTitle: p.title,
        variantTitle: v.title,
        option1: opt1,
        option2: opt2,
        option3: opt3,
        sku: v.sku || '',
        barcode: v.barcode || '',
        price: v.price !== null && v.price !== undefined ? Number(v.price) : '',
        compareAtPrice: v.compareAtPrice ? Number(v.compareAtPrice) : '',
        inventoryQuantity: v.inventoryQuantity ?? 0,
        availableForSale: v.availableForSale ? 'Sí' : 'No',
        productStatus: p.status,
        productType: p.productType || '',
        category: categoryName,
        vendor: p.vendor || '',
        collections: collectionsList,
        tags: tagsList,
        handle: p.handle,
        variantUrl: `${baseProductUrl}?variant=${variantNumericId}`,
        imageUrl: (v.image && v.image.url) || featuredImg,
        inventoryItemId: String(invItemId),
        createdAt: p.createdAt ? p.createdAt.slice(0, 10) : '',
        updatedAt: p.updatedAt ? p.updatedAt.slice(0, 10) : '',
      });
    }
  }

  const variantColumns = [
    { key: 'productId', header: 'ID Producto', width: 18 },
    { key: 'variantId', header: 'ID Variante', width: 18 },
    { key: 'productTitle', header: 'Producto', width: 36 },
    { key: 'variantTitle', header: 'Variante / Talla', width: 18 },
    { key: 'sku', header: 'SKU', width: 18 },
    { key: 'barcode', header: 'Código de Barras', width: 18 },
    { key: 'price', header: 'Precio', width: 14, type: 'number' },
    { key: 'compareAtPrice', header: 'Precio Comparación', width: 18, type: 'number' },
    { key: 'inventoryQuantity', header: 'Stock', width: 12, type: 'number' },
    { key: 'availableForSale', header: 'Disponible', width: 13 },
    { key: 'productStatus', header: 'Estado Producto', width: 16 },
    { key: 'option1', header: 'Opción 1', width: 18 },
    { key: 'option2', header: 'Opción 2', width: 18 },
    { key: 'option3', header: 'Opción 3', width: 18 },
    { key: 'productType', header: 'Tipo de Producto', width: 20 },
    { key: 'category', header: 'Categoría', width: 28 },
    { key: 'vendor', header: 'Proveedor', width: 16 },
    { key: 'collections', header: 'Colecciones', width: 32 },
    { key: 'tags', header: 'Etiquetas (Tags)', width: 30 },
    { key: 'handle', header: 'Handle', width: 28 },
    { key: 'productGid', header: 'GID Producto', width: 34 },
    { key: 'variantGid', header: 'GID Variante', width: 36 },
    { key: 'inventoryItemId', header: 'ID Inventory Item', width: 18 },
    { key: 'variantUrl', header: 'URL Variante', width: 45 },
    { key: 'imageUrl', header: 'URL Imagen', width: 45 },
    { key: 'createdAt', header: 'Fecha Creación', width: 15 },
    { key: 'updatedAt', header: 'Última Actualización', width: 18 },
  ];

  const summaryColumns = [
    { key: 'productId', header: 'ID Producto', width: 18 },
    { key: 'title', header: 'Producto', width: 36 },
    { key: 'status', header: 'Estado', width: 14 },
    { key: 'variantCount', header: 'Cant. Variantes', width: 16, type: 'number' },
    { key: 'totalInventory', header: 'Stock Total', width: 14, type: 'number' },
    { key: 'minPrice', header: 'Precio Mín', width: 14, type: 'number' },
    { key: 'maxPrice', header: 'Precio Máx', width: 14, type: 'number' },
    { key: 'variantTitles', header: 'Tallas / Variantes', width: 28 },
    { key: 'variantIds', header: 'IDs de Variantes', width: 42 },
    { key: 'productType', header: 'Tipo de Producto', width: 20 },
    { key: 'category', header: 'Categoría', width: 28 },
    { key: 'vendor', header: 'Proveedor', width: 16 },
    { key: 'collections', header: 'Colecciones', width: 32 },
    { key: 'tags', header: 'Etiquetas (Tags)', width: 30 },
    { key: 'handle', header: 'Handle', width: 28 },
    { key: 'productGid', header: 'GID Producto', width: 34 },
    { key: 'url', header: 'URL Producto', width: 42 },
    { key: 'imageUrl', header: 'URL Imagen', width: 42 },
    { key: 'createdAt', header: 'Fecha Creación', width: 15 },
    { key: 'updatedAt', header: 'Última Actualización', width: 18 },
  ];

  writeWorkbookXlsx(OUTPUT_FILE, [
    { name: 'Variantes', columns: variantColumns, rows: variantRows },
    { name: 'Resumen Productos', columns: summaryColumns, rows: productSummaryRows },
  ]);

  console.log('\n======================================================');
  console.log(`Excel generado exitosamente: ${OUTPUT_FILE}`);
  console.log(`Total productos: ${productSummaryRows.length}`);
  console.log(`Total variantes: ${variantRows.length}`);
  console.log('======================================================');
}

main().catch((err) => {
  console.error('Error al exportar productos:', err.message);
  process.exit(1);
});

