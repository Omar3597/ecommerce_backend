import { OrderError } from "./order.errors";

export type OrderStatus =
  | "PENDING"
  | "PAID"
  | "SHIPPED"
  | "DELIVERED"
  | "CANCELLED";

export const ORDER_TTL_MS = 10 * 60 * 1000;
export const DELIVERY_AFTER_DAYS = 3;

// ─── Checkout ────────────────────────────────────────────────────────────────

export type CheckoutProduct = {
  id: string;
  name: string;
  summary: string;
  price: number;
  stock: number;
  isHidden: boolean;
};

export type CheckoutLine = {
  itemId: string;
  quantity: number;
  product: CheckoutProduct;
};

export type CheckoutCart = {
  id: string;
  lines: CheckoutLine[];
};

export type AddressSnapshot = {
  fullName: string;
  phone: string;
  city: string;
  street: string;
  building: string | null;
};

export type OrderTotals = {
  subtotal: number;
  shippingFee: number;
  total: number;
};

export type NewOrder = {
  userId: string;
  address: AddressSnapshot;
  totals: OrderTotals;
  lines: CheckoutLine[];
  expiresAt: Date;
};

export type PlacedOrder = {
  id: string;
  status: OrderStatus;
  total: number;
  createdAt: Date;
};

// ─── Read model ──────────────────────────────────────────────────────────────

export type OrderDetails = {
  id: string;
  status: OrderStatus;
  subtotal: number;
  shippingFee: number;
  total: number;
  createdAt: Date;
  updatedAt: Date;
  addressSnapshot: AddressSnapshot | null;
  items: {
    id: string;
    quantity: number;
    productSnapshot: {
      id: string;
      name: string;
      summary: string;
      price: number;
    };
  }[];
};

// ─── Lifecycle ───────────────────────────────────────────────────────────────

export type StockLine = { productId: string; quantity: number };

export type CancelledOrder = {
  id: string;
  userId: string | null;
  email: string | null;
  name: string | null;
  lines: StockLine[];
};

// ─── Rules ───────────────────────────────────────────────────────────────────

export function ensureCartHasLines(cart: CheckoutCart | null): CheckoutCart {
  if (!cart || cart.lines.length === 0) {
    throw new OrderError("CART_EMPTY", "Cart is empty");
  }
  return cart;
}

export function checkLines(lines: CheckoutLine[]): void {
  for (const { product, quantity } of lines) {
    if (product.isHidden) {
      throw new OrderError(
        "PRODUCT_UNAVAILABLE",
        "One or more products are unavailable",
      );
    }
    if (quantity > product.stock) {
      throw new OrderError(
        "INSUFFICIENT_STOCK",
        `Not enough stock for: ${product.name}`,
      );
    }
  }
}

export function calculateTotals(lines: CheckoutLine[]): OrderTotals {
  const subtotal = lines.reduce(
    (sum, line) => sum + line.product.price * line.quantity,
    0,
  );
  const shippingFee = 0;
  return { subtotal, shippingFee, total: subtotal + shippingFee };
}

/**
 * Stock rows must always be locked in the same order, or two transactions
 * touching the same products can deadlock.
 */
export function sortByProductId<T>(
  items: readonly T[],
  productIdOf: (item: T) => string,
): T[] {
  return [...items].sort((a, b) =>
    productIdOf(a) < productIdOf(b) ? -1 : productIdOf(a) > productIdOf(b) ? 1 : 0,
  );
}

export function orderExpiresAt(now: Date): Date {
  return new Date(now.getTime() + ORDER_TTL_MS);
}

export function deliveryThreshold(now: Date): Date {
  const threshold = new Date(now);
  threshold.setDate(threshold.getDate() - DELIVERY_AFTER_DAYS);
  return threshold;
}
