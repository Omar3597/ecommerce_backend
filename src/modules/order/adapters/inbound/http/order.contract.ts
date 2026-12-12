import { z } from "zod";
import type {
  OrderDetails,
  PlacedOrder,
} from "@/modules/order/core/domain/order";
import type { OrderErrorCode } from "@/modules/order/core/domain/order.errors";

// ─── Requests ────────────────────────────────────────────────────────────────

export const createOrderSchema = z.object({
  body: z
    .object({
      addressId: z.uuid("Invalid address ID"),
    })
    .strict(),
});

export const getOrderByIdSchema = z.object({
  params: z.object({
    orderId: z.uuid("Invalid order ID"),
  }),
});

// ─── Errors ──────────────────────────────────────────────────────────────────

export const ORDER_ERROR_STATUS: Record<OrderErrorCode, number> = {
  CART_EMPTY: 404,
  ADDRESS_NOT_FOUND: 404,
  PRODUCT_UNAVAILABLE: 404,
  INSUFFICIENT_STOCK: 400,
  CART_CHANGED: 409,
  STOCK_CHANGED: 409,
  ORDER_NOT_FOUND: 404,
};

// ─── Responses ───────────────────────────────────────────────────────────────

export function toPlacedOrderDto(order: PlacedOrder) {
  return {
    id: order.id,
    status: order.status,
    total: order.total,
    createdAt: order.createdAt,
  };
}

export function toOrderDto(order: OrderDetails) {
  return {
    id: order.id,
    status: order.status,
    subtotal: order.subtotal,
    shippingFee: order.shippingFee,
    total: order.total,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    addressSnapshot: order.addressSnapshot && {
      fullName: order.addressSnapshot.fullName,
      phone: order.addressSnapshot.phone,
      city: order.addressSnapshot.city,
      street: order.addressSnapshot.street,
      building: order.addressSnapshot.building,
    },
    items: order.items.map((item) => ({
      id: item.id,
      quantity: item.quantity,
      productSnapshot: {
        id: item.productSnapshot.id,
        name: item.productSnapshot.name,
        summary: item.productSnapshot.summary,
        price: item.productSnapshot.price,
      },
    })),
  };
}
