import {
  calculateTotals,
  checkLines,
  ensureCartHasLines,
  orderExpiresAt,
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
    return this.repository.transaction(async (uow) => {
      const cart = ensureCartHasLines(await uow.findCheckoutCart(userId));

      const address = await uow.findAddress(userId, addressId);
      if (!address) {
        throw new OrderError("ADDRESS_NOT_FOUND", "Address not found");
      }

      checkLines(cart.lines);
      const totals = calculateTotals(cart.lines);

      const order = await uow.createOrder({
        userId,
        address,
        totals,
        lines: cart.lines,
        expiresAt: orderExpiresAt(this.clock()),
      });

      for (const line of cart.lines) {
        const updated = await uow.decrementStock(line.product.id, line.quantity);
        if (!updated) {
          throw new OrderError(
            "STOCK_CHANGED",
            "Stock changed. Please refresh your cart",
          );
        }
      }

      await uow.clearCart(cart.id);

      this.logger.info(
        { action: "CREATE_ORDER", userId, addressId, entityId: order.id },
        "Order created",
      );
      await this.events.orderCreated(order.id);

      return order;
    });
  }
}
