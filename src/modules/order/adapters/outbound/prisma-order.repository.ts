import { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ProductService } from "@/modules/product";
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

const addressSnapshotSelect = {
  fullName: true,
  phone: true,
  city: true,
  street: true,
  building: true,
} satisfies Prisma.AddressSelect;

export const orderDetailsSelect = {
  id: true,
  status: true,
  subtotal: true,
  shippingFee: true,
  total: true,
  createdAt: true,
  updatedAt: true,
  addressSnapshot: { select: addressSnapshotSelect },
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

const checkoutCartSelect = {
  id: true,
  items: {
    select: {
      id: true,
      quantity: true,
      product: {
        select: {
          id: true,
          name: true,
          summary: true,
          price: true,
          stock: true,
          isHidden: true,
        },
      },
    },
  },
} satisfies Prisma.CartSelect;

const cancellableOrderSelect = {
  id: true,
  userId: true,
  user: { select: { email: true, name: true } },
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

  async findCheckoutCart(userId: string): Promise<CheckoutCart | null> {
    const cart = await this.tx.cart.findUnique({
      where: { userId },
      select: checkoutCartSelect,
    });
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
    return this.tx.address.findFirst({
      where: { id: addressId, userId },
      select: addressSnapshotSelect,
    });
  }

  async claimCartLines(cartId: string, lines: CheckoutLine[]): Promise<number> {
    const { count } = await this.tx.cartItem.deleteMany({
      where: {
        cartId,
        OR: lines.map((line) => ({ id: line.itemId, quantity: line.quantity })),
      },
    });
    return count;
  }

  async decrementStock(productId: string, quantity: number): Promise<boolean> {
    const { count } = await this.tx.product.updateMany({
      where: { id: productId, isHidden: false, stock: { gte: quantity } },
      data: {
        stock: { decrement: quantity },
        soldQuantity: { increment: quantity },
      },
    });
    return count === 1;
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

  async restoreStock(lines: StockLine[]): Promise<void> {
    await ProductService.restoreStock(lines, this.tx);
  }
}

function toCancelledOrder(order: CancellableOrderRow): CancelledOrder {
  const lines: StockLine[] = [];
  for (const item of order.items) {
    if (item.productId !== null) {
      lines.push({ productId: item.productId, quantity: item.quantity });
    }
  }

  return {
    id: order.id,
    userId: order.userId,
    email: order.user?.email ?? null,
    name: order.user?.name ?? null,
    lines,
  };
}
