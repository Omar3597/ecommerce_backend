import {
  deliveryThreshold,
  sortByProductId,
} from "@/modules/order/core/domain/order";
import type {
  Clock,
  OrderLogger,
  OrderNotifier,
  OrderRepository,
} from "@/modules/order/core/ports";

/** Cancels an order that was not paid in time and gives its stock back. */
export class ExpireOrder {
  constructor(
    private readonly repository: OrderRepository,
    private readonly notifier: OrderNotifier,
    private readonly logger: OrderLogger,
  ) {}

  async execute(orderId: string): Promise<void> {
    await this.repository.transaction(async (uow) => {
      const cancelled = await uow.cancelIfPending(orderId);
      if (!cancelled) return;

      await uow.restoreStock(
        sortByProductId(cancelled.lines, (l) => l.productId),
      );

      this.logger.info(
        { action: "EXPIRE_ORDER", orderId },
        "Order expired and stock restored",
      );
      await this.notifier.orderCancelled(cancelled);
    });
  }
}

/** Simulated carrier: PAID → SHIPPED, then SHIPPED → DELIVERED after a delay. */
export class AdvanceShipping {
  constructor(
    private readonly repository: OrderRepository,
    private readonly logger: OrderLogger,
    private readonly clock: Clock = () => new Date(),
  ) {}

  async execute(): Promise<void> {
    try {
      const shipped = await this.repository.markPaidAsShipped();
      this.logger.info({ count: shipped }, "Orders marked as SHIPPED");

      const delivered = await this.repository.markShippedAsDelivered(
        deliveryThreshold(this.clock()),
      );
      this.logger.info({ count: delivered }, "Orders marked as DELIVERED");
    } catch (err) {
      this.logger.error({ err }, "Shipping simulator job failed");
    }
  }
}
