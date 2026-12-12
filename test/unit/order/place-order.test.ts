import { describe, it, expect, beforeEach } from "vitest";
import { PlaceOrder } from "@/modules/order/core/use-cases/place-order";
import { OrderError } from "@/modules/order/core/domain/order.errors";
import { ADDRESS, FakeOrderStore, clock, line } from "./fakes";

describe("PlaceOrder", () => {
  let store: FakeOrderStore;
  let placeOrder: PlaceOrder;

  beforeEach(() => {
    store = new FakeOrderStore();
    store.cart = { id: "cart-1", lines: [line("p1", 2, { price: 500 })] };
    placeOrder = new PlaceOrder(
      store,
      store.publisher(),
      store.logger(),
      clock,
    );
  });

  const run = () => placeOrder.execute({ userId: "u1", addressId: "a1" });

  const expectCode = async (code: string) => {
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OrderError);
    expect((err as OrderError).code).toBe(code);
    expect(store.log).not.toContain("commit");
    expect(store.log.some((entry) => entry.startsWith("publish"))).toBe(false);
  };

  it("creates the order from the cart and publishes it", async () => {
    const order = await run();

    expect(order).toMatchObject({ id: "order-1", total: 1000 });
    expect(store.createdOrder).toEqual({
      userId: "u1",
      address: ADDRESS,
      totals: { subtotal: 1000, shippingFee: 0, total: 1000 },
      lines: store.cart!.lines,
      expiresAt: new Date("2026-01-10T12:10:00.000Z"),
    });
    expect(store.log).toContain("decrementStock:p1:2");
    expect(store.log).toContain("publish:order-1");
  });

  it("keeps the transaction to the writes: claim, stock, create", async () => {
    await run();

    const begin = store.log.indexOf("begin");
    expect(store.log.slice(0, begin)).toEqual([
      "findCheckoutCart",
      "findAddress",
    ]);
    expect(store.log.slice(begin, store.log.indexOf("commit") + 1)).toEqual([
      "begin",
      "claimCartLines:cart-1:1",
      "decrementStock:p1:2",
      "createOrder",
      "commit",
    ]);
  });

  it("fails validation without opening a transaction", async () => {
    store.cart = { id: "cart-1", lines: [line("p1", 5, { stock: 4 })] };

    await expect(run()).rejects.toBeInstanceOf(OrderError);
    expect(store.log).not.toContain("begin");
  });

  it("claims the cart lines before touching stock", async () => {
    await run();

    const claim = store.log.indexOf("claimCartLines:cart-1:1");
    const decrement = store.log.indexOf("decrementStock:p1:2");
    expect(claim).toBeGreaterThan(-1);
    expect(claim).toBeLessThan(decrement);
  });

  it("fails with CART_CHANGED when the lines were already claimed", async () => {
    store.alreadyClaimed = 1;
    await expectCode("CART_CHANGED");
    expect(store.log.some((e) => e.startsWith("decrementStock"))).toBe(false);
  });

  it("decrements stock in productId order", async () => {
    store.cart = {
      id: "cart-1",
      lines: [line("p3", 1), line("p1", 1), line("p2", 1)],
    };

    await run();

    expect(store.log.filter((e) => e.startsWith("decrementStock"))).toEqual([
      "decrementStock:p1:1",
      "decrementStock:p2:1",
      "decrementStock:p3:1",
    ]);
  });

  it("publishes only after the transaction commits", async () => {
    await run();

    expect(store.log.indexOf("publish:order-1")).toBeGreaterThan(
      store.log.indexOf("commit"),
    );
  });

  it("publishes nothing when the commit fails", async () => {
    store.failCommit = true;

    await expect(run()).rejects.toThrow("commit failed");
    expect(store.log.some((e) => e.startsWith("publish"))).toBe(false);
  });

  it("still returns the order when publishing fails", async () => {
    const logger = store.logger();
    placeOrder = new PlaceOrder(store, store.publisher(true), logger, clock);

    await expect(run()).resolves.toMatchObject({ id: "order-1" });
    expect(logger.errors).toHaveLength(1);
  });

  it("fails with CART_EMPTY when there is no cart", async () => {
    store.cart = null;
    await expectCode("CART_EMPTY");
  });

  it("fails with ADDRESS_NOT_FOUND when the address is not the user's", async () => {
    store.address = null;
    await expectCode("ADDRESS_NOT_FOUND");
  });

  it("fails with PRODUCT_UNAVAILABLE for a hidden product", async () => {
    store.cart = { id: "cart-1", lines: [line("p1", 1, { isHidden: true })] };
    await expectCode("PRODUCT_UNAVAILABLE");
  });

  it("fails with INSUFFICIENT_STOCK when the cart asks for too much", async () => {
    store.cart = { id: "cart-1", lines: [line("p1", 5, { stock: 4 })] };
    await expectCode("INSUFFICIENT_STOCK");
  });

  it("fails with STOCK_CHANGED when the conditional decrement misses", async () => {
    store.outOfStock.add("p1");
    await expectCode("STOCK_CHANGED");
  });
});
