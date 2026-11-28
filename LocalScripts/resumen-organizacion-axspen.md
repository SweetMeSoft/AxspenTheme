# Resumen Organización Catálogo Axspen

- **Tienda:** `5mas2r-gt.myshopify.com` | **Fecha:** 2026-11-17 04:36:43 | **Última corrida:** `APPLY` (`--templates --inventory --theme-links --apply`) -> `PartiallyCompleted`
- **Catálogo:** 653 productos · 3194 variantes · 44 colecciones

| Módulo | Flag | Estado | Pendientes | Aplicados | Fallidos | Omitidos | Ejemplo / Detalle |
|---|---|---|---:|---:|---:|---:|---|
| Opciones y Tallas Linked | `--options` | Pending (Dry-Run) | 143 | 0 | 0 | 7 | "Selecciona la talla" -> "Talla" (jean-masculino-axspen-8) |
| Títulos de Producto | `--titles` | Completed | 0 | 582 | 0 | 0 | "camiseta 11" -> "Camiseta 11" |
| Vendor ("Axspen") | `--vendors` | Completed | 0 | 484 | 0 | 0 | "Mi tienda" -> "Axspen" |
| Product Type y Categoría | `--types` | Pending (Dry-Run) | 653 | 0 | 0 | 0 | camiseta 11: type "(vacío)" -> "Camisetas" |
| Tags Normalizados | `--tags` | Completed | 0 | 493 | 0 | 0 | top-tb-62: 3 -> 2 tags |
| Precios y Compare-At | `--prices` | Pending (Dry-Run) | 603 | 0 | 0 | 0 | Jean masculino Axspen-6 [28]: 100000.00 -> 100000.00 (CA->null) |
| SKUs Únicos por Variante | `--skus` | Pending (Dry-Run) | 513 | 0 | 0 | 0 | Jean dama Skinny Ax-2506 [12]: ax-2506 -> AX-2506-12 |
| Templates de Producto | `--templates` | Completed | 0 | 298 | 0 | 0 | "plantilla-skinny-hombre" -> "" (jean-masculino-axspen-8) |
| Handles (sin redirects) | `--handles` | Pending (Dry-Run) | 141 | 0 | 0 | 0 | jean-masculino-axspen-8 -> jean-masculino-ax-6 (ref(8->6)) |
| Metafield tallas_disponibles | `--tallas-disponibles` | Pending (Dry-Run) | 430 | 0 | 0 | 182 | camiseta-11: (vacío) -> ["XS","S","M","L"] |
| Inventario Negativo -> 0 | `--inventory` | Failed | 128 | 0 | 128 | 0 | Jean Masculino AX-6 [38]: -1 -> 0 (faltan scopes) |
| Smart Collections | `--collections` | Pending (Dry-Run) | 25 | 0 | 0 | 0 | Crear "wide-leg" |
| Links Rotos del Tema | `--theme-links` | Completed | 0 | 4 | 0 | 0 | shopify://collections/blusas -> shopify://collections/blusas-y-camis |

**Bloqueos / Errores:** [--inventory] Faltan permisos en Shopify Admin API: read_inventory, write_inventory, read_locations. Actívalos en Configuración > Apps y canales de venta > Desarrollar apps y reintenta --inventory --apply.
**Historial Aplicado:** 2026-11-17 04:07 (--tags:486/486(err=0)) | 2026-11-17 04:14 (--tags:7/7(err=0)) | 2026-11-17 04:24 (--titles:582/582(err=0)) | 2026-11-17 04:32 (--vendors:484/484(err=0)) | 2026-11-17 04:36 (--templates:298/298(err=0), --inventory:0/128(err=128), --theme-links:4/4(err=0))
**Revisión Manual:** Duplicados ACTIVE (ZPK05 (x2), ZPK04 (x2), B1813 (x2), AX-3174 (x2)) · DRAFT con stock>0 (38) · Sin imagen_de_tallaje (358) · Colecciones vacías intactas (0)
**Uso por pasos:** `node organizar-catalogo-axspen.js --titles --apply` · `--tags --apply` · `--collections --apply` · `--theme-links --apply` · `--all --apply`
