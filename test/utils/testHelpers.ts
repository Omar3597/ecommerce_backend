import { Role } from "@prisma/client";
import { prisma } from "../../src/lib/prisma";
import { cacheAdapter } from "../../src/infra/cache";
import { ActionTokenType } from "../../src/shared/tokens";
import type { IActionTokenPayload } from "../../src/shared/tokens";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { getConfig } from "../../src/config/env";

const config = getConfig();

// ─── Database Reset ────────────────────────────────────────────────────────────

/**
 * Truncates all tables in the database (except Prisma migrations) to ensure a clean state.
 * Uses CASCADE to handle foreign key constraints seamlessly.
 */
export const resetDatabase = async () => {
  const tables = await prisma.$queryRaw<
    { tablename: string }[]
  >`SELECT tablename FROM pg_tables WHERE schemaname='public'`;

  const tableNames = tables
    .map((t) => t.tablename)
    .filter((name) => name !== "_prisma_migrations")
    .map((name) => `"${name}"`)
    .join(", ");

  if (tableNames) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tableNames} CASCADE;`);
  }
};

// ─── User Factory ──────────────────────────────────────────────────────────────

/**
 * Seeds a single user and generates their JWT authentication token.
 * Returns the user record, token, and the plaintext password.
 */
export const seedUser = async (
  overrides: Partial<{
    name: string;
    email: string;
    password: string;
    role: Role;
    isVerified: boolean;
    isBanned: boolean;
    isDeleted: boolean;
  }> = {},
) => {
  const password = overrides.password || "StrongPassword123#";
  const hashedPassword = await bcrypt.hash(password, 1);

  const user = await prisma.user.create({
    data: {
      name: overrides.name || "Test User",
      email:
        overrides.email ||
        `user-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
      password: hashedPassword,
      role: overrides.role || Role.USER,
      isVerified: overrides.isVerified ?? true,
      isBanned: overrides.isBanned ?? false,
      isDeleted: overrides.isDeleted ?? false,
    },
  });

  const token = jwt.sign({ id: user.id, role: user.role }, config.JWT_SECRET, {
    expiresIn: "1h",
  });

  return { user, token, password };
};

// ─── Action Token Factory ──────────────────────────────────────────────────────

/**
 * Seeds an action token directly into the Redis cache (ioredis-mock in test env),
 * mirroring exactly what TokenService.createActionLink does internally.
 * Returns the raw token to be passed to the API endpoint.
 */
export const seedActionToken = async (
  user: { id: string; name: string; email: string },
  type: ActionTokenType,
): Promise<string> => {
  const rawToken = crypto.randomBytes(32).toString("hex");
  const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");

  const payload: IActionTokenPayload = {
    userId: user.id,
    name: user.name,
    email: user.email,
  };

  // Must match TokenRepo.buildKey format: action_token:<TYPE>:<hashedToken>
  const key = `action_token:${type}:${hashedToken}`;
  await cacheAdapter.set(key, payload, 10 * 60);

  return rawToken;
};

// ─── Category Factory ──────────────────────────────────────────────────────────

/**
 * Seeds a standalone category. Use this when you need a category without a product.
 */
export const seedCategory = async (
  overrides: Partial<{
    name: string;
    slug: string;
    isHidden: boolean;
  }> = {},
) => {
  const suffix = Date.now() + "-" + Math.random().toString(36).slice(2);
  const category = await prisma.category.create({
    data: {
      name: overrides.name || `Test Category ${suffix}`,
      slug: overrides.slug || `test-category-${suffix}`,
      isHidden: overrides.isHidden ?? false,
    },
  });

  return { category };
};

// ─── Category + Product Factory ────────────────────────────────────────────────

/**
 * Seeds a category and one product belonging to it.
 */
