import { describe, it, expect } from "vitest";
import {
  calculateTotals,
  checkLines,
  deliveryThreshold,
  ensureCartHasLines,
  orderExpiresAt,
} from "@/modules/order/core/domain/order";
import { OrderError } from "@/modules/order/core/domain/order.errors";
import { NOW, line } from "./fakes";

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return err instanceof OrderError ? err.code : "not an OrderError";
  }
  return "no error";
};

describe("order domain rules", () => {
  it("rejects a missing or empty cart", () => {
    expect(codeOf(() => ensureCartHasLines(null))).toBe("CART_EMPTY");
    expect(codeOf(() => ensureCartHasLines({ id: "c", lines: [] }))).toBe(
      "CART_EMPTY",
    );
  });

  it("accepts a cart with lines", () => {
    const cart = { id: "c", lines: [line("p1", 1)] };
    expect(ensureCartHasLines(cart)).toBe(cart);
  });

  it("rejects hidden products and short stock", () => {
    expect(codeOf(() => checkLines([line("p1", 1, { isHidden: true })]))).toBe(
      "PRODUCT_UNAVAILABLE",
    );
    expect(codeOf(() => checkLines([line("p1", 3, { stock: 2 })]))).toBe(
      "INSUFFICIENT_STOCK",
    );
    expect(codeOf(() => checkLines([line("p1", 2, { stock: 2 })]))).toBe(
      "no error",
    );
  });

  it("calculates totals with free shipping", () => {
    expect(
      calculateTotals([
        line("p1", 2, { price: 500 }),
        line("p2", 1, { price: 250 }),
      ]),
    ).toEqual({ subtotal: 1250, shippingFee: 0, total: 1250 });
  });

  it("expires orders 10 minutes after placement", () => {
    expect(orderExpiresAt(NOW).toISOString()).toBe("2026-01-10T12:10:00.000Z");
  });

  it("delivers orders created 3 days ago or earlier", () => {
    expect(deliveryThreshold(NOW).toISOString()).toBe(
      "2026-01-07T12:00:00.000Z",
    );
  });
});
