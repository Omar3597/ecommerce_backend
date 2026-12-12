import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import type { Queue } from "bullmq";
import app from "@/app";
import { prisma } from "@/lib/prisma";
import { JOB_NAMES } from "@/infra/queue";
import {
  OrderExpirationService,
  ShippingSimulatorService,
} from "@/modules/order";
import {
  resetDatabase,
  seedUser,
  seedCategoryAndProduct,
  seedAddress,
  seedCartWithItem,
  seedOrder,
} from "../utils/testHelpers";

const FAKE_UUID = "00000000-0000-0000-0000-000000000000";
const DAY_MS = 24 * 60 * 60 * 1000;

describe("Order Integration Tests", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  /**
   * Seeds a user with an address and a cart holding 2 units of a product
   * (price 5000, stock 10).
   */
  const seedOrderPrerequisites = async (
    productOverrides: { stock?: number; isHidden?: boolean } = {},
    quantity = 2,
  ) => {
    const { user, token } = await seedUser();
    const { address } = await seedAddress(user.id);
    const { product } = await seedCategoryAndProduct({
      stock: 10,
      price: 5000,
      ...productOverrides,
    });
    const { cart, cartItem } = await seedCartWithItem(
      user.id,
      product.id,
      quantity,
    );
    return { user, token, address, product, cart, cartItem };
  };

  const placeOrder = (token: string, addressId: string) =>
    request(app)
      .post("/api/v1/orders")
      .set("Authorization", `Bearer ${token}`)
      .send({ addressId });

  const productState = (id: string) =>
    prisma.product.findUniqueOrThrow({
      where: { id },
      select: { stock: true, soldQuantity: true },
    });

  // ─── POST /orders ──────────────────────────────────────────────────────────

  describe("POST /api/v1/orders", () => {
    it("creates a PENDING order and returns its summary", async () => {
      const { token, address } = await seedOrderPrerequisites();

      const response = await placeOrder(token, address.id);

      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        status: "success",
        data: {
          order: {
            id: expect.any(String),
            status: "PENDING",
            total: 10000,
            createdAt: expect.any(String),
          },
        },
      });
    });

    it("decrements stock, clears the cart and stores snapshots", async () => {
      const { user, token, address, product, cart } =
        await seedOrderPrerequisites();

      const response = await placeOrder(token, address.id);
      const orderId = response.body.data.order.id;

      expect(await productState(product.id)).toEqual({
        stock: 8,
        soldQuantity: 2,
      });
      expect(await prisma.cartItem.count({ where: { cartId: cart.id } })).toBe(
        0,
      );

      const order = await prisma.order.findUniqueOrThrow({
        where: { id: orderId },
        include: {
          addressSnapshot: true,
          items: { include: { productSnapshot: true } },
        },
      });
      expect(order).toMatchObject({
        userId: user.id,
        status: "PENDING",
        subtotal: 10000,
        shippingFee: 0,
        total: 10000,
        addressSnapshot: {
          fullName: address.fullName,
          phone: address.phone,
          city: address.city,
          street: address.street,
          building: address.building,
        },
      });
      expect(order.items).toHaveLength(1);
      expect(order.items[0]).toMatchObject({
        productId: product.id,
        quantity: 2,
        productSnapshot: {
          name: product.name,
          summary: product.summary,
          price: 5000,
        },
      });

      const ttlMs = order.expiresAt.getTime() - order.createdAt.getTime();
      expect(ttlMs).toBeGreaterThan(9 * 60 * 1000);
      expect(ttlMs).toBeLessThanOrEqual(10 * 60 * 1000 + 1000);
    });

    it("creates one order when the same cart is checked out twice at once", async () => {
      const { token, address, product } = await seedOrderPrerequisites();

      const responses = await Promise.all([
        placeOrder(token, address.id),
        placeOrder(token, address.id),
      ]);

      expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
      const conflict = responses.find((r) => r.status === 409)!;
      expect(conflict.body.message).toBe(
        "Cart changed. Please refresh your cart",
      );
      expect(await prisma.order.count()).toBe(1);
      expect(await productState(product.id)).toEqual({
        stock: 8,
        soldQuantity: 2,
      });
    });

    it("returns 400 when addressId is not a UUID", async () => {
      const { token } = await seedOrderPrerequisites();

      const response = await placeOrder(token, "not-a-uuid");

      expect(response.status).toBe(400);
      expect(response.body.message).toBe("Validation failed");
    });

    it("returns 400 when the body has unknown fields", async () => {
      const { token, address } = await seedOrderPrerequisites();

      const response = await request(app)
        .post("/api/v1/orders")
        .set("Authorization", `Bearer ${token}`)
        .send({ addressId: address.id, extra: true });

      expect(response.status).toBe(400);
    });

    it("returns 401 without a token", async () => {
      const response = await request(app)
        .post("/api/v1/orders")
        .send({ addressId: FAKE_UUID });

      expect(response.status).toBe(401);
    });

    it("returns 404 when the cart is empty", async () => {
      const { user, token } = await seedUser();
      const { address } = await seedAddress(user.id);

      const response = await placeOrder(token, address.id);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({
        status: "fail",
        message: "Cart is empty",
      });
    });

    it("returns 404 for another user's address and changes nothing", async () => {
      const { token, product, cart } = await seedOrderPrerequisites();
      const { user: other } = await seedUser();
      const { address: otherAddress } = await seedAddress(other.id);

      const response = await placeOrder(token, otherAddress.id);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({
        status: "fail",
        message: "Address not found",
      });
      expect(await productState(product.id)).toEqual({
        stock: 10,
        soldQuantity: 0,
      });
      expect(await prisma.cartItem.count({ where: { cartId: cart.id } })).toBe(
        1,
      );
      expect(await prisma.order.count()).toBe(0);
    });

    it("returns 404 when a product is hidden", async () => {
      const { token, address } = await seedOrderPrerequisites({
        isHidden: true,
      });

      const response = await placeOrder(token, address.id);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({
        status: "fail",
        message: "One or more products are unavailable",
      });
      expect(await prisma.order.count()).toBe(0);
    });

    it("returns 400 when stock is too low and changes nothing", async () => {
      const { token, address, product, cart } = await seedOrderPrerequisites(
        { stock: 1 },
        2,
      );

      const response = await placeOrder(token, address.id);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        status: "fail",
        message: `Not enough stock for: ${product.name}`,
      });
      expect(await productState(product.id)).toEqual({
        stock: 1,
        soldQuantity: 0,
      });
      expect(await prisma.cartItem.count({ where: { cartId: cart.id } })).toBe(
        1,
      );
      expect(await prisma.order.count()).toBe(0);
    });
  });

  // ─── GET /orders ───────────────────────────────────────────────────────────

  describe("GET /api/v1/orders", () => {
    it("lists the user's orders, newest first", async () => {
      const { user, token, address, product } = await seedOrderPrerequisites();
      const item = {
        productId: product.id,
        productName: product.name,
        productPrice: product.price,
        quantity: 1,
      };
      const { order: older } = await seedOrder(user.id, address.id, [item]);
      await prisma.order.update({
        where: { id: older.id },
        data: { createdAt: new Date(Date.now() - DAY_MS) },
      });
      const { order: newer } = await seedOrder(user.id, address.id, [item]);

      const response = await request(app)
        .get("/api/v1/orders")
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body.status).toBe("success");
      expect(response.body.results).toBe(2);
      expect(
        response.body.data.orders.map((o: { id: string }) => o.id),
      ).toEqual([newer.id, older.id]);
    });

    it("does not list other users' orders", async () => {
      const { token: otherToken } = await seedUser();
      const { token, address } = await seedOrderPrerequisites();
      await placeOrder(token, address.id);

      const response = await request(app)
        .get("/api/v1/orders")
        .set("Authorization", `Bearer ${otherToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        status: "success",
        results: 0,
        data: { orders: [] },
      });
    });

    it("returns 401 without a token", async () => {
      const response = await request(app).get("/api/v1/orders");
      expect(response.status).toBe(401);
    });
  });

  // ─── GET /orders/:orderId ──────────────────────────────────────────────────

  describe("GET /api/v1/orders/:orderId", () => {
    it("returns the order with its snapshots", async () => {
      const { token, address, product } = await seedOrderPrerequisites();
      const createRes = await placeOrder(token, address.id);
      const orderId = createRes.body.data.order.id;

      const response = await request(app)
        .get(`/api/v1/orders/${orderId}`)
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        status: "success",
        data: {
          order: {
            id: orderId,
            status: "PENDING",
            subtotal: 10000,
            shippingFee: 0,
            total: 10000,
            createdAt: expect.any(String),
            updatedAt: expect.any(String),
            addressSnapshot: {
              fullName: address.fullName,
              phone: address.phone,
              city: address.city,
              street: address.street,
              building: address.building,
            },
            items: [
              {
                id: expect.any(String),
                quantity: 2,
                productSnapshot: {
                  id: expect.any(String),
                  name: product.name,
                  summary: product.summary,
                  price: 5000,
                },
              },
            ],
          },
        },
      });
    });

    it("returns 400 when orderId is not a UUID", async () => {
      const { token } = await seedUser();

      const response = await request(app)
        .get("/api/v1/orders/invalid-id")
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(400);
    });

    it("returns 404 for an order that does not exist", async () => {
      const { token } = await seedUser();

      const response = await request(app)
        .get(`/api/v1/orders/${FAKE_UUID}`)
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({
        status: "fail",
        message: "Order not found",
      });
    });

    it("returns 404 for another user's order", async () => {
      const { token, address } = await seedOrderPrerequisites();
      const createRes = await placeOrder(token, address.id);
      const { token: otherToken } = await seedUser();

      const response = await request(app)
        .get(`/api/v1/orders/${createRes.body.data.order.id}`)
        .set("Authorization", `Bearer ${otherToken}`);

      expect(response.status).toBe(404);
      expect(response.body.message).toBe("Order not found");
    });

    it("returns 401 without a token", async () => {
      const response = await request(app).get(`/api/v1/orders/${FAKE_UUID}`);
      expect(response.status).toBe(401);
    });
  });

  // ─── Order expiration (worker) ─────────────────────────────────────────────

  describe("OrderExpirationService.handleExpiredOrder", () => {
    const makeService = () => {
      const add = vi.fn().mockResolvedValue(undefined);
      const emailQueue = { add } as unknown as Queue;
      return { service: new OrderExpirationService(emailQueue), add };
    };

    it("cancels a pending order, restores stock and queues the email", async () => {
      const { user, token, address, product } = await seedOrderPrerequisites();
      const createRes = await placeOrder(token, address.id);
      const orderId = createRes.body.data.order.id;
      const { service, add } = makeService();

      await service.handleExpiredOrder({ orderId });

      const order = await prisma.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      expect(order.status).toBe("CANCELLED");
      expect(await productState(product.id)).toEqual({
        stock: 10,
        soldQuantity: 0,
      });
      expect(add).toHaveBeenCalledTimes(1);
      expect(add).toHaveBeenCalledWith(JOB_NAMES.EMAIL.ORDER_CANCELLED, {
        orderId,
        userId: user.id,
        email: user.email,
        name: user.name,
      });
    });

    it("does nothing on a second run", async () => {
      const { token, address, product } = await seedOrderPrerequisites();
      const createRes = await placeOrder(token, address.id);
      const orderId = createRes.body.data.order.id;
      const { service, add } = makeService();

      await service.handleExpiredOrder({ orderId });
      await service.handleExpiredOrder({ orderId });

      expect(await productState(product.id)).toEqual({
        stock: 10,
        soldQuantity: 0,
      });
      expect(add).toHaveBeenCalledTimes(1);
    });

    it("cancels once when two expiry jobs run at the same time", async () => {
      const { token, address, product } = await seedOrderPrerequisites();
      const createRes = await placeOrder(token, address.id);
      const orderId = createRes.body.data.order.id;
      const { service, add } = makeService();

      await expect(
        Promise.all([
          service.handleExpiredOrder({ orderId }),
          service.handleExpiredOrder({ orderId }),
        ]),
      ).resolves.toEqual([undefined, undefined]);

      expect(await productState(product.id)).toEqual({
        stock: 10,
        soldQuantity: 0,
      });
      expect(add).toHaveBeenCalledTimes(1);
    });

    it("leaves a non-pending order untouched", async () => {
      const { user, address, product } = await seedOrderPrerequisites();
      const { order } = await seedOrder(
        user.id,
        address.id,
        [
          {
            productId: product.id,
            productName: product.name,
            productPrice: product.price,
            quantity: 2,
          },
        ],
        { status: "PAID" },
      );
      const { service, add } = makeService();

      await service.handleExpiredOrder({ orderId: order.id });

      const after = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(after.status).toBe("PAID");
      expect(await productState(product.id)).toEqual({
        stock: 10,
        soldQuantity: 0,
      });
      expect(add).not.toHaveBeenCalled();
    });

    it("ignores an order that does not exist", async () => {
      const { service, add } = makeService();

      await expect(
        service.handleExpiredOrder({ orderId: FAKE_UUID }),
      ).resolves.toBeUndefined();
      expect(add).not.toHaveBeenCalled();
    });
  });

  // ─── Shipping simulator (scheduler) ────────────────────────────────────────

  describe("ShippingSimulatorService.simulate", () => {
    const seedWithStatus = async (
      status: "PENDING" | "PAID" | "SHIPPED",
      ageDays = 0,
    ) => {
      const { user } = await seedUser();
      const { address } = await seedAddress(user.id);
      const { product } = await seedCategoryAndProduct();
      const { order } = await seedOrder(
        user.id,
        address.id,
        [
          {
            productId: product.id,
            productName: product.name,
            productPrice: product.price,
            quantity: 1,
          },
        ],
        { status },
      );
      if (ageDays > 0) {
        await prisma.order.update({
          where: { id: order.id },
          data: { createdAt: new Date(Date.now() - ageDays * DAY_MS) },
        });
      }
      return order.id;
    };

    const statusOf = async (id: string) =>
      (await prisma.order.findUniqueOrThrow({ where: { id } })).status;

    it("moves PAID orders to SHIPPED", async () => {
      const id = await seedWithStatus("PAID");

      await new ShippingSimulatorService().simulate();

      expect(await statusOf(id)).toBe("SHIPPED");
    });

    it("moves SHIPPED orders older than 3 days to DELIVERED", async () => {
      const id = await seedWithStatus("SHIPPED", 4);

      await new ShippingSimulatorService().simulate();

      expect(await statusOf(id)).toBe("DELIVERED");
    });

    it("moves an old PAID order only one step per run", async () => {
      const id = await seedWithStatus("PAID", 5);

      await new ShippingSimulatorService().simulate();
      expect(await statusOf(id)).toBe("SHIPPED");

      await new ShippingSimulatorService().simulate();
      expect(await statusOf(id)).toBe("DELIVERED");
    });

    it("keeps recent SHIPPED orders and PENDING orders as they are", async () => {
      const shipped = await seedWithStatus("SHIPPED", 1);
      const pending = await seedWithStatus("PENDING", 5);

      await new ShippingSimulatorService().simulate();

      expect(await statusOf(shipped)).toBe("SHIPPED");
      expect(await statusOf(pending)).toBe("PENDING");
    });
  });
});