export const seedCategoryAndProduct = async (
  overrides: Partial<{
    name: string;
    slug: string;
    summary: string;
    description: string;
    price: number;
    stock: number;
    isHidden: boolean;
    categoryName: string;
    categorySlug: string;
    images: { url: string; publicId: string; sortOrder: number }[];
  }> = {},
) => {
  const { category } = await seedCategory({
    name: overrides.categoryName,
    slug: overrides.categorySlug,
  });

  const uniqueSuffix = Date.now() + "-" + Math.random().toString(36).slice(2);

  const product = await prisma.product.create({
    data: {
      name: overrides.name || "Test Product",
      slug: overrides.slug || `test-product-${uniqueSuffix}`,
      summary: overrides.summary || "A test product",
      description: overrides.description,
      price: overrides.price ?? 150000,
      stock: overrides.stock ?? 10,
      isHidden: overrides.isHidden ?? false,
      categoryId: category.id,
      productImages: {
        create: overrides.images || [
          {
            url: "https://example.com/default.png",
            publicId: `default_id_${uniqueSuffix}`,
            sortOrder: 0,
          },
        ],
      },
    },
    include: {
      productImages: true,
    },
  });

  return { category, product };
};

// ─── Cart Factory ──────────────────────────────────────────────────────────────

/**
 * Seeds a cart with a single item for a given user.
 */
export const seedCartWithItem = async (
  userId: string,
  productId: string,
  quantity: number = 1,
) => {
  const cart = await prisma.cart.create({
    data: { userId },
  });

  const cartItem = await prisma.cartItem.create({
    data: {
      cartId: cart.id,
      productId,
      quantity,
    },
  });

  return { cart, cartItem };
};

// ─── Address Factory ───────────────────────────────────────────────────────────

/**
 * Seeds an address for a given user.
 */
export const seedAddress = async (
  userId: string,
  overrides: Partial<{
    fullName: string;
    phone: string;
    city: string;
    street: string;
    building: string;
  }> = {},
) => {
  const address = await prisma.address.create({
    data: {
      userId,
      fullName: overrides.fullName || "John Doe",
      phone: overrides.phone || "+1234567890",
      city: overrides.city || "Test City",
      street: overrides.street || "123 Test St",
      building: overrides.building,
    },
  });

  return { address };
};

// ─── Order Factory ─────────────────────────────────────────────────────────────

/**
 * Creates a complete Order with address snapshot and product snapshots + order items.
 * This uses direct Prisma inserts (not going through the API).
 *
 * `items` is an array of { productId, productName, productSummary, productPrice, quantity }.
 */
export const seedOrder = async (
  userId: string,
  addressId: string,
  items: {
    productId: string;
    productName: string;
    productSummary?: string;
    productPrice: number;
    quantity: number;
  }[],
  overrides: Partial<{
    status: "PENDING" | "PAID" | "SHIPPED" | "DELIVERED" | "CANCELLED";
  }> = {},
) => {
  // Load address for snapshot
  const address = await prisma.address.findUniqueOrThrow({
    where: { id: addressId },
  });

  const subtotal = items.reduce(
    (sum, i) => sum + i.productPrice * i.quantity,
    0,
  );
  const shippingFee = 0;
  const total = subtotal + shippingFee;

  const order = await prisma.order.create({
    data: {
      userId,
      subtotal,
      shippingFee,
      total,
      status: overrides.status || "PENDING",
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      addressSnapshot: {
        create: {
          fullName: address.fullName,
          phone: address.phone,
          city: address.city,
          street: address.street,
          building: address.building,
        },
      },
    },
  });

  // Create product snapshots + order items
  for (const item of items) {
    const snapshot = await prisma.orderedProductSnapshot.create({
      data: {
        name: item.productName,
        summary: item.productSummary || "Snapshot summary",
        price: item.productPrice,
      },
    });

    await prisma.orderItem.create({
      data: {
        orderId: order.id,
        productId: item.productId,
        productSnapshotId: snapshot.id,
        quantity: item.quantity,
      },
    });
  }

  return { order };
};

// ─── Review Factory ────────────────────────────────────────────────────────────

/**
 * Seeds a review for a given user and product.
 */
export const seedReview = async (
  userId: string,
  productId: string,
  overrides: Partial<{
    rating: number;
    comment: string;
  }> = {},
) => {
  const review = await prisma.review.create({
    data: {
      userId,
      productId,
      rating: overrides.rating ?? 4,
      comment: overrides.comment ?? "Great product!",
    },
  });

  return { review };
};

