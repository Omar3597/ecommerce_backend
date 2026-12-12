import { describe, it, expect, beforeEach } from "vitest";
import {
  AdvanceShipping,
  ExpireOrder,
} from "@/modules/order/core/use-cases/order-lifecycle";
import { OrderQueries } from "@/modules/order/core/use-cases/order-queries";
import { OrderError } from "@/modules/order/core/domain/order.errors";
import { FakeOrderStore, clock } from "./fakes";

describe("ExpireOrder", () => {
  let store: FakeOrderStore;

  beforeEach(() => {
    store = new FakeOrderStore();
  });

  it("restores stock and notifies when the order was pending", async () => {
    store.cancellable = {
      id: "o1",
      userId: "u1",
      email: "a@b.c",
      name: "A",
      lines: [{ productId: "p1", quantity: 2 }],
    };

    await new ExpireOrder(store, store.notifier(), store.logger()).execute("o1");

    expect(store.log).toContain("restoreStock:p1:2");
    expect(store.log).toContain("notify:o1");
  });

  it("restores stock in productId order", async () => {
    store.cancellable = {
      id: "o1",
      userId: "u1",
      email: null,
      name: null,
      lines: [
        { productId: "p2", quantity: 1 },
        { productId: "p1", quantity: 3 },
      ],
    };

    await new ExpireOrder(store, store.notifier(), store.logger()).execute("o1");

    expect(store.log).toContain("restoreStock:p1:3,p2:1");
  });

  it("does nothing when the order is not pending", async () => {
    await new ExpireOrder(store, store.notifier(), store.logger()).execute("o1");

    expect(store.log).toEqual(["begin", "cancelIfPending:o1", "commit"]);
  });
});

describe("AdvanceShipping", () => {
  it("advances both transitions using the 3-day threshold", async () => {
    const store = new FakeOrderStore();

    await new AdvanceShipping(store, store.logger(), clock).execute();

    expect(store.log).toContain("markPaidAsShipped");
    expect(store.log).toContain(
      "markShippedAsDelivered:2026-01-07T12:00:00.000Z",
    );
  });
});

describe("OrderQueries", () => {
  it("fails with ORDER_NOT_FOUND for an unknown order", async () => {
    const queries = new OrderQueries(new FakeOrderStore());

    const err = await queries.get("u1", "missing").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(OrderError);
    expect((err as OrderError).code).toBe("ORDER_NOT_FOUND");
  });
});
