import type { Queue } from "bullmq";
import {
  createAdvanceShipping,
  createExpireOrder,
} from "@/modules/order/order.module";
import type {
  AdvanceShipping,
  ExpireOrder,
} from "@/modules/order/core/use-cases/order-lifecycle";

/** Entry point for the order worker's expire job. */
export class OrderExpirationService {
  private readonly expireOrder: ExpireOrder;

  constructor(emailQueue: Queue) {
    this.expireOrder = createExpireOrder(emailQueue);
  }

  async handleExpiredOrder({ orderId }: { orderId: string }): Promise<void> {
    await this.expireOrder.execute(orderId);
  }
}

/** Entry point for the scheduler's shipping simulator job. */
export class ShippingSimulatorService {
  private readonly advanceShipping: AdvanceShipping = createAdvanceShipping();

  async simulate(): Promise<void> {
    await this.advanceShipping.execute();
  }
}
