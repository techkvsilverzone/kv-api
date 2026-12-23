import { ProductRepository } from '../repositories/product.repository';
import { IProductCharge } from '../domain/catalog';
import { UserRepository } from '../repositories/user.repository';
import { InventoryRepository } from '../repositories/inventory.repository';
import { CategoryRepository } from '../repositories/category.repository';
import { PricingService } from './pricing.service';
import { PurchaseService } from './purchase.service';
import { AppError } from '../utils/appError';
import { sendNewProductPromotion } from '../utils/emailNotifications';
import Logger from '../utils/logger';
import { config } from '../config';

export class ProductService {
  private productRepository: ProductRepository;
  private userRepository: UserRepository;
  private inventoryRepository: InventoryRepository;
  private categoryRepository: CategoryRepository;
  private pricingService: PricingService;
  private purchaseService: PurchaseService;

  constructor() {
    this.productRepository = new ProductRepository();
    this.userRepository = new UserRepository();
    this.inventoryRepository = new InventoryRepository();
    this.categoryRepository = new CategoryRepository();
    this.pricingService = new PricingService();
    this.purchaseService = new PurchaseService();
  }

  /** `userId` (the admin/staff creating it) is recorded on the "Opening stock" ledger row. */
  public async createProduct(data: any, userId?: string) {
    const payload = await this.validateCreatePayload(data);
    // Optional purchase bill for the opening stock: validated before the product exists, so a bad
    // bill never leaves a product behind without one.
    const purchaseBill = data?.purchaseBill
      ? await this.purchaseService.validate(
          {
            ...data.purchaseBill,
            items: [{
              description: payload.name,
              quantity: Number(payload.quantity) || 0,
              weight: data.purchaseBill.weight ?? (Number(payload.weight) || 0) * (Number(payload.quantity) || 0),
              ratePerGram: data.purchaseBill.ratePerGram,
              amount: data.purchaseBill.amount,
              gstPercent: data.purchaseBill.gstPercent,
            }],
          },
          String(userId ?? ''),
          { addStock: false },
        )
      : null;
    try {
      const product = await this.productRepository.create(payload);

      // Seed the inventory stock document from the product's listed quantity so
      // Inventory.currentStock is the single source of truth from the start, with an
      // "Opening stock" (or "Purchase bill …") IN row when it starts above zero.
      try {
        await this.inventoryRepository.setStock(
          product._id.toString(),
          Number(product.quantity) || 0,
          purchaseBill ? `Purchase bill ${purchaseBill.billNumber} — ${purchaseBill.supplier.name}` : 'Opening stock',
          String(userId ?? ''),
        );
      } catch (stockError) {
        Logger.error(`Inventory init failed for ${product._id}: ${stockError instanceof Error ? stockError.message : String(stockError)}`);
      }

      // The product is saved either way: a failed bill comes back as a warning, not an error, so
      // the form isn't resubmitted into a duplicate product.
      let purchaseBillError: string | undefined;
      if (purchaseBill) {
        purchaseBill.items[0].productId = product._id.toString();
        try {
          await this.purchaseService.record(purchaseBill);
        } catch (billError) {
          Logger.error(`Purchase bill for new product ${product._id} failed: ${String(billError)}`);
          purchaseBillError = 'The product was saved, but its purchase bill was not. Add the bill under Purchases.';
        }
      }

      this.dispatchPromotionalEmails(product);

      return purchaseBillError ? { ...product, purchaseBillError } : product;
    } catch (error) {
      throw this.mapPersistenceError(error);
    }
  }

  private dispatchPromotionalEmails(product: {
    name: string;
    category?: string | null;
    material?: string | null;
    price: number;
  }): void {
    if (!config.brevoSmtpUser || !config.brevoSmtpPassword) {
      return;
    }

    void (async () => {
      try {
        const regularUsers = await this.userRepository.findRegularCustomers();
        const recipientEmails = regularUsers
          .map((u) => u.email)
          .filter((email) => typeof email === 'string' && email.length > 0);

        await sendNewProductPromotion({
          productName: product.name,
          category: product.category || product.material || '',
          price: product.price,
          recipients: recipientEmails,
        });
      } catch (emailError) {
        Logger.error(`Promotional email dispatch failed: ${emailError instanceof Error ? emailError.message : String(emailError)}`);
      }
    })();
  }

