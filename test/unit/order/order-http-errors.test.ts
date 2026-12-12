import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import { createOrderRouter } from "@/modules/order/adapters/inbound/http/order.routes";
import { OrderController } from "@/modules/order/adapters/inbound/http/order.controller";
import { ORDER_ERROR_STATUS } from "@/modules/order/adapters/inbound/http/order.contract";
import { PlaceOrder } from "@/modules/order/core/use-cases/place-order";
import { OrderQueries } from "@/modules/order/core/use-cases/order-queries";
import { errHandler } from "@/shared/errors/errHandler";
import { FakeOrderStore, clock, line } from "./fakes";

/**
 * The HTTP error path of the order module, end to end but without a database:
 * use case throws OrderError → router maps it to AppError → global errHandler
 * writes the response.
 */

// Lets a test run the global errHandler as if NODE_ENV were "production".
const envOverride = vi.hoisted(() => ({ production: false }));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getConfig: () => {
      const config = actual.getConfig();
      return envOverride.production ? { ...config, env: "production" } : config;
    },
  };
});

const ADDRESS_ID = "6f1c2a6e-1f5b-4a43-9d5e-0b7d3c2a9e11";
const ORDER_ID = "0d9a7b52-4c1e-4f6a-8b3d-2e5f6a7b8c9d";

describe("Order HTTP errors", () => {
  let store: FakeOrderStore;
  let app: express.Express;

  beforeEach(() => {
    store = new FakeOrderStore();
    store.cart = { id: "cart-1", lines: [line("p1", 2)] };

    const controller = new OrderController(
      new PlaceOrder(store, store.publisher(), store.logger(), clock),
      new OrderQueries(store),
    );

    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      Object.assign(req, { user: { id: "u1" } });
      next();
    });
    app.use("/orders", createOrderRouter(controller));
    app.use(errHandler);
  });

  afterEach(() => {
    envOverride.production = false;
  });

  const placeOrder = () =>
    request(app).post("/orders").send({ addressId: ADDRESS_ID });

  const cases: Array<{
    code: keyof typeof ORDER_ERROR_STATUS;
    status: number;
    message: string;
    arrange: (store: FakeOrderStore) => void;
  }> = [
    {
      code: "CART_EMPTY",
      status: 409,
      message: "Cart is empty",
      arrange: (s) => {
        s.cart = null;
      },
    },
    {
      code: "ADDRESS_NOT_FOUND",
      status: 404,
      message: "Address not found",
      arrange: (s) => {
        s.address = null;
      },
    },
    {
      code: "PRODUCT_UNAVAILABLE",
      status: 409,
      message: "One or more products are unavailable",
      arrange: (s) => {
        s.cart = { id: "cart-1", lines: [line("p1", 1, { isHidden: true })] };
      },
    },
    {
      code: "INSUFFICIENT_STOCK",
      status: 409,
      message: "Not enough stock for: Product p1",
      arrange: (s) => {
        s.cart = { id: "cart-1", lines: [line("p1", 5, { stock: 4 })] };
      },
    },
    {
      code: "CART_CHANGED",
      status: 409,
      message: "Cart changed. Please refresh your cart",
      arrange: (s) => {
        s.alreadyClaimed = 1;
      },
    },
    {
      code: "STOCK_CHANGED",
      status: 409,
      message: "Stock changed. Please refresh your cart",
      arrange: (s) => {
        s.outOfStock.add("p1");
      },
    },
  ];

  it.each(cases)(
    "POST /orders maps $code to $status",
    async ({ code, status, message, arrange }) => {
      arrange(store);

      const response = await placeOrder();

      expect(ORDER_ERROR_STATUS[code]).toBe(status);
      expect(response.status).toBe(status);
      expect(response.body).toMatchObject({ status: "fail", message });
    },
  );

  it("GET /orders/:orderId maps ORDER_NOT_FOUND to 404", async () => {
    const response = await request(app).get(`/orders/${ORDER_ID}`);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      status: "fail",
      message: "Order not found",
    });
  });

  it("has a status for every error code", () => {
    expect(Object.keys(ORDER_ERROR_STATUS).sort()).toEqual(
      [...cases.map((c) => c.code), "ORDER_NOT_FOUND"].sort(),
    );
  });

  it("returns 400 for an invalid body before running the use case", async () => {
    const response = await request(app).post("/orders").send({ addressId: "x" });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      status: "fail",
      message: "Validation failed",
    });
    expect(store.log).toEqual([]);
  });

  it("lets an unexpected error through as a 500", async () => {
    store.failCommit = true;

    const response = await placeOrder();

    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({
      status: "error",
      message: "commit failed",
    });
  });

  describe("in production", () => {
    beforeEach(() => {
      envOverride.production = true;
    });

    it("sends only status and message for an order error", async () => {
      store.cart = null;

      const response = await placeOrder();

      expect(response.status).toBe(409);
      expect(response.body).toEqual({ status: "fail", message: "Cart is empty" });
    });

    it("hides the message of an unexpected error", async () => {
      store.failCommit = true;

      const response = await placeOrder();

      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        status: "error",
        message: "Something went wrong",
      });
    });
  });
});
