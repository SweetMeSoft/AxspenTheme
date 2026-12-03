(() => {
  if (window.axspenBuildYourLookInitialized) return;
  window.axspenBuildYourLookInitialized = true;

  const rootSelector = "[data-build-your-look]";
  const states = new WeakMap();
  const cartOfferSelector = "[data-cart-complete-look]";
  const cartOfferStates = new WeakMap();
  const cartAutoLineSelector = "[data-cart-look-auto-line]";
  const warnedInvalidTypePairs = new Set();
  let autoConversionPromise = null;
  let autoConversionQueued = false;
  const normalize = (value) => String(value ?? "").trim().toLocaleLowerCase();
  const optionKey = (index) => `option${index + 1}`;

  function findProductOptionIndex(bundleOptionName, productTitle, productOptions) {
    const suffix = String(bundleOptionName)
      .slice(String(productTitle).length)
      .trim()
      .replace(/^[\s([{:-]+/, "")
      .replace(/[\s)\]}:]+$/, "");
    const normalizedSuffix = normalize(suffix);
    if (!normalizedSuffix) return productOptions.length === 1 ? 0 : -1;

    const matchedIndex = productOptions.findIndex((option) => {
      const normalizedOption = normalize(option);
      return (
        normalizedOption === normalizedSuffix ||
        normalizedSuffix.includes(normalizedOption) ||
        normalizedOption.includes(normalizedSuffix)
      );
    });

    return matchedIndex === -1 && productOptions.length === 1 ? 0 : matchedIndex;
  }

  function getBundleOptionMappings(bundleOptions, productTitle, productOptions) {
    const title = normalize(productTitle);
    const mappings = [];
    const seenProductOptions = new Set();
    let valid = true;

    bundleOptions.forEach((bundleOption, bundleIndex) => {
      if (!normalize(bundleOption).startsWith(title)) return;

      const productOptionIndex = findProductOptionIndex(
        bundleOption,
        productTitle,
        productOptions
      );
      if (
        productOptionIndex === -1 ||
        seenProductOptions.has(productOptionIndex)
      ) {
        valid = false;
        return;
      }

      seenProductOptions.add(productOptionIndex);
      mappings.push({ bundleIndex, productOptionIndex });
    });

    return { mappings, valid };
  }

  function getUnexposedOptionIndexes(productOptions, mappings, hasOnlyDefaultVariant) {
    if (hasOnlyDefaultVariant) return [];

    const exposedOptionIndexes = new Set(
      mappings.map((mapping) => mapping.productOptionIndex)
    );
    return productOptions
      .map((_, index) => index)
      .filter((index) => !exposedOptionIndexes.has(index));
  }

  function mapLookBundleOptions({
    bundleOptions,
    currentTitle,
    currentProductOptions,
    currentHasOnlyDefaultVariant,
    complementTitle,
    complementOptions,
    complementHasOnlyDefaultVariant,
  }) {
    const current = getBundleOptionMappings(
      bundleOptions,
      currentTitle,
      currentProductOptions
    );
    const complement = getBundleOptionMappings(
      bundleOptions,
      complementTitle,
      complementOptions
    );
    const currentExpectedOptionCount = currentHasOnlyDefaultVariant
      ? 0
      : currentProductOptions.length;
    const currentProductOptionIndexes = new Set(
      current.mappings.map((mapping) => mapping.productOptionIndex)
    );
    const bundleIndexes = [
      ...current.mappings,
      ...complement.mappings,
    ].map((mapping) => mapping.bundleIndex);
    const allBundleOptionsMapped =
      bundleIndexes.length === bundleOptions.length &&
      new Set(bundleIndexes).size === bundleIndexes.length;

    return {
      current: current.mappings,
      complement: complement.mappings,
      complementFixedOptionIndexes: getUnexposedOptionIndexes(
        complementOptions,
        complement.mappings,
        complementHasOnlyDefaultVariant
      ),
      valid:
        current.valid &&
        complement.valid &&
        current.mappings.length === currentExpectedOptionCount &&
        current.mappings.length <= 2 &&
        complement.mappings.length <= 1 &&
        (!complementHasOnlyDefaultVariant ||
          complement.mappings.length === 0) &&
        currentProductOptionIndexes.size === current.mappings.length &&
        allBundleOptionsMapped &&
        bundleOptions.length <= 3,
    };
  }

  function variantMatchesBundleOptionMappings(bundleVariant, productVariant, mappings) {
    return mappings.every(({ bundleIndex, productOptionIndex }) => {
      const bundleValue = variantOption(bundleVariant, bundleIndex);
      const productValue = variantOption(productVariant, productOptionIndex);
      return (
        bundleValue !== null &&
        productValue !== null &&
        String(bundleValue) === String(productValue)
      );
    });
  }

  function variantMatchesFixedOptions(
    variant,
    fixedOptionIndexes,
    fixedVariant,
    fixedVariantProductId,
    productId
  ) {
    if (fixedOptionIndexes.length === 0) return true;
    if (
      !fixedVariant ||
      String(fixedVariantProductId) !== String(productId)
    ) {
      return false;
    }

    return fixedOptionIndexes.every((optionIndex) => {
      const value = variantOption(variant, optionIndex);
      const fixedValue = variantOption(fixedVariant, optionIndex);
      return (
        value !== null &&
        fixedValue !== null &&
        String(value) === String(fixedValue)
      );
    });
  }

  function hasFixedOptionsReference(
    fixedOptionIndexes,
    fixedVariant,
    fixedVariantProductId,
    productId
  ) {
    return (
      fixedOptionIndexes.length === 0 ||
      Boolean(
        fixedVariant &&
          String(fixedVariantProductId) === String(productId)
      )
    );
  }

  function variantOption(variant, index) {
    return variant?.[optionKey(index)] ?? variant?.options?.[index] ?? null;
  }

  function getLookProductTypeGroup(productType) {
    const type = normalize(productType);
    if (type === "superior" || type === "chaqueta") return "arriba";
    if (type === "inferior") return "abajo";
    return null;
  }

  function isValidLookProductTypePair(firstType, secondType) {
    const firstGroup = getLookProductTypeGroup(firstType);
    const secondGroup = getLookProductTypeGroup(secondType);
    return (
      (firstGroup === "arriba" && secondGroup === "abajo") ||
      (firstGroup === "abajo" && secondGroup === "arriba")
    );
  }

  function warnInvalidLookProductTypePair(context, firstType, secondType, identity) {
    if (isValidLookProductTypePair(firstType, secondType)) return;
    const warningKey = [
      context,
      identity,
      [normalize(firstType), normalize(secondType)].sort().join("|"),
    ].join(":");
    if (warnedInvalidTypePairs.has(warningKey)) return;

    warnedInvalidTypePairs.add(warningKey);
    console.warn(
      `[Build your look] ${context}: se requiere una prenda Superior o Chaqueta y una Inferior; se recibió "${String(firstType || "sin tipo")}" + "${String(secondType || "sin tipo")}".`
    );
  }

  function getFixedOptionLabels(productOptions, fixedOptionIndexes, fixedVariant) {
    return fixedOptionIndexes
      .map((index) => {
        const name = String(productOptions[index] ?? "").trim();
        const value = variantOption(fixedVariant, index);
        return name && value != null && String(value).trim()
          ? `${name}: ${String(value)}`
          : "";
      })
      .filter(Boolean)
      .join(" · ");
  }

  function isProductVariantEligible(productExcluded, variant) {
    if (productExcluded) return false;

    const price = Number(variant?.price);
    const compareAtPrice = Number(variant?.compare_at_price);
    return (
      variant?.compare_at_price == null ||
      !Number.isFinite(price) ||
      !Number.isFinite(compareAtPrice) ||
      compareAtPrice <= price
    );
  }

  function uniqueOptionValues(variants, index) {
    const values = [...new Set(
      variants
        .map((variant) => variantOption(variant, index))
        .filter((value) => value !== null && value !== "")
        .map(String)
    )];

    return values.every((value) => /^\d+(?:\.\d+)?$/.test(value))
      ? values.sort((first, second) => Number(first) - Number(second))
      : values;
  }

  function formatMoney(amount) {
    if (typeof window.btyFormatPrice === "function") {
      return window.btyFormatPrice(amount);
    }

    const currency = window.Shopify?.currency?.active || "COP";
    return new Intl.NumberFormat(document.documentElement.lang || "es-CO", {
      style: "currency",
      currency,
    }).format(Number(amount) / 100);
  }

  function updateImage(item, variant, imageSelector = ".build-your-look__image") {
    if (!item) return;
    const imageSource = variant?.featured_image?.src || variant?.featured_image;
    const image = item.querySelector(imageSelector);
    if (image && imageSource) image.src = imageSource;
  }

  function cartEndpoint(path) {
    const root = window.Shopify?.routes?.root || "/";
    return `${root.endsWith("/") ? root : `${root}/`}${path}`;
  }

  async function requestCartJson(path, options = {}) {
    const response = await fetch(cartEndpoint(path), options);
    let data;

    try {
      data = await response.json();
    } catch (error) {
      throw new Error(`Respuesta inválida al solicitar ${path}.`);
    }

    if (!response.ok || data.status) {
      const error = new Error(
        data.description || data.message || `No se pudo completar ${path}.`
      );
      error.status = !response.ok
        ? response.status || Number(data.status) || undefined
        : Number(data.status) || response.status || undefined;
      throw error;
    }

    return data;
  }

  function isStockError(error) {
    return (
      error?.status === 422 &&
      /\b(agotad[oa]s?|sold out|out of stock|stock|inventory|inventario|requested quantity)\b/i.test(
        error.message || ""
      )
    );
  }

  function normalizeProperties(properties) {
    return JSON.stringify(
      Object.entries(properties || {}).sort(([first], [second]) =>
        first.localeCompare(second)
      )
    );
  }

  function findLooseCartLine(cart, config) {
    const lines = Array.isArray(cart.items) ? cart.items : [];
    const expectedProperties = normalizeProperties(config.lineProperties);
    const isMatchingLooseLine = (line) =>
      !line.parent_relationship &&
      !line.item_components &&
      String(line.product_id) === String(config.lineProductId) &&
      String(line.variant_id) === String(config.lineVariant?.id) &&
      normalizeProperties(line.properties) === expectedProperties;

    return (
      lines.find((line) => line.key === config.lineKey && isMatchingLooseLine(line)) ||
      lines.find(isMatchingLooseLine)
    );
  }

  async function rollbackBundleAddition(addedBundleItem) {
    const addedQuantity = Number(addedBundleItem?.quantity);
    if (
      !addedBundleItem?.key ||
      !Number.isSafeInteger(addedQuantity) ||
      addedQuantity < 1
    ) {
      throw new Error("No se pudo identificar la línea del bundle para revertirla.");
    }

    await requestCartJson("cart/change.js", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        id: addedBundleItem.key,
        quantity: addedQuantity - 1,
      }),
    });
  }

  async function restoreLooseCartLine(sourceLine, originalQuantity, config) {
    const cart = await requestCartJson("cart.js", {
      headers: { Accept: "application/json" },
    });
    const currentLine = findLooseCartLine(cart, config);

    if (currentLine?.key) {
      if (Number(currentLine.quantity) >= originalQuantity) return;
      await requestCartJson("cart/change.js", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          id: currentLine.key,
          quantity: originalQuantity,
        }),
      });
      return;
    }

    const item = {
      id: sourceLine.variant_id,
      quantity: originalQuantity,
    };
    if (Object.keys(sourceLine.properties || {}).length > 0) {
      item.properties = sourceLine.properties;
    }
    const sellingPlanId = Number(
      sourceLine.selling_plan_allocation?.selling_plan?.id
    );
    if (Number.isSafeInteger(sellingPlanId) && sellingPlanId > 0) {
      item.selling_plan = sellingPlanId;
    }

    await requestCartJson("cart/add.js", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ items: [item] }),
    });
  }

  async function addBundleVariantToCart(bundleVariantId, cartContext) {
    const payload = {
      items: [{ id: bundleVariantId, quantity: 1 }],
    };
    if (cartContext) addCartSectionsToPayload(payload, cartContext);

    return requestCartJson("cart/add.js", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
  }

  function findAddedBundleItem(addResult, bundleVariantId) {
    return (addResult.items || []).find(
      (line) => String(line.variant_id || line.id) === String(bundleVariantId)
    );
  }

  function getCartPageSection() {
    return (
      document.getElementById("shopify-section-cart-items") ||
      document.querySelector(".cart-content")?.closest('[id^="shopify-section-"]') ||
      document.querySelector("cart-items")?.closest('[id^="shopify-section-"]') ||
      null
    );
  }

  function getCartRefreshContext() {
    const cartDrawer = document.querySelector("cart-drawer");
    const sideCart = document.querySelector(".side-cart");
    const pageSection = getCartPageSection();
    const pageSectionId = pageSection?.id.replace(/^shopify-section-/, "");
    return { cartDrawer, sideCart, pageSection, pageSectionId };
  }

  function getCartSectionIds(context) {
    const sectionIds = [];
    const { cartDrawer, sideCart, pageSectionId } = context;

    if (typeof cartDrawer?.getSectionsToRender === "function") {
      cartDrawer
        .getSectionsToRender()
        .forEach((section) => sectionIds.push(section.section || section.id));
    } else if (sideCart) {
      sectionIds.push("side-cart", "cart-count");
    }
    if (pageSectionId) sectionIds.push(pageSectionId);

    return [...new Set(sectionIds.filter(Boolean))];
  }

  function addCartSectionsToPayload(payload, context) {
    const sectionIds = getCartSectionIds(context);
    if (sectionIds.length > 0) {
      payload.sections = sectionIds;
      payload.sections_url = window.routes?.cart_url || "/cart";
    }
  }

  async function ensureCartResponseSections(result, context) {
    const missingSections = getCartSectionIds(context).filter(
      (sectionId) => !result.sections?.[sectionId]
    );
    if (missingSections.length === 0) return result;

    try {
      const cartUrl = window.routes?.cart_url || "/cart";
      const separator = cartUrl.includes("?") ? "&" : "?";
      const response = await fetch(
        `${cartUrl}${separator}sections=${encodeURIComponent(
          missingSections.join(",")
        )}`,
        { headers: { Accept: "application/json" } }
      );
      const sections = await response.json();
      if (!response.ok || !sections) {
        throw new Error("No se pudieron solicitar las secciones actualizadas.");
      }
      if (missingSections.some((sectionId) => !sections[sectionId])) {
        throw new Error("La respuesta no incluyó todas las secciones solicitadas.");
      }

      result.sections = { ...result.sections, ...sections };
    } catch (error) {
      console.error(
        "[Build your look] Se actualizó el carrito, pero no se pudieron obtener sus secciones:",
        error
      );
      result.cartSectionsUnavailable = true;
    }

    return result;
  }

  function refreshCartUI(
    result,
    context,
    allowSyncFallback = false,
    openDrawer = true
  ) {
    const { cartDrawer, sideCart, pageSection, pageSectionId } = context;
    let pageUpdated = false;
    try {
      if (
        typeof window.publish === "function" &&
        window.PUB_SUB_EVENTS?.cartUpdate
      ) {
        window.publish(window.PUB_SUB_EVENTS.cartUpdate, {
          source: "build-your-look",
        });
      }

      if (pageSection && pageSectionId) {
        const sectionHtml = result.sections?.[pageSectionId];
        if (!sectionHtml) throw new Error("No llegó la sección actualizada del carrito.");
        const parsedSection = new DOMParser().parseFromString(sectionHtml, "text/html");
        const updatedSection = parsedSection.getElementById(pageSection.id);
        if (!updatedSection) throw new Error("No se encontró la sección actualizada del carrito.");
        pageSection.innerHTML = updatedSection.innerHTML;
        pageUpdated = true;
      }

      if (typeof cartDrawer?.renderContents === "function" && result.sections) {
        const requiredSections = cartDrawer
          .getSectionsToRender()
          .map((section) => section.section || section.id);
        if (!requiredSections.every((section) => result.sections[section])) {
          throw new Error("No llegaron todas las secciones del drawer.");
        }
        cartDrawer.renderContents(
          result,
          openDrawer ? undefined : { open: false }
        );
        document.dispatchEvent(new CustomEvent("cart:updated", { bubbles: true }));
        return;
      }

      if (
        sideCart &&
        typeof window.actualizarContenidoCarrito === "function" &&
        result.sections?.["side-cart"] &&
        result.sections?.["cart-count"]
      ) {
        window.actualizarContenidoCarrito(result.sections, openDrawer);
        return;
      }

      if (pageUpdated && !cartDrawer && !sideCart) {
        document.dispatchEvent(new CustomEvent("cart:updated", { bubbles: true }));
        return;
      }

      if (allowSyncFallback && typeof window.sincronizarCarrito === "function") {
        window.sincronizarCarrito(true);
        return;
      }

      throw new Error("No se pudo actualizar la interfaz del carrito.");
    } catch (error) {
      console.error("[Completa tu look] No se pudo refrescar el carrito:", error);
      window.location.href = window.routes?.cart_url || "/cart";
    }
  }

  function parseAutoLineConfigs() {
    return Array.from(document.querySelectorAll(cartAutoLineSelector), (element) => {
      try {
        return JSON.parse(element.textContent);
      } catch (error) {
        console.error("[Completa tu look] Configuración de línea inválida:", error);
        return null;
      }
    }).filter(Boolean);
  }

  function cartLineFromConfig(config) {
    return {
      key: config.lineKey,
      product_id: config.lineProductId,
      variant_id: config.lineVariant?.id,
      quantity: Number(config.lineQuantity),
      properties: config.lineProperties || {},
      selling_plan_allocation: config.lineSellingPlanAllocation || null,
      parent_relationship: config.lineHasParentRelationship ? {} : null,
      item_components: config.lineHasItemComponents ? [{}] : null,
    };
  }

  function getProductLookConfig(productId) {
    const root = Array.from(document.querySelectorAll(rootSelector)).find(
      (element) => String(element.dataset.currentProductId) === String(productId)
    );
    if (!root) return null;

    try {
      return {
        root,
        config: JSON.parse(
          root.querySelector("[data-build-your-look-config]")?.textContent || "{}"
        ),
      };
    } catch (error) {
      console.error("[Build your look] Configuración de producto inválida:", error);
      return null;
    }
  }

  function cartItemVariant(item, fallbackVariant = {}) {
    const variant = {
      ...fallbackVariant,
      id: item.variant_id || item.id,
      price: item.price ?? item.final_price ?? fallbackVariant.price,
      compare_at_price:
        item.compare_at_price ?? fallbackVariant.compare_at_price,
    };
    const optionValues =
      item.variant_options ||
      item.options_with_values?.map((option) => option.value) ||
      [];
    optionValues.forEach((value, index) => {
      variant[optionKey(index)] = value;
    });
    return variant;
  }

  function configFromAddedCartItem(item) {
    const productId = item.product_id;
    const productLook = getProductLookConfig(productId);
    const productConfig = productLook?.config;
    const variantId = item.variant_id || item.id;
    const variantIndex = productConfig?.currentVariantIds
      ?.map(String)
      .indexOf(String(variantId));
    const compareAtPrice =
      variantIndex >= 0
        ? productConfig.currentVariantCompareAtPrices?.[variantIndex]
        : item.compare_at_price;
    const itemPrice = Number(item.price ?? item.final_price);
    const lineIsBundleRelated =
      Boolean(item.parent_relationship || item.item_components) ||
      String(productId) === String(productConfig?.bundleId);
    const optionsWithValues = item.options_with_values || [];

    return {
      lineKey: item.key,
      lineProductId: productId,
      lineProductTitle:
        productConfig?.currentTitle || item.product_title || item.title,
      lineProductType:
        productConfig?.currentProductType || item.product_type || "",
      lineProductOptions:
        productConfig?.currentProductOptions ||
        optionsWithValues.map((option) => option.name),
      lineHasOnlyDefaultVariant:
        productConfig?.currentProductHasOnlyDefaultVariant ??
        Boolean(item.product_has_only_default_variant),
      lineVariant: cartItemVariant(item, {
        price: itemPrice,
        compare_at_price: compareAtPrice,
      }),
      lineProperties: item.properties || {},
      lineSellingPlanAllocation: item.selling_plan_allocation || null,
      lineQuantity: Number(item.quantity),
      lineHasParentRelationship: Boolean(item.parent_relationship),
      lineHasItemComponents: Boolean(item.item_components),
      lineIsBundleRelated,
      lineProductExcluded: Boolean(productConfig?.currentProductExcluded),
      lineIsEligible: isProductVariantEligible(
        productConfig?.currentProductExcluded,
        { price: itemPrice, compare_at_price: compareAtPrice }
      ),
      lineIsSourceEligible: Boolean(
        productConfig?.complementId &&
          productConfig?.bundleId &&
          productConfig?.bundleAvailable &&
          isProductVariantEligible(
            productConfig?.currentProductExcluded,
            { price: itemPrice, compare_at_price: compareAtPrice }
          ) &&
          !lineIsBundleRelated
      ),
      complementId: productConfig?.complementId ?? null,
      complementTitle: productConfig?.complementTitle ?? null,
      complementProductType: productConfig?.complementProductType ?? null,
      bundleId: productConfig?.bundleId ?? null,
      bundleAvailable: Boolean(productConfig?.bundleAvailable),
      bundleOptions: productConfig?.bundleOptions || [],
      bundleVariants: productConfig?.bundleVariants || [],
      complementOptions: productConfig?.complementOptions || [],
      complementHasOnlyDefaultVariant: Boolean(
        productConfig?.complementHasOnlyDefaultVariant
      ),
      fixedComplementVariant: productConfig?.fixedComplementVariant || null,
      fixedComplementVariantProductId:
        productConfig?.fixedComplementVariantProductId ?? null,
    };
  }

  function recordsFromLineConfigs(configs) {
    const recordsByKey = new Map();
    configs.forEach((config) => {
      if (!config.lineKey || recordsByKey.has(String(config.lineKey))) return;
      recordsByKey.set(String(config.lineKey), {
        config,
        line: cartLineFromConfig(config),
      });
    });
    return Array.from(recordsByKey.values());
  }

  function recordsWithAddedCartItems(configs, addedItems) {
    const recordsByKey = new Map(
      recordsFromLineConfigs(configs).map((record) => [
        String(record.config.lineKey),
        record,
      ])
    );
    const addedKeys = new Set();

    addedItems.forEach((item) => {
      if (!item.key) return;

      const key = String(item.key);
      let record = recordsByKey.get(key);
      if (record) {
        record.line = item;
        const addedLineIsBundleRelated = Boolean(
          item.parent_relationship || item.item_components
        );
        const updatedLineVariant = cartItemVariant(
          item,
          record.config.lineVariant || {}
        );
        const lineIsEligible = isProductVariantEligible(
          record.config.lineProductExcluded,
          updatedLineVariant
        );
        Object.assign(record.config, {
          lineKey: item.key,
          lineProductId: item.product_id,
          lineVariant: updatedLineVariant,
          lineProperties: item.properties || {},
          lineSellingPlanAllocation: item.selling_plan_allocation || null,
          lineQuantity: Number(item.quantity),
          lineIsBundleRelated:
            record.config.lineIsBundleRelated || addedLineIsBundleRelated,
          lineIsEligible,
          lineIsSourceEligible:
            record.config.lineIsSourceEligible &&
            lineIsEligible &&
            !addedLineIsBundleRelated,
        });
      } else {
        record = {
          config: configFromAddedCartItem(item),
          line: item,
        };
        recordsByKey.set(key, record);
      }

      addedKeys.add(key);
    });

    return {
      records: Array.from(recordsByKey.values()),
      addedKeys,
    };
  }

  function findPairCandidate(records, requiredLineKeys = null) {
    const eligibleRecords = records.filter(
      (record) =>
        record.line &&
        Number(record.line.quantity) > 0 &&
        !record.config.lineIsBundleRelated
    );

    for (let firstIndex = 0; firstIndex < eligibleRecords.length; firstIndex += 1) {
      for (
        let secondIndex = firstIndex + 1;
        secondIndex < eligibleRecords.length;
        secondIndex += 1
      ) {
        const first = eligibleRecords[firstIndex];
        const second = eligibleRecords[secondIndex];
        const pairCandidates = [];

        if (
          first.config.complementId &&
          String(first.config.complementId) === String(second.config.lineProductId)
        ) {
          pairCandidates.push([first, second]);
        }
        if (
          second.config.complementId &&
          String(second.config.complementId) === String(first.config.lineProductId)
        ) {
          pairCandidates.push([second, first]);
        }

        for (const [source, complement] of pairCandidates) {
          if (
            requiredLineKeys &&
            !requiredLineKeys.has(String(source.config.lineKey)) &&
            !requiredLineKeys.has(String(complement.config.lineKey))
          ) {
            continue;
          }

          const bundleVariant = findPairBundleVariant(source.config, complement.config);
          if (bundleVariant) return { source, complement, bundleVariant };
        }
      }
    }

    return null;
  }

  function ensureCartAutoLoadingStyles() {
    if (document.getElementById("cart-look-auto-loading-styles") || !document.head) {
      return;
    }

    const style = document.createElement("style");
    style.id = "cart-look-auto-loading-styles";
    style.textContent = `
      .cart-look-auto-loading[hidden] { display: none !important; }
      .cart-look-auto-loading {
        align-items: center;
        background: rgb(var(--color-background, 255, 255, 255));
        border: 1px solid rgba(var(--color-foreground, 18, 18, 18), .14);
        border-radius: 4px;
        box-shadow: 0 2px 8px rgba(0, 0, 0, .08);
        color: rgb(var(--color-foreground, 18, 18, 18));
        display: flex;
        font-size: 12px;
        font-weight: 600;
        gap: 8px;
        justify-content: center;
        padding: 8px 12px;
        z-index: 2;
      }
      .cart-look-auto-loading::before {
        animation: cart-look-auto-spin .8s linear infinite;
        border: 2px solid currentColor;
        border-right-color: transparent;
        border-radius: 50%;
        content: "";
        height: 12px;
        width: 12px;
      }
      .cart-look-auto-building { pointer-events: none; }
      .side-cart .product-item.cart-look-auto-building .product-info,
      .cart-item.cart-look-auto-building .cart-item__details,
      .cart-content .product-item.cart-look-auto-building .card-item-info {
        position: relative;
      }
      .side-cart .product-item.cart-look-auto-building .cart-look-auto-loading,
      .cart-item.cart-look-auto-building .cart-look-auto-loading,
      .cart-content .product-item.cart-look-auto-building .cart-look-auto-loading {
        left: 50%;
        position: absolute;
        top: 50%;
        transform: translate(-50%, -50%);
        white-space: nowrap;
      }
      .side-cart .product-item.cart-look-auto-building > .product-image,
      .side-cart .product-item.cart-look-auto-building .product-info > :not(.cart-look-auto-loading),
      .cart-item.cart-look-auto-building > td:not(.cart-item__details),
      .cart-item.cart-look-auto-building .cart-item__details > :not(.cart-look-auto-loading),
      .cart-content .product-item.cart-look-auto-building > td:not(.td-product-details),
      .cart-content .product-item.cart-look-auto-building .card-item-info > :not(.cart-look-auto-loading) {
        opacity: .3;
      }
      @keyframes cart-look-auto-spin { to { transform: rotate(360deg); } }
    `;
    document.head.append(style);
  }

  function setPairLoadingState(pair, isLoading) {
    if (isLoading) ensureCartAutoLoadingStyles();

    const lineKeys = new Set([
      String(pair.source.config.lineKey),
      String(pair.complement.config.lineKey),
    ]);

    document.querySelectorAll(cartAutoLineSelector).forEach((element) => {
      let config;
      try {
        config = JSON.parse(element.textContent);
      } catch (error) {
        return;
      }
      if (!lineKeys.has(String(config.lineKey))) return;

      const row = element.closest(".product-item, .cart-item");
      if (!row) return;

      row.classList.toggle("cart-look-auto-building", isLoading);
      if (isLoading) {
        row.setAttribute("aria-busy", "true");
      } else {
        row.removeAttribute("aria-busy");
      }
      row.querySelectorAll("[data-cart-look-auto-loading]").forEach((status) => {
        status.hidden = !isLoading;
      });
    });
  }

  function findPairBundleVariant(sourceConfig, complementConfig) {
    if (
      !isValidLookProductTypePair(
        sourceConfig.lineProductType,
        complementConfig.lineProductType
      )
    ) {
      warnInvalidLookProductTypePair(
        "Conversión automática",
        sourceConfig.lineProductType,
        complementConfig.lineProductType,
        `${sourceConfig.lineProductId}:${complementConfig.lineProductId}`
      );
      return null;
    }

    if (
      !isProductVariantEligible(
        sourceConfig.lineProductExcluded,
        sourceConfig.lineVariant
      ) ||
      !isProductVariantEligible(
        complementConfig.lineProductExcluded,
        complementConfig.lineVariant
      ) ||
      !sourceConfig.bundleAvailable ||
      !sourceConfig.bundleId
    ) {
      return null;
    }

    const options = sourceConfig.bundleOptions || [];
    const variants = sourceConfig.bundleVariants || [];
    const optionMappings = mapLookBundleOptions({
      bundleOptions: options,
      currentTitle: sourceConfig.lineProductTitle,
      currentProductOptions: sourceConfig.lineProductOptions || [],
      currentHasOnlyDefaultVariant: sourceConfig.lineHasOnlyDefaultVariant,
      complementTitle: sourceConfig.complementTitle,
      complementOptions: sourceConfig.complementOptions || [],
      complementHasOnlyDefaultVariant:
        sourceConfig.complementHasOnlyDefaultVariant,
    });

    if (
      !optionMappings.valid ||
      options.length === 0 ||
      !variantMatchesFixedOptions(
        complementConfig.lineVariant,
        optionMappings.complementFixedOptionIndexes,
        sourceConfig.fixedComplementVariant,
        sourceConfig.fixedComplementVariantProductId,
        sourceConfig.complementId
      )
    ) {
      return null;
    }

    return (
      variants.find(
        (variant) =>
          variant.available &&
          variantMatchesBundleOptionMappings(
            variant,
            sourceConfig.lineVariant,
            optionMappings.current
          ) &&
          variantMatchesBundleOptionMappings(
            variant,
            complementConfig.lineVariant,
            optionMappings.complement
          )
      ) || null
    );
  }

  function isLooseLineMatch(line, record) {
    return (
      !line.parent_relationship &&
      !line.item_components &&
      String(line.product_id) === String(record.config.lineProductId) &&
      String(line.variant_id) === String(record.config.lineVariant?.id) &&
      normalizeProperties(line.properties) ===
        normalizeProperties(record.config.lineProperties) &&
      String(
        line.selling_plan_allocation?.selling_plan?.id || ""
      ) ===
        String(
          record.config.lineSellingPlanAllocation?.selling_plan?.id || ""
        )
    );
  }

  function cartQuantityForRecord(items, record) {
    return items
      .filter((line) => isLooseLineMatch(line, record))
      .reduce((quantity, line) => quantity + Number(line.quantity || 0), 0);
  }

  function isPlainBundleLine(line, bundleVariantId) {
    return (
      !line.parent_relationship &&
      !line.selling_plan_allocation &&
      String(line.variant_id || line.id) === String(bundleVariantId) &&
      normalizeProperties(line.properties) === normalizeProperties({})
    );
  }

  function cartQuantityForBundle(items, bundleVariantId) {
    return items
      .filter((line) => isPlainBundleLine(line, bundleVariantId))
      .reduce((quantity, line) => quantity + Number(line.quantity || 0), 0);
  }

  function atomicPairUpdateApplied(
    result,
    cart,
    sourceRecord,
    complementRecord,
    bundleVariantId,
    originalBundleQuantity
  ) {
    if (!Array.isArray(result.items)) return false;

    return (
      cartQuantityForRecord(result.items, sourceRecord) ===
        cartQuantityForRecord(cart.items, sourceRecord) - 1 &&
      cartQuantityForRecord(result.items, complementRecord) ===
        cartQuantityForRecord(cart.items, complementRecord) - 1 &&
      cartQuantityForBundle(result.items, bundleVariantId) ===
        originalBundleQuantity + 1
    );
  }

  async function rollbackAtomicPairUpdate(
    result,
    sourceRecord,
    complementRecord,
    bundleVariantId,
    originalBundleQuantity
  ) {
    const updatedBundleLine = (result.items || []).find((line) =>
      isPlainBundleLine(line, bundleVariantId)
    );

    if (updatedBundleLine?.key) {
      await requestCartJson("cart/change.js", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          id: updatedBundleLine.key,
          quantity: originalBundleQuantity,
        }),
      });
    } else if (originalBundleQuantity > 0) {
      await requestCartJson("cart/add.js", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          items: [{ id: bundleVariantId, quantity: originalBundleQuantity }],
        }),
      });
    }

    await restorePairLines(sourceRecord, complementRecord);
  }

  async function tryAtomicCartPairUpdate(
    cart,
    sourceRecord,
    complementRecord,
    bundleVariant,
    context
  ) {
    if (
      !Array.isArray(cart.items) ||
      !sourceRecord.line.key ||
      !complementRecord.line.key
    ) {
      return null;
    }

    const bundleLines = cart.items.filter(
      (line) =>
        String(line.variant_id || line.id) === String(bundleVariant.id)
    );
    const existingBundleLine = bundleLines.find((line) =>
      isPlainBundleLine(line, bundleVariant.id)
    );
    if (bundleLines.length > 0 && !existingBundleLine) return null;
    if (
      bundleLines.filter((line) => isPlainBundleLine(line, bundleVariant.id))
        .length > 1
    ) {
      return null;
    }

    const originalBundleQuantity = existingBundleLine
      ? Number(existingBundleLine.quantity)
      : 0;
    const updates = {
      [sourceRecord.line.key]: Number(sourceRecord.line.quantity) - 1,
      [complementRecord.line.key]:
        Number(complementRecord.line.quantity) - 1,
    };

    if (existingBundleLine) {
      updates[existingBundleLine.key] = originalBundleQuantity + 1;
    } else {
      updates[bundleVariant.id] = 1;
    }

    const payload = { updates };
    addCartSectionsToPayload(payload, context);

    let result;
    try {
      result = await requestCartJson("cart/update.js", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
      });
    } catch (error) {
      console.warn(
        "[Build your look] No se pudo usar la actualización atómica; se usará el flujo de respaldo.",
        error
      );
      return null;
    }

    if (
      atomicPairUpdateApplied(
        result,
        cart,
        sourceRecord,
        complementRecord,
        bundleVariant.id,
        originalBundleQuantity
      )
    ) {
      return ensureCartResponseSections(result, context);
    }

    try {
      await rollbackAtomicPairUpdate(
        result,
        sourceRecord,
        complementRecord,
        bundleVariant.id,
        originalBundleQuantity
      );
    } catch (error) {
      window.location.href = window.routes?.cart_url || "/cart";
      throw new Error(
        `La actualización atómica devolvió un estado inesperado y no se pudo revertir: ${error.message}`
      );
    }

    console.warn(
      "[Build your look] Shopify no aplicó todas las líneas de la actualización atómica; se usará el flujo de respaldo."
    );
    return null;
  }

  async function changePairLineQuantity(record, quantity, context) {
    const payload = {
      id: record.line.key,
      quantity,
    };
    if (context) addCartSectionsToPayload(payload, context);

    return requestCartJson("cart/change.js", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
  }

  async function restorePairLines(sourceRecord, complementRecord) {
    await restoreLooseCartLine(
      sourceRecord.line,
      Number(sourceRecord.line.quantity),
      sourceRecord.config
    );
    await restoreLooseCartLine(
      complementRecord.line,
      Number(complementRecord.line.quantity),
      complementRecord.config
    );
  }

  async function convertCartPair(
    sourceRecord,
    complementRecord,
    bundleVariant,
    cart,
    context = getCartRefreshContext()
  ) {
    const sourceQuantity = Number(sourceRecord.line.quantity);
    const complementQuantity = Number(complementRecord.line.quantity);
    let addResult;
    let addedBundleItem;

    try {
      const atomicResult = await tryAtomicCartPairUpdate(
        cart,
        sourceRecord,
        complementRecord,
        bundleVariant,
        context
      );
      if (atomicResult) return atomicResult;

      try {
        addResult = await addBundleVariantToCart(bundleVariant.id);
      } catch (addError) {
        if (!isStockError(addError)) throw addError;

        try {
          await changePairLineQuantity(sourceRecord, sourceQuantity - 1);
          await changePairLineQuantity(
            complementRecord,
            complementQuantity - 1
          );
        } catch (changeError) {
          try {
            await restorePairLines(sourceRecord, complementRecord);
          } catch (restoreError) {
            window.location.href = window.routes?.cart_url || "/cart";
            throw new Error(
              `${changeError.message} No se pudieron restaurar las prendas: ${restoreError.message}`
            );
          }
          throw changeError;
        }

        try {
          addResult = await addBundleVariantToCart(bundleVariant.id, context);
        } catch (retryError) {
          try {
            await restorePairLines(sourceRecord, complementRecord);
          } catch (restoreError) {
            window.location.href = window.routes?.cart_url || "/cart";
            throw new Error(
              `${retryError.message} No se pudieron restaurar las prendas: ${restoreError.message}`
            );
          }
          throw retryError;
        }

        return addResult;
      }

      addedBundleItem = findAddedBundleItem(addResult, bundleVariant.id);
      if (!addedBundleItem) {
        throw new Error("Shopify no devolvió la línea del bundle agregado.");
      }

      await changePairLineQuantity(sourceRecord, sourceQuantity - 1);
      const changeResult = await changePairLineQuantity(
        complementRecord,
        complementQuantity - 1,
        context
      );
      return changeResult;
    } catch (error) {
      if (addedBundleItem) {
        try {
          await rollbackBundleAddition(addedBundleItem);
          await restorePairLines(sourceRecord, complementRecord);
        } catch (rollbackError) {
          window.location.href = window.routes?.cart_url || "/cart";
          console.error(
            "[Completa tu look] No se pudo revertir la conversión automática:",
            rollbackError
          );
        }
      }
      console.error("[Completa tu look] No se pudo convertir el par:", error);
      return null;
    }
  }

  async function convertOneCartPair() {
    const lineConfigs = parseAutoLineConfigs();
    if (lineConfigs.length < 2) return false;

    const records = recordsFromLineConfigs(lineConfigs);
    const pair = findPairCandidate(records);
    if (!pair) return false;

    const cart = { items: records.map((record) => record.line) };
    const context = getCartRefreshContext();
    setPairLoadingState(pair, true);

    try {
      const result = await convertCartPair(
        pair.source,
        pair.complement,
        pair.bundleVariant,
        cart,
        context
      );
      if (result) refreshCartUI(result, context, false, false);
      return true;
    } finally {
      setPairLoadingState(pair, false);
    }
  }

  async function prepareCartForRender(response) {
    if (!Array.isArray(response?.items) || response.items.length === 0) {
      return response;
    }

    while (autoConversionPromise) {
      await autoConversionPromise;
    }

    const { records, addedKeys } = recordsWithAddedCartItems(
      parseAutoLineConfigs(),
      response.items
    );
    const pair = findPairCandidate(records, addedKeys);
    if (!pair) return response;

    const context = getCartRefreshContext();
    const cart = { items: records.map((record) => record.line) };
    setPairLoadingState(pair, true);

    let conversion;
    conversion = (async () => {
      try {
        const convertedResult = await convertCartPair(
          pair.source,
          pair.complement,
          pair.bundleVariant,
          cart,
          context
        );
        if (convertedResult?.cartSectionsUnavailable) return null;
        return convertedResult || response;
      } catch (error) {
        console.error(
          "[Build your look] No se pudo preparar el carrito antes de abrirlo:",
          error
        );
        return response;
      } finally {
        setPairLoadingState(pair, false);
      }
    })();

    let trackedConversion;
    trackedConversion = conversion.finally(() => {
      if (autoConversionPromise === trackedConversion) autoConversionPromise = null;
      if (autoConversionQueued && !autoConversionPromise) {
        autoConversionQueued = false;
        scheduleAutoConversion();
      }
    });
    autoConversionPromise = trackedConversion;

    try {
      return await trackedConversion;
    } catch (error) {
      console.error(
        "[Build your look] No se pudo terminar la preparación del carrito:",
        error
      );
      return response;
    }
  }

  function scheduleAutoConversion() {
    if (autoConversionPromise) {
      autoConversionQueued = true;
      return;
    }

    autoConversionPromise = convertOneCartPair()
      .catch((error) => {
        console.error("[Completa tu look] Falló la revisión de pares del carrito:", error);
      })
      .finally(() => {
        autoConversionPromise = null;
        if (autoConversionQueued) {
          autoConversionQueued = false;
          scheduleAutoConversion();
        }
      });
  }

  window.axspenPrepareCartForRender = prepareCartForRender;

  function initializeCartOffer(root) {
    if (cartOfferStates.has(root)) return;

    const configElement = root.querySelector("[data-cart-look-config]");
    const selectorContainer = root.querySelector(".cart-complete-look__selector");
    const selector = root.querySelector("[data-cart-look-complement-select]");
    const selectorLabel = root.querySelector("[data-cart-look-option-label]");
    const complementPriceElement = root.querySelector("[data-cart-look-complement-price]");
    const normalTotalElement = root.querySelector("[data-cart-look-normal-total]");
    const bundlePriceElement = root.querySelector("[data-cart-look-bundle-price]");
    const button = root.querySelector("[data-cart-look-complete]");
    const errorElement = root.querySelector("[data-cart-look-error]");

    if (
      !configElement ||
      !selectorContainer ||
      !selector ||
      !selectorLabel ||
      !complementPriceElement ||
      !normalTotalElement ||
      !bundlePriceElement ||
      !button ||
      !errorElement
    ) {
      return;
    }

    let config;
    try {
      config = JSON.parse(configElement.textContent);
    } catch (error) {
      console.error("[Completa tu look] No se pudo leer la configuración:", error);
      errorElement.textContent = "No se pudo cargar este look.";
      errorElement.hidden = false;
      return;
    }

    if (
      !isValidLookProductTypePair(
        config.lineProductType,
        config.complementProductType
      )
    ) {
      warnInvalidLookProductTypePair(
        "Tarjeta del carrito",
        config.lineProductType,
        config.complementProductType,
        `${config.lineProductId}:${config.complementId}`
      );
      root.hidden = true;
      button.disabled = true;
      return;
    }

    const bundleOptions = config.bundleOptions || [];
    const bundleVariants = config.bundleVariants || [];
    const bundleInventory = new Map(
      (config.bundleVariantInventory || []).map((inventory) => [
        String(inventory.id),
        inventory,
      ])
    );
    const lineProductOptions = config.lineProductOptions || [];
    const complementOptions = config.complementOptions || [];
    const complementVariants = config.complementVariants || [];
    const optionMappings = mapLookBundleOptions({
      bundleOptions,
      currentTitle: config.lineTitle,
      currentProductOptions: lineProductOptions,
      currentHasOnlyDefaultVariant: config.lineHasOnlyDefaultVariant,
      complementTitle: config.complementTitle,
      complementOptions,
      complementHasOnlyDefaultVariant:
        config.complementHasOnlyDefaultVariant,
    });
    const hasFixedComplementOptionsReference = hasFixedOptionsReference(
      optionMappings.complementFixedOptionIndexes,
      config.fixedComplementVariant,
      config.fixedComplementVariantProductId,
      config.complementId
    );
    const fixedOptionsElement = root.querySelector(
      "[data-cart-look-fixed-options]"
    );
    if (fixedOptionsElement) {
      fixedOptionsElement.textContent = getFixedOptionLabels(
        complementOptions,
        optionMappings.complementFixedOptionIndexes,
        config.fixedComplementVariant
      );
    }
    const optionMappingValid =
      bundleOptions.length > 0 &&
      optionMappings.valid &&
      hasFixedComplementOptionsReference;
    const complementMapping = optionMappings.complement[0] || null;

    if (!optionMappingValid) {
      root.hidden = true;
      errorElement.textContent = "No se pudieron identificar las opciones del bundle.";
      errorElement.hidden = false;
      button.disabled = true;
      console.error("[Completa tu look] No se pudieron mapear las opciones:", config);
      return;
    }

    selectorContainer.hidden = !complementMapping;
    if (complementMapping) {
      const optionName = String(bundleOptions[complementMapping.bundleIndex]);
      const label = optionName
        .slice(String(config.complementTitle).length)
        .replace(/^[\s([{:-]+/, "")
        .replace(/[\s)\]}:]+$/, "")
        .trim();
      selectorLabel.textContent = label || optionName;
      selector.replaceChildren();

      uniqueOptionValues(bundleVariants, complementMapping.bundleIndex).forEach((value) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value;
        selector.append(option);
      });
    }

    const state = {
      update: null,
    };
    const lineIsEligible =
      config.lineIsEligible !== false &&
      isProductVariantEligible(config.lineProductExcluded, config.lineVariant);
    const findComplementVariantForBundleVariant = (bundleVariant) =>
      complementVariants.find(
        (variant) =>
          variantMatchesBundleOptionMappings(
            bundleVariant,
            variant,
            optionMappings.complement
          ) &&
          variantMatchesFixedOptions(
            variant,
            optionMappings.complementFixedOptionIndexes,
            config.fixedComplementVariant,
            config.fixedComplementVariantProductId,
            config.complementId
          ) &&
          isProductVariantEligible(config.complementProductExcluded, variant)
      ) || null;
    const complementHasEligibleVariant =
      !config.complementProductExcluded &&
      complementVariants.some(
        (variant) =>
          isProductVariantEligible(config.complementProductExcluded, variant) &&
          variantMatchesFixedOptions(
            variant,
            optionMappings.complementFixedOptionIndexes,
            config.fixedComplementVariant,
            config.fixedComplementVariantProductId,
            config.complementId
          )
      );
    const hasCompletionStock = (variant) => {
      const inventory = bundleInventory.get(String(variant.id));
      if (!inventory?.managed) return true;

      const availableQuantity = Number(inventory.quantity);
      const lineQuantity = Number(config.lineQuantity);
      return (
        Number.isFinite(availableQuantity) &&
        Number.isFinite(lineQuantity) &&
        availableQuantity >= lineQuantity
      );
    };

    state.update = () => {
      const variantsForLine = bundleVariants.filter(
        (variant) =>
          variantMatchesBundleOptionMappings(
            variant,
            config.lineVariant,
            optionMappings.current
          )
      );
      const availableComplementValues = new Set(
        complementMapping
          ? variantsForLine
              .filter(
                (variant) =>
                  variant.available &&
                  hasCompletionStock(variant) &&
                  findComplementVariantForBundleVariant(variant)
              )
              .map((variant) =>
                String(variantOption(variant, complementMapping.bundleIndex))
              )
          : []
      );

      if (complementMapping) {
        Array.from(selector.options).forEach((option) => {
          option.disabled = !availableComplementValues.has(option.value);
        });

        const firstAvailableValue = Array.from(selector.options).find(
          (option) => availableComplementValues.has(option.value)
        )?.value;
        if (
          !availableComplementValues.has(selector.value) &&
          firstAvailableValue !== undefined
        ) {
          selector.value = firstAvailableValue;
        }
        selector.disabled = availableComplementValues.size === 0;
      }

      const selectedComplementValue = complementMapping ? selector.value : null;
      const selectedBundleVariant =
        variantsForLine.find(
          (variant) =>
            optionMappings.complement.every(
              ({ bundleIndex }) =>
                String(variantOption(variant, bundleIndex)) ===
                selectedComplementValue
            )
        ) || null;
      const selectedComplementVariant = selectedBundleVariant
        ? findComplementVariantForBundleVariant(selectedBundleVariant)
        : null;
      const linePrice = Number(config.lineVariant?.price);
      const complementPrice = Number(selectedComplementVariant?.price);

      if (Number.isFinite(complementPrice)) {
        complementPriceElement.textContent = formatMoney(complementPrice);
      }
      normalTotalElement.textContent =
        Number.isFinite(linePrice) && Number.isFinite(complementPrice)
          ? formatMoney(linePrice + complementPrice)
          : "—";
      bundlePriceElement.textContent = selectedBundleVariant
        ? formatMoney(selectedBundleVariant.price)
        : "—";

      updateImage(
        root,
        selectedComplementVariant,
        ".cart-complete-look__image"
      );
      root.hidden =
        !optionMappingValid ||
        !lineIsEligible ||
        !complementHasEligibleVariant;
      root.dataset.cartLookBundleVariantId = selectedBundleVariant?.id || "";
      root.dataset.cartLookComplementVariantId = selectedComplementVariant?.id || "";
      const isAvailable = Boolean(
        lineIsEligible &&
        isProductVariantEligible(
          config.complementProductExcluded,
          selectedComplementVariant
        ) &&
        selectedBundleVariant?.available &&
          hasCompletionStock(selectedBundleVariant)
      );
      root.dataset.cartLookAvailable = String(isAvailable);
      button.disabled =
        !isAvailable ||
        root.dataset.isAdding === "true" ||
        root.dataset.cartLookCompleted === "true" ||
        root.dataset.cartLookBlocked === "true";
      button.textContent = root.dataset.cartLookBlocked
        ? "Verifica tu carrito"
        : root.dataset.cartLookCompleted
          ? "Look completado"
          : isAvailable
            ? "Completar look"
            : "Agotado";
    };

    state.update();
    selector.addEventListener("change", state.update);
    button.addEventListener("click", async () => {
      if (button.disabled || root.dataset.isAdding === "true") return;

      const bundleVariantId = Number(root.dataset.cartLookBundleVariantId);
      if (!Number.isSafeInteger(bundleVariantId) || bundleVariantId <= 0) {
        errorElement.textContent = "No se pudo identificar la variante del look.";
        errorElement.hidden = false;
        return;
      }

      root.dataset.isAdding = "true";
      errorElement.textContent = "";
      errorElement.hidden = true;
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      button.classList.add("loading");
      button.textContent = "Agregando...";
      selector.disabled = true;

      let addedBundleItem;
      let sourceLineChanged = false;
      let showCustomerError = false;
      let recoveryErrorMessage = "";

      try {
        let addResult;
        try {
          addResult = await addBundleVariantToCart(bundleVariantId);
        } catch (addError) {
          if (!isStockError(addError)) {
            showCustomerError = true;
            throw addError;
          }

          showCustomerError = true;
          const cart = await requestCartJson("cart.js", {
            headers: { Accept: "application/json" },
          });
          const sourceLine = findLooseCartLine(cart, config);
          const sourceQuantity = Number(sourceLine?.quantity);
          if (
            !sourceLine?.key ||
            !Number.isSafeInteger(sourceQuantity) ||
            sourceQuantity < 1
          ) {
            throw addError;
          }

          const cartRefreshContext = getCartRefreshContext();
          try {
            await requestCartJson("cart/change.js", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
              },
              body: JSON.stringify({
                id: sourceLine.key,
                quantity: sourceQuantity - 1,
              }),
            });
            sourceLineChanged = true;
          } catch (changeError) {
            try {
              await restoreLooseCartLine(sourceLine, sourceQuantity, config);
            } catch (restoreError) {
              root.dataset.cartLookBlocked = "true";
              recoveryErrorMessage =
                " No se pudo confirmar la cantidad original de la prenda; verifica tu carrito.";
              console.error("[Completa tu look] Falló la restauración de la prenda:", restoreError);
            }
            throw changeError;
          }

          try {
            addResult = await addBundleVariantToCart(
              bundleVariantId,
              cartRefreshContext
            );
          } catch (retryError) {
            try {
              await restoreLooseCartLine(sourceLine, sourceQuantity, config);
              sourceLineChanged = false;
            } catch (restoreError) {
              root.dataset.cartLookBlocked = "true";
              recoveryErrorMessage =
                " No se pudo restaurar la cantidad original de la prenda; verifica tu carrito.";
              console.error("[Completa tu look] Falló la restauración de la prenda:", restoreError);
            }
            throw retryError;
          }

          root.dataset.cartLookCompleted = "true";
          refreshCartUI(addResult, cartRefreshContext);
          return;
        }

        addedBundleItem = findAddedBundleItem(addResult, bundleVariantId);
        if (!addedBundleItem) {
          throw new Error("Shopify no devolvió la línea agregada del look.");
        }

        const cart = await requestCartJson("cart.js", {
          headers: { Accept: "application/json" },
        });
        const sourceLine = findLooseCartLine(cart, config);
        const sourceQuantity = Number(sourceLine?.quantity);
        if (
          !sourceLine?.key ||
          !Number.isSafeInteger(sourceQuantity) ||
          sourceQuantity < 1
        ) {
          throw new Error("No se encontró la prenda suelta para completar el look.");
        }

        const cartRefreshContext = getCartRefreshContext();
        const changePayload = {
          id: sourceLine.key,
          quantity: sourceQuantity - 1,
        };
        addCartSectionsToPayload(changePayload, cartRefreshContext);

        let changeResult;
        try {
          changeResult = await requestCartJson("cart/change.js", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify(changePayload),
          });
        } catch (error) {
          showCustomerError = true;
          throw error;
        }

        sourceLineChanged = true;
        root.dataset.cartLookCompleted = "true";
        refreshCartUI(changeResult, cartRefreshContext);
      } catch (error) {
        let errorMessage =
          error instanceof Error
            ? error.message
            : "No se pudo completar el look.";

        if (addedBundleItem && !sourceLineChanged) {
          try {
            await rollbackBundleAddition(addedBundleItem);
          } catch (rollbackError) {
            root.dataset.cartLookBlocked = "true";
            showCustomerError = true;
            errorMessage =
              "No se pudo revertir el bundle agregado; verifica tu carrito antes de volver a intentarlo.";
            console.error("[Completa tu look] Falló la reversión del bundle:", rollbackError);
          }
        }

        if (showCustomerError) {
          errorElement.textContent = `${errorMessage}${recoveryErrorMessage}`;
          errorElement.hidden = false;
        } else {
          window.location.href = window.routes?.cart_url || "/cart";
        }
        console.error("[Completa tu look] No se pudo completar la conversión:", error);
      } finally {
        delete root.dataset.isAdding;
        button.removeAttribute("aria-busy");
        button.classList.remove("loading");
        state.update();
      }
    });
    cartOfferStates.set(root, state);
  }

  function initialize(root) {
    if (states.has(root)) return;

    const configElement = root.querySelector("[data-build-your-look-config]");
    const selectorContainer = root.querySelector("[data-build-your-look-complement-selector]");
    const selector = root.querySelector("[data-build-your-look-complement-select]");
    const selectorLabel = root.querySelector("[data-build-your-look-complement-label]");
    const addButton = root.querySelector("[data-build-your-look-add-to-cart]");
    const errorElement = root.querySelector("[data-build-your-look-error]");

    if (
      !configElement ||
      !selectorContainer ||
      !selector ||
      !selectorLabel ||
      !addButton ||
      !errorElement
    ) {
      return;
    }

    let config;
    try {
      config = JSON.parse(configElement.textContent);
    } catch (error) {
      console.error("[Build your look] No se pudo leer la configuración del bundle:", error);
      return;
    }

    if (
      !isValidLookProductTypePair(
        config.currentProductType,
        config.complementProductType
      )
    ) {
      warnInvalidLookProductTypePair(
        "Bloque de producto",
        config.currentProductType,
        config.complementProductType,
        `${config.currentTitle}:${config.complementTitle}`
      );
      root.hidden = true;
      addButton.disabled = true;
      return;
    }

    const options = config.bundleOptions || [];
    const bundleVariants = config.bundleVariants || [];
    const currentProductOptions = config.currentProductOptions || [];
    const complementOptions = config.complementOptions || [];
    const complementVariants = config.complementVariants || [];
    const optionMappings = mapLookBundleOptions({
      bundleOptions: options,
      currentTitle: config.currentTitle,
      currentProductOptions,
      currentHasOnlyDefaultVariant:
        config.currentProductHasOnlyDefaultVariant,
      complementTitle: config.complementTitle,
      complementOptions,
      complementHasOnlyDefaultVariant:
        config.complementHasOnlyDefaultVariant,
    });
    const hasFixedComplementOptionsReference = hasFixedOptionsReference(
      optionMappings.complementFixedOptionIndexes,
      config.fixedComplementVariant,
      config.fixedComplementVariantProductId,
      config.complementId
    );
    const fixedOptionsElement = root.querySelector(
      "[data-build-your-look-complement-fixed-options]"
    );
    if (fixedOptionsElement) {
      fixedOptionsElement.textContent = getFixedOptionLabels(
        complementOptions,
        optionMappings.complementFixedOptionIndexes,
        config.fixedComplementVariant
      );
    }
    const optionMappingValid =
      options.length > 0 &&
      optionMappings.valid &&
      hasFixedComplementOptionsReference;
    const complementMapping = optionMappings.complement[0] || null;
    const complementHasEligibleVariant =
      !config.complementProductExcluded &&
      complementVariants.some(
        (variant) =>
          isProductVariantEligible(config.complementProductExcluded, variant) &&
          variantMatchesFixedOptions(
            variant,
            optionMappings.complementFixedOptionIndexes,
            config.fixedComplementVariant,
            config.fixedComplementVariantProductId,
            config.complementId
          )
      );

    const state = {
      config,
      currentVariant: config.currentVariant,
      update: null,
    };
    const findComplementVariantForBundleVariant = (bundleVariant) =>
      complementVariants.find(
        (variant) =>
          variantMatchesBundleOptionMappings(
            bundleVariant,
            variant,
            optionMappings.complement
          ) &&
          variantMatchesFixedOptions(
            variant,
            optionMappings.complementFixedOptionIndexes,
            config.fixedComplementVariant,
            config.fixedComplementVariantProductId,
            config.complementId
          ) &&
          isProductVariantEligible(config.complementProductExcluded, variant)
      ) || null;

    selectorContainer.hidden = !complementMapping;
    if (complementMapping) {
      const optionName = String(options[complementMapping.bundleIndex]);
      const label = optionName.slice(String(config.complementTitle).length)
        .replace(/^[\s([{:-]+/, "")
        .replace(/[\s)\]}:]+$/, "")
        .trim();
      selectorLabel.textContent = label || optionName;

      uniqueOptionValues(bundleVariants, complementMapping.bundleIndex).forEach((value) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value;
        selector.append(option);
      });
    }

    state.update = () => {
      const currentVariantIndex = config.currentVariantIds
        ?.map(String)
        .indexOf(String(state.currentVariant?.id));
      const currentVariantIsEligible = isProductVariantEligible(
        config.currentProductExcluded,
        {
          ...state.currentVariant,
          compare_at_price:
            state.currentVariant?.compare_at_price ??
            config.currentVariantCompareAtPrices?.[currentVariantIndex],
        }
      );
      const variantsForCurrent = bundleVariants.filter(
        (variant) =>
          variantMatchesBundleOptionMappings(
            variant,
            state.currentVariant,
            optionMappings.current
          )
      );
      const availableComplementValues = new Set(
        variantsForCurrent
          .filter(
            (variant) =>
              complementMapping &&
              variant.available &&
              findComplementVariantForBundleVariant(variant)
          )
          .map((variant) =>
            String(variantOption(variant, complementMapping.bundleIndex))
          )
      );

      if (complementMapping) {
        Array.from(selector.options).forEach((option) => {
          option.disabled = !availableComplementValues.has(option.value);
        });

        const firstAvailableValue = Array.from(selector.options).find(
          (option) => availableComplementValues.has(option.value)
        )?.value;
        if (
          !availableComplementValues.has(selector.value) &&
          firstAvailableValue !== undefined
        ) {
          selector.value = firstAvailableValue;
        }
        selector.disabled = availableComplementValues.size === 0;
      }

      const selectedComplementValue = complementMapping ? selector.value : null;
      const selectedBundleVariant = optionMappingValid
        ? variantsForCurrent.find(
            (variant) =>
              optionMappings.complement.every(
                ({ bundleIndex }) =>
                  String(variantOption(variant, bundleIndex)) ===
                  selectedComplementValue
              )
          ) || null
        : null;
      const selectedComplementVariant = selectedBundleVariant
        ? findComplementVariantForBundleVariant(selectedBundleVariant)
        : null;
      const isAvailable = Boolean(
        selectedBundleVariant?.available && selectedComplementVariant
      );

      const currentPrice = Number(state.currentVariant?.price);
      const complementPrice = Number(selectedComplementVariant?.price);
      const currentPriceElement = root.querySelector("[data-build-your-look-current-price]");
      const complementPriceElement = root.querySelector("[data-build-your-look-complement-price]");
      const totalPriceElement = root.querySelector("[data-build-your-look-total-normal]");
      const bundlePriceElement = root.querySelector("[data-build-your-look-bundle-price]");

      if (currentPriceElement && Number.isFinite(currentPrice)) {
        currentPriceElement.textContent = formatMoney(currentPrice);
      }
      if (complementPriceElement && Number.isFinite(complementPrice)) {
        complementPriceElement.textContent = formatMoney(complementPrice);
      }
      if (totalPriceElement) {
        totalPriceElement.textContent =
          Number.isFinite(currentPrice) && Number.isFinite(complementPrice)
            ? formatMoney(currentPrice + complementPrice)
            : "—";
      }
      if (bundlePriceElement) {
        bundlePriceElement.textContent = selectedBundleVariant
          ? formatMoney(selectedBundleVariant.price)
          : "—";
      }

      updateImage(root.querySelector("[data-build-your-look-current-item]"), state.currentVariant);
      if (selectedComplementVariant) {
        updateImage(
          root.querySelector("[data-build-your-look-complement-item]"),
          selectedComplementVariant
        );
      }

      root.hidden =
        !optionMappingValid ||
        !currentVariantIsEligible ||
        !complementHasEligibleVariant;
      root.dataset.currentVariantId = state.currentVariant?.id || "";
      root.dataset.complementVariantId = selectedComplementVariant?.id || "";
      root.dataset.bundleVariantId = selectedBundleVariant?.id || "";
      const lookIsAvailable = Boolean(
        optionMappingValid &&
        currentVariantIsEligible &&
          complementHasEligibleVariant &&
          selectedComplementVariant &&
          isProductVariantEligible(
            config.complementProductExcluded,
            selectedComplementVariant
          ) &&
          isAvailable
      );
      addButton.disabled = !lookIsAvailable;
      if (!currentVariantIsEligible) {
        addButton.textContent = "Esta prenda no aplica para el look";
      } else {
        addButton.textContent = lookIsAvailable
          ? "Agregar el look al carrito"
          : "Agotado";
      }
    };

    state.update();
    selector.addEventListener("change", state.update);
    addButton.addEventListener("click", async () => {
      if (addButton.disabled || root.dataset.isAdding === "true") return;

      const bundleVariantId = Number(root.dataset.bundleVariantId);
      if (!Number.isSafeInteger(bundleVariantId) || bundleVariantId <= 0) {
        errorElement.textContent = "No se pudo identificar la variante del look.";
        errorElement.hidden = false;
        return;
      }

      root.dataset.isAdding = "true";
      errorElement.textContent = "";
      errorElement.hidden = true;
      addButton.disabled = true;
      addButton.setAttribute("aria-busy", "true");
      addButton.classList.add("loading");
      addButton.textContent = "Agregando...";

      const cartUI = getCartRefreshContext();
      if (typeof cartUI.cartDrawer?.setActiveElement === "function") {
        cartUI.cartDrawer.setActiveElement(addButton);
      }

      const payload = {
        items: [{ id: bundleVariantId, quantity: 1 }],
      };
      const sectionsToRender =
        typeof cartUI.cartDrawer?.getSectionsToRender === "function"
          ? cartUI.cartDrawer
              .getSectionsToRender()
              .map((section) => section.section || section.id)
          : [];

      if (sectionsToRender.length > 0) {
        payload.sections = sectionsToRender;
        payload.sections_url = window.routes?.cart_url || "/cart";
      }

      try {
        const response = await fetch(
          `${window.Shopify?.routes?.root || "/"}cart/add.js`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify(payload),
          }
        );
        const result = await response.json();

        if (!response.ok || result.status) {
          throw new Error(
            result.description || result.message || "No se pudo agregar el look al carrito."
          );
        }

        refreshCartUI(result, cartUI, true);
      } catch (error) {
        console.error("[Build your look] No se pudo agregar el look:", error);
        errorElement.textContent =
          error instanceof Error
            ? error.message
            : "No se pudo agregar el look al carrito.";
        errorElement.hidden = false;
      } finally {
        delete root.dataset.isAdding;
        addButton.removeAttribute("aria-busy");
        addButton.classList.remove("loading");
        state.update();
      }
    });
    states.set(root, state);
  }

  function initializeAll(container = document) {
    if (container.matches?.(rootSelector)) initialize(container);
    container.querySelectorAll?.(rootSelector).forEach(initialize);
    if (container.matches?.(cartOfferSelector)) initializeCartOffer(container);
    container.querySelectorAll?.(cartOfferSelector).forEach(initializeCartOffer);
  }

  function onProductVariantUpdated(event) {
    const selectedVariant = event.detail?.selected;
    if (!selectedVariant) return;

    document.querySelectorAll(rootSelector).forEach((root) => {
      const state = states.get(root);
      const variantIds = state?.config.currentVariantIds || [];
      if (
        state &&
        variantIds.some((variantId) => String(variantId) === String(selectedVariant.id))
      ) {
        state.currentVariant = selectedVariant;
        state.update();
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        initializeAll();
        scheduleAutoConversion();
      },
      { once: true }
    );
  } else {
    initializeAll();
    scheduleAutoConversion();
  }
  document.addEventListener("shopify:section:load", (event) => {
    initializeAll(event.target);
    scheduleAutoConversion();
  });
  document.addEventListener("cart:updated", () => {
    initializeAll();
    scheduleAutoConversion();
  });
  document.documentElement.addEventListener(
    "product-variant-updated",
    onProductVariantUpdated
  );
})();