  public async getProducts(filters: any) {
    const products = await this.productRepository.findAll(filters);
    const enriched = await this.pricingService.enrichManyForDisplay(products);
    return await this.attachStock(enriched);
  }

  /** Merges category/subcategory combinations actually in use on products with
   * ones an admin has registered ahead of creating a product in them. Returns a
   * two-level tree — only Jewellery has subcategories today, but any category
   * can grow them via the admin Manage Categories tab. */
  public async getCategories() {
    const [usage, registered] = await Promise.all([
      this.productRepository.getCategoryUsage(),
      this.categoryRepository.findAll(),
    ]);

    const tree = new Map<string, Set<string>>();
    const ensure = (name: string): Set<string> => {
      let subs = tree.get(name);
      if (!subs) {
        subs = new Set<string>();
        tree.set(name, subs);
      }
      return subs;
    };

    usage.forEach(({ category, subcategory }) => {
      if (!category) return;
      const subs = ensure(category);
      if (subcategory) subs.add(subcategory);
    });

    registered.forEach((c) => {
      if (c.parent) {
        ensure(c.parent).add(c.name);
      } else {
        ensure(c.name);
      }
    });

    return Array.from(tree.entries())
      .map(([name, subs]) => ({ name, subcategories: Array.from(subs).sort() }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  public async getTags(): Promise<string[]> {
    return this.productRepository.getTags();
  }

  public async createCategory(name: string, parent?: string) {
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new AppError('Category name is required', 400);
    const parentTrimmed = parent ? String(parent).trim() : '';
    await this.categoryRepository.create(trimmed, parentTrimmed || null);
  }

  public async deleteCategory(name: string, parent?: string) {
    const trimmed = String(name || '').trim();
    if (!trimmed) throw new AppError('Category name is required', 400);
    const parentTrimmed = parent ? String(parent).trim() : '';
    await this.categoryRepository.delete(trimmed, parentTrimmed || null);
    // Deleting a top-level category also removes its registered subcategories.
    if (!parentTrimmed) {
      await this.categoryRepository.deleteChildren(trimmed);
    }
  }

  public async getProductById(id: string) {
    const product = await this.productRepository.findById(id);
    if (!product) throw new AppError('Product not found', 404);
    const enriched = await this.pricingService.enrichForDisplay(product);
    return (await this.attachStock([enriched]))[0];
  }

  /**
   * Attach live stock from the Inventory collection (source of truth). Falls
   * back to the product's listed quantity when no inventory doc exists yet.
   */
  private async attachStock(items: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
    const ids = items.map((i) => String((i as any)._id)).filter(Boolean);
    const stockMap = await this.inventoryRepository.getStockMap(ids);
    return items.map((i) => {
      const id = String((i as any)._id);
      const stock = stockMap[id] !== undefined ? stockMap[id] : Number((i as any).quantity) || 0;
      return { ...i, stockAvailable: stock, inStock: stock > 0 };
    });
  }

  /**
   * A quantity in the update sets the inventory stock (the source of truth) to it, with an
   * IN/OUT ledger row for the difference performed by `userId`.
   */
  public async updateProduct(id: string, data: any, userId?: string) {
    const payload = await this.validateUpdatePayload(data);
    try {
      const product = await this.productRepository.update(id, payload);
      if (!product) throw new AppError('Product not found', 404);
      if (payload.quantity !== undefined) {
        await this.inventoryRepository.setStock(id, Number(payload.quantity), 'Stock edited on product', String(userId ?? ''));
      }
      return product;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw this.mapPersistenceError(error);
    }
  }

  public async deleteProduct(id: string) {
    const product = await this.productRepository.delete(id);
    if (!product) throw new AppError('Product not found', 404);
    return product;
  }

  public async getFeaturedProducts() {
    const products = await this.productRepository.findFeatured();
    const enriched = await this.pricingService.enrichManyForDisplay(products);
    return await this.attachStock(enriched);
  }

  private async validateCreatePayload(data: any) {
    const payload = data || {};

    const name = String(payload.itemName || payload.name || '').trim();
    if (!name) {
      throw new AppError('name is required', 400, true, 'name');
    }

    // Auto-generate productGroupCode from name + timestamp when not provided by frontend
    const rawCode = String(payload.productGroupCode || payload.productGroup || '').trim();
    const productGroupCode = rawCode
      ? rawCode.toUpperCase()
      : `${name.replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 20)}_${Date.now()}`;

    // `material` is a free-text spec field (e.g. "925 Silver"); `category` is the
    // fixed taxonomy (Jewellery, Coins, …). Neither is server-required — the admin
    // form enforces category client-side.
    const material = payload.material !== undefined ? String(payload.material).trim() : '';
    const category = payload.category !== undefined ? String(payload.category).trim() : '';
    const subcategory = await this.resolveSubcategory(category, payload.subcategory);

    // A fixed-price product needs a real listed price. A dynamic (non-fixed) product
    // computes its price live from weight/purity/making charge/wastage — `price` there
    // is only a display fallback, so the admin form allows leaving it 0/blank.
    const isFixedPrice = payload.isFixedPrice !== undefined ? Boolean(payload.isFixedPrice) : false;

    // Parse weight whether supplied as number (10), numeric string ("10"), or string with
    // unit ("2g"). A fixed-price product has no meaningful gram weight, so it's optional
    // there; a dynamic product's price is computed from weight, so it stays required.
    const rawWeight = payload.weightGm ?? payload.weight;
    const hasWeight = rawWeight !== undefined && rawWeight !== null && rawWeight !== '';
    const weight = hasWeight
      ? (typeof rawWeight === 'string' ? Number(rawWeight.replace(/[^\d.]/g, '')) : Number(rawWeight))
      : 0;
    if (isFixedPrice) {
      if (hasWeight && (!Number.isFinite(weight) || weight < 0)) {
        throw new AppError('weight must be a non-negative number', 400, true, 'weight');
      }
    } else if (!Number.isFinite(weight) || weight <= 0) {
      throw new AppError('weight must be a positive number', 400, true, 'weight');
    }

    const price = Number(payload.price);
    if (isFixedPrice) {
      if (!Number.isFinite(price) || price <= 0) {
        throw new AppError('price must be a positive number', 400, true, 'price');
      }
    } else if (payload.price !== undefined && payload.price !== '' && payload.price !== null) {
      if (!Number.isFinite(price) || price < 0) {
        throw new AppError('price must be a non-negative number', 400, true, 'price');
      }
    }
    const normalizedPrice = Number.isFinite(price) ? price : 0;

    const quantity = payload.quantity === undefined ? 1 : Number(payload.quantity);
    if (!Number.isInteger(quantity) || quantity < 0) {
      throw new AppError('quantity must be a whole number greater than or equal to 0', 400, true, 'quantity');
    }

    const image = payload.imageBase64 || payload.image || payload.imageUrl;
    if (image !== undefined && typeof image !== 'string') {
      throw new AppError('image must be a string (base64 or URL)', 400, true, 'image');
    }

    // isActive can come from field `isActive` (boolean) or `inStock` (boolean)
    const isActive: boolean =
      payload.isActive !== undefined ? Boolean(payload.isActive) : (payload.inStock !== undefined ? Boolean(payload.inStock) : true);

    const result: Record<string, unknown> = {
      ...payload,
      productGroupCode,
      name,
      material,
      category,
      subcategory,
      tags: this.normalizeTags(payload.tags),
      weight,
      price: normalizedPrice,
      quantity,
      isActive,
    };

    if (payload.originalPrice !== undefined) result.originalPrice = Number(payload.originalPrice);
    if (payload.purity !== undefined) result.purity = String(payload.purity);

    if (payload.variants !== undefined) result.variants = this.normalizeVariants(payload.variants);

    // Multiple images (ordered). The client sends `images: string[]` (images[0] = primary)
    // alongside the redundant single `image`. Prefer the array; fall back to the single field.
    if (payload.images !== undefined) {
      result.images = this.normalizeImages(payload.images);
    } else if (typeof image === 'string' && image.trim()) {
      result.images = this.normalizeImages([image]);
    }
    if (!Array.isArray(result.images) || result.images.length === 0) {
      throw new AppError('Add at least one product photo', 400, true, 'images');
    }

    // Pricing config: a fixed-price product has no making charge / wastage.
    result.isFixedPrice = isFixedPrice;
    if (isFixedPrice) {
      result.makingCharge = null;
      result.wastage = null;
    } else {
      result.makingCharge = this.normalizeCharge(payload.makingCharge, 'makingCharge');
      result.wastage = this.normalizeCharge(payload.wastage, 'wastage');
    }

    if (payload.makingChargePercent !== undefined) {
      const pct = Number(payload.makingChargePercent);
      if (!Number.isFinite(pct) || pct < 0) {
        throw new AppError('makingChargePercent must be a non-negative number', 400, true, 'makingChargePercent');
      }
      result.makingChargePercent = pct;
    }

    if (payload.makingChargePerGram !== undefined) {
      const perGram = Number(payload.makingChargePerGram);
      if (!Number.isFinite(perGram) || perGram < 0) {
        throw new AppError('makingChargePerGram must be a non-negative number', 400, true, 'makingChargePerGram');
      }
      result.makingChargePerGram = perGram;
    }

    return result;
  }

  private async validateUpdatePayload(data: any) {
    const payload = data || {};
    const update: Record<string, unknown> = {};

    // Same dynamic-price carve-out used throughout: an update that doesn't say
    // otherwise is treated as fixed-price for the purposes of these two fields
    // (mirrors the pre-existing price behavior below; weight now follows suit).
    const isFixedPrice = payload.isFixedPrice !== undefined ? Boolean(payload.isFixedPrice) : true;

    if (payload.name !== undefined || payload.itemName !== undefined) {
      const name = String(payload.name ?? payload.itemName).trim();
      if (!name) throw new AppError('name must be a non-empty string', 400, true, 'name');
      update.name = name;
    }

    if (payload.material !== undefined) {
      update.material = String(payload.material).trim();
    }

    if (payload.category !== undefined) {
      update.category = String(payload.category).trim();
    }

    if (payload.subcategory !== undefined) {
      // Validating a subcategory requires knowing its parent category, so an update
      // that touches subcategory must also send category (the admin edit form always
      // sends both together).
      if (payload.category === undefined) {
        throw new AppError('category is required alongside subcategory', 400, true, 'category');
      }
      update.subcategory = await this.resolveSubcategory(String(payload.category).trim(), payload.subcategory);
    }

    if (payload.tags !== undefined) {
      update.tags = this.normalizeTags(payload.tags);
    }

    if (payload.weight !== undefined || payload.weightGm !== undefined) {
      const rawWeight = payload.weightGm ?? payload.weight;
      const hasWeight = rawWeight !== undefined && rawWeight !== null && rawWeight !== '';
      const weight = hasWeight
        ? (typeof rawWeight === 'string' ? Number(rawWeight.replace(/[^\d.]/g, '')) : Number(rawWeight))
        : 0;
      if (isFixedPrice) {
        if (hasWeight && (!Number.isFinite(weight) || weight < 0)) {
          throw new AppError('weight must be a non-negative number', 400, true, 'weight');
        }
      } else if (!Number.isFinite(weight) || weight <= 0) {
        throw new AppError('weight must be a positive number', 400, true, 'weight');
      }
      update.weight = weight;
    }

    if (payload.price !== undefined) {
      // Same dynamic-price carve-out as create: only require price > 0 when this
      // update is (also) setting isFixedPrice:true. Otherwise price is a display
      // fallback for the live metal-rate calc and may be 0/blank.
      const price = Number(payload.price);
      if (isFixedPrice) {
        if (!Number.isFinite(price) || price <= 0) {
          throw new AppError('price must be a positive number', 400, true, 'price');
        }
      } else if (payload.price !== '' && payload.price !== null) {
        if (!Number.isFinite(price) || price < 0) {
          throw new AppError('price must be a non-negative number', 400, true, 'price');
        }
      }
      update.price = Number.isFinite(price) ? price : 0;
    }

    if (payload.quantity !== undefined) {
      const quantity = Number(payload.quantity);
      if (!Number.isInteger(quantity) || quantity < 0) {
        throw new AppError('quantity must be a whole number greater than or equal to 0', 400, true, 'quantity');
      }
      update.quantity = quantity;
    }

    if (payload.description !== undefined) {
      update.description = String(payload.description);
    }

    if (payload.originalPrice !== undefined) {
      update.originalPrice = Number(payload.originalPrice);
    }

    if (payload.purity !== undefined) {
      update.purity = String(payload.purity);
    }

    if (payload.makingChargePercent !== undefined) {
      const pct = Number(payload.makingChargePercent);
      if (!Number.isFinite(pct) || pct < 0) {
        throw new AppError('makingChargePercent must be a non-negative number', 400, true, 'makingChargePercent');
      }
      update.makingChargePercent = pct;
    }

    if (payload.makingChargePerGram !== undefined) {
      const perGram = Number(payload.makingChargePerGram);
      if (!Number.isFinite(perGram) || perGram < 0) {
        throw new AppError('makingChargePerGram must be a non-negative number', 400, true, 'makingChargePerGram');
      }
      update.makingChargePerGram = perGram;
    }

    if (payload.isActive !== undefined || payload.inStock !== undefined) {
      const activeVal = payload.isActive !== undefined ? payload.isActive : payload.inStock;
      if (typeof activeVal !== 'boolean') {
        throw new AppError('isActive must be a boolean', 400, true, 'isActive');
      }
      update.isActive = activeVal;
    }

    // Full replace of the variants array. An empty array clears all variants.
    if (payload.variants !== undefined) {
      update.variants = this.normalizeVariants(payload.variants);
    }

    // Full replace of the images array (images[0] = primary). An empty array clears
    // all images. The client sends `images: string[]` plus a redundant single `image`;
    // prefer the array, fall back to the single field for backward-compatible edits.
    if (payload.images !== undefined) {
      update.images = this.normalizeImages(payload.images);
    } else {
      const single = payload.imageBase64 ?? payload.image ?? payload.imageUrl;
      if (single !== undefined) {
        if (single !== null && typeof single !== 'string') {
          throw new AppError('image must be a string (base64 or URL)', 400, true, 'image');
        }
        const value = typeof single === 'string' ? single.trim() : '';
        update.images = value ? this.normalizeImages([value]) : [];
      }
    }
    if (Array.isArray(update.images) && update.images.length === 0) {
      throw new AppError('A product needs at least one photo', 400, true, 'images');
    }

    // Pricing config (full replace): an omitted/absent charge clears it, and a
    // fixed-price product always clears both charges. Gated so a PUT that does
    // not touch pricing leaves the existing config untouched.
    const touchesPricingConfig =
      payload.isFixedPrice !== undefined ||
      payload.makingCharge !== undefined ||
      payload.wastage !== undefined;
    if (touchesPricingConfig) {
      const isFixedPrice = Boolean(payload.isFixedPrice);
      update.isFixedPrice = isFixedPrice;
      if (isFixedPrice) {
        update.makingCharge = null;
        update.wastage = null;
      } else {
        update.makingCharge = this.normalizeCharge(payload.makingCharge, 'makingCharge');
        update.wastage = this.normalizeCharge(payload.wastage, 'wastage');
      }
    }

    if (Object.keys(update).length === 0) {
      throw new AppError('No valid fields provided for update', 400);
    }

    return update;
  }

  /**
   * Validates that a subcategory belongs to the given category's registered
   * children (Category docs with `parent === category`). Returns '' when no
   * subcategory was supplied. Throws on a category/subcategory mismatch so a
   * stray "Mens" can't attach to "Coins".
   */
  private async resolveSubcategory(category: string | undefined, rawSubcategory: unknown): Promise<string> {
    const subcategory = rawSubcategory !== undefined && rawSubcategory !== null
      ? String(rawSubcategory).trim()
      : '';
    if (!subcategory) return '';

    if (!category) {
      throw new AppError('subcategory requires a category', 400, true, 'subcategory');
    }

    const registered = await this.categoryRepository.findAll();
    const isValidChild = registered.some((c) => c.parent === category && c.name === subcategory);
    if (!isValidChild) {
      throw new AppError(`"${subcategory}" is not a registered subcategory of "${category}"`, 400, true, 'subcategory');
    }

    return subcategory;
  }

  /**
   * Normalize an optional tags list: accepts a string[] or a comma-separated
   * string, trims each entry, drops empties, and de-duplicates case-insensitively.
   * Returns [] for anything absent/empty, which clears existing tags on update
   * (full-replace semantics, matching normalizeVariants/normalizeImages).
   */
  private normalizeTags(raw: unknown): string[] {
    if (raw === undefined || raw === null || raw === '') return [];

    const list = Array.isArray(raw) ? raw : String(raw).split(',');
    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const entry of list) {
      const value = String(entry ?? '').trim();
      if (!value) continue;
      const key = value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      normalized.push(value);
    }

    return normalized.slice(0, 20);
  }

  /**
   * Normalize a free-text variants array. Drops fully-empty rows (no label and
   * no weight), trims all fields. `label` and `weight` are required per row;
   * `height`/`breadth` are optional and omitted when empty. Returns [] when
   * nothing remains so an empty array clears existing variants.
   */
  private normalizeVariants(raw: unknown): Array<Record<string, string>> {
    if (!Array.isArray(raw)) {
      throw new AppError('variants must be an array', 400, true, 'variants');
    }

    const normalized: Array<Record<string, string>> = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') {
        throw new AppError('each variant must be an object', 400, true, 'variants');
      }
      const e = entry as Record<string, unknown>;
      const label = String(e.label ?? '').trim();
      const weight = String(e.weight ?? '').trim();
      const height = String(e.height ?? '').trim();
      const breadth = String(e.breadth ?? '').trim();

      // Drop fully-empty rows (mirrors the frontend normalization).
      if (!label && !weight && !height && !breadth) continue;

      // Weight prices the line, so it's required; a size sold only by weight needs no label.
      if (!weight) {
        throw new AppError(`Size ${label ? `"${label}"` : normalized.length + 1} needs a weight`, 400, true, 'variants');
      }

      const row: Record<string, string> = { label: label || weight, weight };
      if (height) row.height = height;
      if (breadth) row.breadth = breadth;
      normalized.push(row);
    }

    return normalized;
  }