export const seedOrderForReview = async () => {
  const { user, token } = await seedUser();
  const { product } = await seedCategoryAndProduct();
  const { address } = await seedAddress(user.id);

  const orderItems = [
    {
      productId: product.id,
      productName: product.name,
      productPrice: 99999,
      quantity: 1,
    },
  ];

  await seedOrder(user.id, address.id, orderItems, { status: "DELIVERED" });

  return { user, token, product };
};

/**
 * Seeds two categories, two products, two users, and five orders with
 * varying statuses and dates within the last month.
 * Returns everything needed to assert against the dashboard response.
 */
export const seedDashboardData = async () => {
  // ── Users ──────────────────────────────────────────────────────────────────
  // user1 → places 3 paid orders (repeat customer)
  // user2 → places 1 paid order + 1 cancelled order (one-time buyer for paid)
  const { user: user1 } = await seedUser({
    email: "buyer1@example.com",
    role: Role.USER,
  });
  const { user: user2 } = await seedUser({
    email: "buyer2@example.com",
    role: Role.USER,
  });

  // ── Categories & Products ──────────────────────────────────────────────────
  const { category: catA, product: productA } = await seedCategoryAndProduct({
    categoryName: "Electronics",
    categorySlug: "electronics",
    name: "Laptop",
    price: 100_000, // 100,000 cents
    stock: 5, // low stock (≤ 10)
  });

  const { category: catB, product: productB } = await seedCategoryAndProduct({
    categoryName: "Books",
    categorySlug: "books",
    name: "TypeScript Handbook",
    price: 2_000,
    stock: 50,
  });

  // ── Address ────────────────────────────────────────────────────────────────
  const { address: addr1 } = await seedAddress(user1.id);
  const { address: addr2 } = await seedAddress(user2.id);

  // ── Orders ─────────────────────────────────────────────────────────────────
  // Order 1 – user1, PAID, productA×1 + productB×2 → total = 100k + 4k = 104k
  const { order: order1 } = await seedOrder(
    user1.id,
    addr1.id,
    [
      {
        productId: productA.id,
        productName: productA.name,
        productPrice: productA.price,
        quantity: 1,
      },
      {
        productId: productB.id,
        productName: productB.name,
        productPrice: productB.price,
        quantity: 2,
      },
    ],
    { status: "PAID" },
  );

  // Order 2 – user1, SHIPPED, productA×2 → total = 200k
  const { order: order2 } = await seedOrder(
    user1.id,
    addr1.id,
    [
      {
        productId: productA.id,
        productName: productA.name,
        productPrice: productA.price,
        quantity: 2,
      },
    ],
    { status: "SHIPPED" },
  );

  // Order 3 – user1, DELIVERED, productB×3 → total = 6k
  const { order: order3 } = await seedOrder(
    user1.id,
    addr1.id,
    [
      {
        productId: productB.id,
        productName: productB.name,
        productPrice: productB.price,
        quantity: 3,
      },
    ],
    { status: "DELIVERED" },
  );

  // Order 4 – user2, PAID, productA×1 → total = 100k
  const { order: order4 } = await seedOrder(
    user2.id,
    addr2.id,
    [
      {
        productId: productA.id,
        productName: productA.name,
        productPrice: productA.price,
        quantity: 1,
      },
    ],
    { status: "PAID" },
  );

  // Order 5 – user2, CANCELLED, productB×1 → should NOT count in revenue
  const { order: order5 } = await seedOrder(
    user2.id,
    addr2.id,
    [
      {
        productId: productB.id,
        productName: productB.name,
        productPrice: productB.price,
        quantity: 1,
      },
    ],
    { status: "CANCELLED" },
  );

  // Expected paid revenue:
  //   order1: 100k + 4k = 104k
  //   order2: 200k
  //   order3: 6k
  //   order4: 100k
  //   order5: CANCELLED → excluded
  // total = 410,000
  const expectedRevenue = 104_000 + 200_000 + 6_000 + 100_000;

  return {
    user1,
    user2,
    catA,
    catB,
    productA,
    productB,
    orders: [order1, order2, order3, order4, order5],
    expectedRevenue,
  };
};
