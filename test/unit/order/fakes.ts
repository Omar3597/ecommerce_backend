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
  OrderEventPublisher,
  OrderLogger,
  OrderNotifier,
  OrderRepository,
  OrderUnitOfWork,
} from "@/modules/order/core/ports";

export const NOW = new Date("2026-01-10T12:00:00.000Z");
export const clock = () => NOW;

export function line(
  productId: string,
  quantity: number,
  product: Partial<CheckoutLine["product"]> = {},
): CheckoutLine {
  return {
    itemId: `item-${productId}`,
    quantity,
    product: {
      id: productId,
      name: `Product ${productId}`,
      summary: "summary",
      price: 100,
      stock: 10,
      isHidden: false,
      ...product,
    },
  };
}

export const ADDRESS: AddressSnapshot = {
  fullName: "John Doe",
  phone: "+1234567890",
  city: "City",
  street: "Street",
  building: null,
};

/**
 * In-memory repository. Every call is appended to `log`, together with the
 * calls of the fake publisher, notifier and logger built from it, so tests
 * can assert ordering (e.g. "published after commit").
 */
export class FakeOrderStore implements OrderRepository, OrderUnitOfWork {
  log: string[] = [];

  cart: CheckoutCart | null = null;
  address: AddressSnapshot | null = ADDRESS;
  orders: OrderDetails[] = [];
  /** Products whose conditional decrement matches nothing. */
  outOfStock = new Set<string>();
  cancellable: CancelledOrder | null = null;
  /** Simulates the commit itself failing after `work` succeeded. */
  failCommit = false;
  shipped = 0;
  delivered = 0;
  failShipping = false;

  async transaction<T>(work: (uow: OrderUnitOfWork) => Promise<T>): Promise<T> {
    this.log.push("begin");
    try {
      const result = await work(this);
      if (this.failCommit) throw new Error("commit failed");
      this.log.push("commit");
      return result;
    } catch (err) {
      this.log.push("rollback");
      throw err;
    }
  }

  async listForUser(): Promise<OrderDetails[]> {
    return this.orders;
  }

  async findForUser(_userId: string, orderId: string) {
    return this.orders.find((o) => o.id === orderId) ?? null;
  }

  async markPaidAsShipped(): Promise<number> {
    this.log.push("markPaidAsShipped");
    if (this.failShipping) throw new Error("db down");
    return this.shipped;
  }

  async markShippedAsDelivered(createdBefore: Date): Promise<number> {
    this.log.push(`markShippedAsDelivered:${createdBefore.toISOString()}`);
    if (this.failShipping) throw new Error("db down");
    return this.delivered;
  }

  async findCheckoutCart(): Promise<CheckoutCart | null> {
    this.log.push("findCheckoutCart");
    return this.cart;
  }

  async findAddress(): Promise<AddressSnapshot | null> {
    this.log.push("findAddress");
    return this.address;
  }

  /** Lines a concurrent checkout already took; claiming them deletes nothing. */
  alreadyClaimed = 0;

  async claimCartLines(cartId: string, lines: CheckoutLine[]): Promise<number> {
    this.log.push(`claimCartLines:${cartId}:${lines.length}`);
    return lines.length - this.alreadyClaimed;
  }

  async decrementStock(productId: string, quantity: number): Promise<boolean> {
    this.log.push(`decrementStock:${productId}:${quantity}`);
    return !this.outOfStock.has(productId);
  }

  createdOrder: NewOrder | null = null;

  async createOrder(order: NewOrder): Promise<PlacedOrder> {
    this.log.push("createOrder");
    this.createdOrder = order;
    return {
      id: "order-1",
      status: "PENDING",
      total: order.totals.total,
      createdAt: NOW,
    };
  }

  async cancelIfPending(orderId: string): Promise<CancelledOrder | null> {
    this.log.push(`cancelIfPending:${orderId}`);
    const cancelled = this.cancellable;
    this.cancellable = null;
    return cancelled;
  }

  async restoreStock(lines: StockLine[]): Promise<void> {
    this.log.push(
      `restoreStock:${lines.map((l) => `${l.productId}:${l.quantity}`).join(",")}`,
    );
  }

  publisher(fail = false): OrderEventPublisher {
    return {
      orderCreated: async (orderId) => {
        this.log.push(`publish:${orderId}`);
        if (fail) throw new Error("bus down");
      },
    };
  }

  notifier(fail = false): OrderNotifier {
    return {
      orderCancelled: async (order) => {
        this.log.push(`notify:${order.id}`);
        if (fail) throw new Error("queue down");
      },
    };
  }

  logger(): OrderLogger & { errors: unknown[] } {
    const errors: unknown[] = [];
    return {
      errors,
      info: () => {},
      error: (obj) => {
        errors.push(obj);
      },
    };
  }
}