  /**
   * Normalize the ordered `images` array sent by the admin panel. Each entry is a
   * string — either a newly uploaded base64 data URI or an existing image reference
   * echoed back from a previous GET. `images[0]` is the primary image. Blank entries
   * are dropped; `sortOrder` is assigned from the (0-based) array position so the read
   * side ([{ imageBase64, sortOrder }]) preserves the admin-chosen order. An empty
   * array clears all images.
   */
  private normalizeImages(raw: unknown): Array<{ variantName: string; imageBase64: string; sortOrder: number }> {
    if (!Array.isArray(raw)) {
      throw new AppError('images must be an array of strings', 400, true, 'images');
    }

    const normalized: Array<{ variantName: string; imageBase64: string; sortOrder: number }> = [];
    for (const entry of raw) {
      if (entry === undefined || entry === null) continue;
      if (typeof entry !== 'string') {
        throw new AppError('each image must be a string (base64 or URL)', 400, true, 'images');
      }
      const value = entry.trim();
      if (!value) continue;
      normalized.push({ variantName: 'Default view', imageBase64: value, sortOrder: normalized.length });
    }

    return normalized;
  }

  /**
   * Normalize an admin pricing charge ({ type, value }). Returns null when the
   * charge is absent or has no finite value (mirrors the frontend `normalizeCharge`,
   * which drops empty charges). An unknown `type` defaults to 'percentage'.
   * Validates: value >= 0, and value <= 100 when type is 'percentage'.
   */
  private normalizeCharge(raw: unknown, field: string): IProductCharge | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== 'object') {
      throw new AppError(`${field} must be an object with type and value`, 400, true, field);
    }

    const c = raw as Record<string, unknown>;

    // Drop charges without a finite numeric value (empty/unset is allowed).
    if (c.value === undefined || c.value === null || c.value === '') return null;
    const value = Number(c.value);
    if (!Number.isFinite(value)) return null;

    if (value < 0) {
      throw new AppError(`${field}.value must be a non-negative number`, 400);
    }

    const type: 'percentage' | 'amount' = c.type === 'amount' ? 'amount' : 'percentage';
    if (type === 'percentage' && value > 100) {
      throw new AppError(`${field}.value must be between 0 and 100 for percentage type`, 400);
    }

    return { type, value };
  }

  private mapPersistenceError(error: unknown): AppError {
    const err = error as { code?: number | string; name?: string; message?: string; errors?: Record<string, { message?: string }> };

    // 23505 is PostgreSQL's unique_violation; 11000 was Mongo's duplicate-key
    // code. Both are kept so the 409 contract holds regardless of which layer
    // raised it.
    if (err.code === '23505' || err.code === 11000) {
      return new AppError('A product with this productGroupCode already exists', 409);
    }

    if (err.name === 'ValidationError' && err.errors) {
      const message = Object.values(err.errors)
        .map((e) => e.message)
        .filter(Boolean)
        .join(', ');
      return new AppError(message || 'Product validation failed', 400);
    }

    return new AppError(err.message || 'Failed to process product request', 400);
  }
}
