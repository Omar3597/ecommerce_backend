import {
  calculateTotals,
  checkLines,
  ensureCartHasLines,
  orderExpiresAt,
  sortByProductId,
  type PlacedOrder,
} from "@/modules/order/core/domain/order";
import { OrderError } from "@/modules/order/core/domain/order.errors";
import type {
  Clock,
  OrderEventPublisher,
  OrderLogger,
  OrderRepository,
} from "@/modules/order/core/ports";

export type PlaceOrderInput = { userId: string; addressId: string };

export class PlaceOrder {
  constructor(
    private readonly repository: OrderRepository,
    private readonly events: OrderEventPublisher,
    private readonly logger: OrderLogger,
    private readonly clock: Clock = () => new Date(),
  ) {}

  async execute({ userId, addressId }: PlaceOrderInput): Promise<PlacedOrder> {
    // Reads and validation run outside the transaction. They are advisory:
    // every write below re-checks its own condition atomically.
    const cart = ensureCartHasLines(
      await this.repository.findCheckoutCart(userId),
    );

    const address = await this.repository.findAddress(userId, addressId);
    if (!address) {
      throw new OrderError("ADDRESS_NOT_FOUND", "Address not found");
    }

    checkLines(cart.lines);
    const totals = calculateTotals(cart.lines);
    const expiresAt = orderExpiresAt(this.clock());

    const order = await this.repository.transaction(async (uow) => {
      // Claim the lines first: a concurrent checkout, or a cart edited since
      // the read, deletes fewer lines here and rolls back.
      const claimed = await uow.claimCartLines(cart.id, cart.lines);
      if (claimed !== cart.lines.length) {
        throw new OrderError(
          "CART_CHANGED",
          "Cart changed. Please refresh your cart",
        );
      }

      for (const line of sortByProductId(cart.lines, (l) => l.product.id)) {
        const updated = await uow.decrementStock(line.product.id, line.quantity);
        if (!updated) {
          throw new OrderError(
            "STOCK_CHANGED",
            "Stock changed. Please refresh your cart",
          );
        }
      }

      return uow.createOrder({
        userId,
        address,
        totals,
        lines: cart.lines,
        expiresAt,
      });
    });

    // Committed from here on: the order exists whatever happens next.
    this.logger.info(
      { action: "CREATE_ORDER", userId, addressId, entityId: order.id },
      "Order created",
    );
    try {
      await this.events.orderCreated(order.id);
    } catch (err) {
      this.logger.error(
        { err, orderId: order.id },
        "Failed to publish order created event",
      );
    }

    return order;
  }
}
