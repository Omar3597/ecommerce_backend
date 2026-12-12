import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { findAddressSnapshot } from "@/modules/address";
import { deleteExactCartItems, findCartForCheckout } from "@/modules/cart";
import { returnStock, takeStock } from "@/modules/product";
import type {
  AddressSnapshot,
  CancelledOrder,
  CheckoutCart,
  CheckoutLine,
  NewOrder,
  OrderDetails,
  PlacedOrder,
  StockLine,
} from "@/modules/order/core/domain/order";
import type {
  OrderRepository,
  OrderUnitOfWork,
} from "@/modules/order/core/ports";

// This adapter only touches the order module's own tables. Cart, address and
// product data go through the functions those modules export.

export const orderDetailsSelect = {
  id: true,
  status: true,
  subtotal: true,
  shippingFee: true,
  total: true,
  createdAt: true,
  updatedAt: true,
  addressSnapshot: {
    select: {
      fullName: true,
      phone: true,
      city: true,
      street: true,
      building: true,
    },
  },
  items: {
    select: {
      id: true,
      quantity: true,
      productSnapshot: {
        select: { id: true, name: true, summary: true, price: true },
      },
    },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.OrderSelect;

const placedOrderSelect = {
  id: true,
  status: true,
  total: true,
  createdAt: true,
} satisfies Prisma.OrderSelect;

const cancellableOrderSelect = {
  id: true,
  userId: true,
  items: { select: { productId: true, quantity: true } },
} satisfies Prisma.OrderSelect;

type CancellableOrderRow = Prisma.OrderGetPayload<{
  select: typeof cancellableOrderSelect;
}>;

export class PrismaOrderRepository implements OrderRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  transaction<T>(work: (uow: OrderUnitOfWork) => Promise<T>): Promise<T> {
    return this.db.$transaction((tx) => work(new PrismaOrderUnitOfWork(tx)));
  }

  async findCheckoutCart(userId: string): Promise<CheckoutCart | null> {
    const cart = await findCartForCheckout(userId, this.db);
    if (!cart) return null;

    return {
      id: cart.id,
      lines: cart.items.map((item) => ({
        itemId: item.id,
        quantity: item.quantity,
        product: item.product,
      })),
    };
  }

  findAddress(userId: string, addressId: string): Promise<AddressSnapshot | null> {
    return findAddressSnapshot(addressId, userId, this.db);
  }

  listForUser(userId: string): Promise<OrderDetails[]> {
    return this.db.order.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      select: orderDetailsSelect,
    });
  }

  findForUser(userId: string, orderId: string): Promise<OrderDetails | null> {
    return this.db.order.findFirst({
      where: { id: orderId, userId },
      select: orderDetailsSelect,
    });
  }

  async markPaidAsShipped(): Promise<number> {
    const { count } = await this.db.order.updateMany({
      where: { status: "PAID" },
      data: { status: "SHIPPED" },
    });
    return count;
  }

  async markShippedAsDelivered(createdBefore: Date): Promise<number> {
    const { count } = await this.db.order.updateMany({
      where: { status: "SHIPPED", createdAt: { lte: createdBefore } },
      data: { status: "DELIVERED" },
    });
    return count;
  }
}

class PrismaOrderUnitOfWork implements OrderUnitOfWork {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  claimCartLines(cartId: string, lines: CheckoutLine[]): Promise<number> {
    return deleteExactCartItems(
      cartId,
      lines.map((line) => ({ id: line.itemId, quantity: line.quantity })),
      this.tx,
    );
  }

  decrementStock(productId: string, quantity: number): Promise<boolean> {
    return takeStock(productId, quantity, this.tx);
  }

  createOrder(order: NewOrder): Promise<PlacedOrder> {
    return this.tx.order.create({
      data: {
        userId: order.userId,
        status: "PENDING",
        subtotal: order.totals.subtotal,
        shippingFee: order.totals.shippingFee,
        total: order.totals.total,
        expiresAt: order.expiresAt,
        addressSnapshot: { create: order.address },
        items: {
          create: order.lines.map((line) => ({
            quantity: line.quantity,
            product: { connect: { id: line.product.id } },
            productSnapshot: {
              create: {
                name: line.product.name,
                summary: line.product.summary,
                price: line.product.price,
              },
            },
          })),
        },
      },
      select: placedOrderSelect,
    });
  }

  async cancelIfPending(orderId: string): Promise<CancelledOrder | null> {
    // The status condition is checked by the write itself, so a concurrent
    // run gets count 0 instead of acting on a stale read.
    const { count } = await this.tx.order.updateMany({
      where: { id: orderId, status: "PENDING" },
      data: { status: "CANCELLED" },
    });
    if (count === 0) return null;

    const order = await this.tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: cancellableOrderSelect,
    });
    return toCancelledOrder(order);
  }

  restoreStock(lines: StockLine[]): Promise<void> {
    return returnStock(lines, this.tx);
  }
}

function toCancelledOrder(order: CancellableOrderRow): CancelledOrder {
  const lines: StockLine[] = [];
  for (const item of order.items) {
    if (item.productId !== null) {
      lines.push({ productId: item.productId, quantity: item.quantity });
    }
  }
  return { id: order.id, userId: order.userId, lines };
}
